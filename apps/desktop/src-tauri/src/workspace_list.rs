//! The workspaces of each engine that a window uses, for the Workspaces view
//! and the Switch workspace list (`docs/architecture/workbench.md`,
//! "Workspaces view"): the recent workspaces of the engine, the count of
//! their running terminals and of their unsaved drafts, and the window of
//! this app that shows each one.
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tauri::{State, Window};
use vvorkflow_protocol::{
    EngineError, ErrorCode, ForgetWorkspace, ListRecentWorkspaces, ListSessions, RecentWorkspace,
    Request, SessionInfo,
};

use super::{
    EngineState,
    drafts::Drafts,
    drafts_of,
    workbenches::{Owner, Workbenches},
};

/// The longest wait for one engine, so that an engine that does not answer
/// keeps no other section of the list.
const ANSWER_TIME: Duration = Duration::from_secs(3);

/// The workspaces of one engine.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSection {
    /// The id of a remote engine of the connection manager, or none for the
    /// local engine.
    engine: Option<String>,
    /// Whether the window that asks uses this engine.
    current: bool,
    /// Why the engine gave no list.
    error: Option<String>,
    workspaces: Vec<WorkspaceRow>,
}

/// One recent workspace of an engine.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRow {
    key: String,
    name: String,
    file: Option<String>,
    /// The unsaved drafts of its last backup, or none when no count is
    /// known yet.
    drafts: Option<u32>,
    /// The running terminals of the workspace.
    terminals: usize,
    /// `this` when the window that asks shows it, `other` when another
    /// window of the app shows it or continues it. A workspace that the
    /// window that asks only continues has none, so that the user can
    /// switch back to it.
    window: Option<&'static str>,
}

/// Lists the workspaces of each engine that a window of the app uses, the
/// local engine first. It asks each engine through the router of one of its
/// windows, so it wakes no other engine, and it asks the engines at the
/// same time.
#[tauri::command]
pub async fn list_workspaces(
    window: Window,
    views: State<'_, Workbenches>,
) -> Result<Vec<WorkspaceSection>, EngineError> {
    let asking = window.label().to_owned();
    let used = views.current(&asking);
    let mut reads = tokio::task::JoinSet::new();
    let engines = views.engines();
    for (index, (engine, router)) in engines.into_iter().enumerate() {
        let owners = views.owners(engine.as_deref());
        let drafts = engine.clone().map(|id| drafts_of(&views, id));
        let current = engine == used;
        let asking = asking.clone();
        reads.spawn(async move {
            let answer = tokio::time::timeout(ANSWER_TIME, read(router, drafts))
                .await
                .unwrap_or_else(|_| {
                    Err(EngineError {
                        code: ErrorCode::FailedPrecondition,
                        message: "The engine does not answer.".into(),
                    })
                });
            let (workspaces, error) = match answer {
                Ok((recent, sessions)) => (rows(recent, &sessions, &owners, &asking), None),
                Err(error) => (Vec::new(), Some(error.message)),
            };
            let section = WorkspaceSection {
                engine,
                current,
                error,
                workspaces,
            };
            (index, section)
        });
    }
    let mut sections: Vec<(usize, WorkspaceSection)> = Vec::new();
    while let Some(done) = reads.join_next().await {
        sections.push(done.map_err(|error| EngineError {
            code: ErrorCode::FailedPrecondition,
            message: error.to_string(),
        })?);
    }
    sections.sort_by_key(|(index, _)| *index);
    Ok(sections.into_iter().map(|(_, section)| section).collect())
}

/// The recent workspaces of one engine and its terminals. A remote engine
/// gets the drafts of this device from its local backups. An engine that
/// does not list its terminals to this device gives no terminal counts.
async fn read(
    router: EngineState,
    drafts: Option<Drafts>,
) -> Result<(Vec<RecentWorkspace>, Vec<SessionInfo>), EngineError> {
    let router = router?;
    let ask = |request: Request| {
        let router = Arc::clone(&router);
        async move { router.request(request).await }
    };
    let list = Request::ListRecentWorkspaces(ListRecentWorkspaces {});
    let recent = match drafts {
        Some(drafts) => drafts.request(list, ask).await?,
        None => ask(list).await?,
    };
    let sessions = ask(Request::ListSessions(ListSessions::default()))
        .await
        .ok()
        .and_then(|sessions| parse(sessions).ok())
        .unwrap_or_default();
    Ok((parse(recent)?, sessions))
}

