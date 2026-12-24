//! Workspaces of open windows and saved remote engines for the Workspaces view
//! and the Switch workspace list (`docs/architecture/workbench.md`,
//! "Workspaces view"): the recent workspaces of the engine, the count of
//! their running terminals and of their unsaved drafts, and the window of
//! this app that shows each one.
use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager, State, Window};
use vvorkflow_protocol::{
    EngineError, ErrorCode, ForgetWorkspace, ListRecentWorkspaces, ListSessions, RecentWorkspace,
    Request, SessionInfo,
};

use super::{
    EngineState, Engines, RemoteEngine, browser_error,
    drafts::Drafts,
    drafts_of, engine_client,
    engines::Prompt,
    workbenches::{Owner, Workbenches},
};

/// The longest wait for one engine, so that an engine that does not answer
/// keeps no other section of the list.
const ANSWER_TIME: Duration = Duration::from_secs(3);

async fn within_deadline<T>(
    request: impl Future<Output = Result<T, EngineError>>,
) -> Result<T, EngineError> {
    tokio::time::timeout(ANSWER_TIME, request)
        .await
        .unwrap_or_else(|_| Err(browser_error("The engine does not answer.".into())))
}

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

/// Use a window's connection in preference to a temporary one. Only a
/// window can supply a local engine.
enum Source {
    Window(EngineState),
    Saved(RemoteEngine),
}

/// Resolve the credential off the runtime threads, inside the deadline for
/// this engine. Reading the saved preference never starts a local engine.
async fn saved_router(app: AppHandle, engine: RemoteEngine) -> EngineState {
    // A timeout cannot stop a blocking read that has started. Prompt::Never
    // keeps it from waiting for a dialog, and the read holds no catalog lock.
    // A late router drops without a request, so it never connects.
    tokio::task::spawn_blocking(move || {
        let settings = &app.state::<Workbenches>().settings;
        let engines = app.state::<Engines>();
        let target = engines.target(&engine, Prompt::Never)?;
        if !vvorkflow_server::access::configured(settings) || engines.find(&engine.id)? != engine {
            return Err(browser_error("The remote connection changed.".into()));
        }
        engine_client(Some(target), settings.clone())
    })
    .await
    .map_err(|error| browser_error(error.to_string()))?
}

/// Only the visible Workspaces view asks for saved connections. The
/// Welcome tab and menus can still read the engines of open windows.
#[tauri::command]
pub async fn list_workspaces(
    app: AppHandle,
    window: Window,
    views: State<'_, Workbenches>,
    engines: State<'_, Engines>,
    include_saved: bool,
) -> Result<Vec<WorkspaceSection>, EngineError> {
    let saved = if include_saved && vvorkflow_server::access::configured(&views.settings) {
        engines.catalog().engines
    } else {
        Vec::new()
    };
    sections(&views, window.label(), saved, |source, drafts| {
        let app = app.clone();
        async move {
            let router = match source {
                Source::Window(router) => router?,
                Source::Saved(engine) => saved_router(app, engine).await?,
            };
            read(drafts, |request| {
                let router = Arc::clone(&router);
                async move { router.request(request).await }
            })
            .await
        }
    })
    .await
}

type Listing = Result<(Vec<RecentWorkspace>, Vec<SessionInfo>), EngineError>;