/// Takes the workspace `key` out of the recent workspaces of the engine
/// `engine`, the local engine for none, through the router of a window on
/// that engine. The drafts of a remote workspace stay on this device, so the
/// app refuses that one here while it has a draft; the engine refuses each
/// workspace that a workbench shows or whose terminal runs
/// (`docs/architecture/workspaces.md`, "Workspace list", rule 11).
#[tauri::command]
pub async fn forget_workspace(
    views: State<'_, Workbenches>,
    engine: Option<String>,
    key: String,
) -> Result<(), EngineError> {
    let router = views
        .engines()
        .into_iter()
        .find_map(|(id, router)| (id == engine).then_some(router))
        .ok_or_else(|| EngineError {
            code: ErrorCode::FailedPrecondition,
            message: "No window uses this engine.".into(),
        })??;
    let ask = |request: Request| {
        let router = Arc::clone(&router);
        async move { router.request(request).await }
    };
    let forget = Request::ForgetWorkspace(ForgetWorkspace { key });
    match engine {
        Some(id) => drafts_of(&views, id).request(forget, ask).await?,
        None => ask(forget).await?,
    };
    Ok(())
}

fn parse<T: serde::de::DeserializeOwned>(value: serde_json::Value) -> Result<T, EngineError> {
    serde_json::from_value(value).map_err(|error| EngineError {
        code: ErrorCode::FailedPrecondition,
        message: format!("The engine gave a list that the app cannot read: {error}."),
    })
}

/// The rows of the recent workspaces, with their terminals and the window
/// that owns each, by the key of the workspace.
fn rows(
    recent: Vec<RecentWorkspace>,
    sessions: &[SessionInfo],
    owners: &HashMap<String, Owner>,
    asking: &str,
) -> Vec<WorkspaceRow> {
    recent
        .into_iter()
        .map(|workspace| WorkspaceRow {
            terminals: sessions
                .iter()
                .filter(|session| session.workspace.as_deref() == Some(workspace.key.as_str()))
                .count(),
            window: owners.get(&workspace.key).and_then(|owner| {
                if owner.label != asking {
                    Some("other")
                } else {
                    owner.shows.then_some("this")
                }
            }),
            key: workspace.key,
            name: workspace.name,
            file: workspace.file,
            drafts: workspace.drafts,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn recent(key: &str, drafts: Option<u32>) -> RecentWorkspace {
        RecentWorkspace {
            key: key.into(),
            name: key.trim_start_matches('/').into(),
            file: None,
            drafts,
        }
    }

    fn session(id: &str, workspace: Option<&str>) -> SessionInfo {
        SessionInfo {
            id: id.into(),
            title: String::new(),
            folder: "/".into(),
            columns: 80,
            rows: 24,
            workspace: workspace.map(str::to_owned),
            launched: None,
        }
    }

    #[test]
    fn a_row_counts_the_terminals_of_its_workspace_and_names_the_window_that_shows_it() {
        let sessions = [
            session("a", Some("/app")),
            session("b", Some("/app")),
            session("c", Some("/web")),
            session("d", None),
        ];
        let owner = |label: &str, shows| Owner {
            label: label.into(),
            shows,
        };
        // The first window shows /app and continues /old; the second shows
        // /web and continues /older.
        let owners = HashMap::from([
            ("/app".to_owned(), owner("workbench-1", true)),
            ("/old".to_owned(), owner("workbench-1", false)),
            ("/web".to_owned(), owner("workbench-2", true)),
            ("/older".to_owned(), owner("workbench-2", false)),
        ]);
        let listed = rows(
            vec![
                recent("/app", Some(1)),
                recent("/old", None),
                recent("/web", None),
                recent("/older", None),
                recent("/api", Some(0)),
            ],
            &sessions,
            &owners,
            "workbench-1",
        );
        let facts: Vec<_> = listed
            .iter()
            .map(|row| (row.key.as_str(), row.terminals, row.drafts, row.window))
            .collect();
        assert_eq!(
            facts,
            [
                ("/app", 2, Some(1), Some("this")),
                ("/old", 0, None, None),
                ("/web", 1, None, Some("other")),
                ("/older", 0, None, Some("other")),
                ("/api", 0, Some(0), None),
            ]
        );
    }
}