async fn sections<F: Future<Output = Listing> + Send + 'static>(
    views: &Workbenches,
    asking: &str,
    saved: Vec<RemoteEngine>,
    list: impl Fn(Source, Option<Drafts>) -> F,
) -> Result<Vec<WorkspaceSection>, EngineError> {
    let used = views.current(asking);
    let mut engines: BTreeMap<_, _> = views
        .engines()
        .into_iter()
        .map(|(id, router)| (id, Source::Window(router)))
        .collect();
    for engine in saved {
        engines
            .entry(Some(engine.id.clone()))
            .or_insert(Source::Saved(engine));
    }
    let mut reads = tokio::task::JoinSet::new();
    for (index, (engine, source)) in engines.into_iter().enumerate() {
        let owners = views.owners(engine.as_deref());
        let drafts = engine.clone().map(|id| drafts_of(views, id));
        let current = engine == used;
        let asking = asking.to_owned();
        let answer = list(source, drafts);
        reads.spawn(async move {
            let (workspaces, error) = match within_deadline(answer).await {
                Ok((recent, sessions)) => (rows(recent, &sessions, &owners, &asking), None),
                Err(error) if error.code == ErrorCode::PermissionDenied => (
                    Vec::new(),
                    Some("Workspace access is off for this device.".into()),
                ),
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
        sections.push(done.map_err(|error| browser_error(error.to_string()))?);
    }
    sections.sort_by_key(|(index, _)| *index);
    Ok(sections.into_iter().map(|(_, section)| section).collect())
}

/// The remote engine checks the grant it gave us on ListRecentWorkspaces.
/// Our own grant to that peer applies in the opposite direction. Only
/// after a successful list can we ask for optional terminal counts.
async fn read<F: Future<Output = Result<serde_json::Value, EngineError>>>(
    drafts: Option<Drafts>,
    ask: impl Fn(Request) -> F,
) -> Listing {
    let list = Request::ListRecentWorkspaces(ListRecentWorkspaces {});
    let recent = match drafts {
        Some(drafts) => drafts.request(list, &ask).await?,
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
/// `engine`, the local engine for none, through a window or a saved connection.
/// The drafts of a remote workspace stay on this device, so the
/// app refuses that one here while it has a draft; the engine refuses each
/// workspace that a workbench shows or whose terminal runs
/// (`docs/architecture/workspaces.md`, "Workspace list", rule 11).
#[tauri::command]
pub async fn forget_workspace(
    app: AppHandle,
    views: State<'_, Workbenches>,
    engine: Option<String>,
    key: String,
) -> Result<(), EngineError> {
    let window = views.engines().into_iter().find(|(id, _)| id == &engine);
    let temporary = window.is_none();
    let operation = async {
        let router = match window {
            Some((_, router)) => router?,
            None => {
                let id = engine
                    .as_deref()
                    .filter(|_| vvorkflow_server::access::configured(&views.settings))
                    .ok_or_else(|| browser_error("No window uses this engine.".into()))?;
                let saved = app.state::<Engines>().find(id)?;
                saved_router(app, saved).await?
            }
        };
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
    };
    if temporary {
        within_deadline(operation).await
    } else {
        operation.await
    }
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

    #[tokio::test]
    async fn saved_engines_answer_together_and_only_a_read_grant_gives_rows() {
        let folder = tempfile::tempdir().unwrap();
        let views = Workbenches::new(folder.path().join("settings.json"));
        let saved =
            ["offline", "read", "denied", "protocol", "read", "slow"].map(|id| RemoteEngine {
                id: id.into(),
                name: id.into(),
                address: "127.0.0.1:7878".into(),
            });
        // No request can answer until each distinct engine has a request.
        let ready = Arc::new(tokio::sync::Barrier::new(5));
        let sections = sections(&views, "main", saved.into(), |source, drafts| {
            let ready = ready.clone();
            async move {
                let Source::Saved(engine) = source else {
                    panic!("No window uses a local engine");
                };
                assert!(drafts.is_some());
                ready.wait().await;
                if engine.id == "slow" {
                    return std::future::pending().await;
                }
                read(drafts, |request| {
                    let denied = EngineError {
                        code: ErrorCode::PermissionDenied,
                        message: "No permission.".into(),
                    };
                    std::future::ready(match (engine.id.as_str(), request) {
                        ("read", Request::ListRecentWorkspaces(_)) => {
                            Ok(serde_json::json!([recent("/runner", None)]))
                        }
                        ("read", Request::ListSessions(_)) => Err(denied),
                        ("denied", Request::ListRecentWorkspaces(_)) => Err(denied),
                        ("offline", Request::ListRecentWorkspaces(_)) => {
                            Err(browser_error("Offline.".into()))
                        }
                        ("protocol", Request::ListRecentWorkspaces(_)) => {
                            Err(browser_error("Different protocol.".into()))
                        }
                        _ => panic!("No terminal requests after a refused list"),
                    })
                })
                .await
            }
        })
        .await
        .unwrap();
        let facts: Vec<_> = sections
            .iter()
            .map(|s| {
                assert!(!s.current);
                (
                    s.engine.as_deref().unwrap(),
                    s.workspaces.len(),
                    s.error.as_deref(),
                )
            })
            .collect();
        assert_eq!(
            facts,
            [
                (
                    "denied",
                    0,
                    Some("Workspace access is off for this device.")
                ),
                ("offline", 0, Some("Offline.")),
                ("protocol", 0, Some("Different protocol.")),
                ("read", 1, None),
                ("slow", 0, Some("The engine does not answer.")),
            ]
        );
        let row = &sections[3].workspaces[0];
        assert_eq!(row.key, "/runner");
        assert_eq!(row.terminals, 0);
        assert_eq!(row.window, None);
    }
}
