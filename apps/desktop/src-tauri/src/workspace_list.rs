//! Workspaces of the local engine, open windows and saved remote engines for
//! the Workspaces view and the Switch workspace list
//! (`docs/architecture/workbench.md`, "Workspaces view"): the recent
//! workspaces of the engine, the count of their running terminals and of
//! their unsaved drafts, and the window of this app that shows each one. The
//! list never starts the local engine.
use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager, State, Window};
use vvorkflow_protocol::{
    EngineError, ErrorCode, ForgetWorkspace, ListRecentWorkspaces, ListSessions, RecentWorkspace,
    Request, SessionInfo,
};

use vvorkflow_server::{Endpoint, EngineClient};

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
    /// Whether the local engine does not run, which the list never starts.
    stopped: bool,
    /// Why the engine gave no list.
    error: Option<String>,
    /// Whether the fix of the error is in Settings > Engine: a credential
    /// that the app cannot read, or an access that the engine turned off.
    settings: bool,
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

/// Use a window's connection in preference to a temporary one. With no
/// window on it, the local engine answers only when it runs.
enum Source {
    Window(EngineState),
    Saved(RemoteEngine),
    Local,
}

/// Why an engine gave no list, and whether its fix is in Settings > Engine.
#[derive(Debug)]
struct Unlisted {
    message: String,
    settings: bool,
}

impl From<EngineError> for Unlisted {
    fn from(error: EngineError) -> Self {
        if error.code == ErrorCode::PermissionDenied {
            Unlisted {
                message: "Workspace access is off for this device.".into(),
                settings: true,
            }
        } else {
            Unlisted {
                message: error.message,
                settings: false,
            }
        }
    }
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
                Source::Saved(engine) => {
                    saved_router(app, engine).await.map_err(|error| Unlisted {
                        message: error.message,
                        settings: true,
                    })?
                }
                Source::Local => return local_listing().await,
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

/// The recent workspaces and the terminals of an engine, or none for a local
/// engine that does not run.
type Listing = Result<Option<(Vec<RecentWorkspace>, Vec<SessionInfo>)>, Unlisted>;

/// The list of the local engine when no window uses it: none when it does
/// not run. It reads the lock of the engine first, and then asks it through
/// one connection that never starts an engine and ends with the read, so
/// that the engine keeps its idle stop.
async fn local_listing() -> Listing {
    let endpoint = Endpoint::of_user().map_err(|message| Unlisted {
        message,
        settings: false,
    })?;
    let client = Arc::new(EngineClient::of_user(endpoint.clone()));
    // The lock is a file: read it off the threads of the runtime.
    let running = move || {
        let endpoint = endpoint.clone();
        async move {
            tokio::task::spawn_blocking(move || endpoint.is_running().unwrap_or(false))
                .await
                .unwrap_or(false)
        }
    };
    probe(running, |request| {
        let client = Arc::clone(&client);
        async move { client.request(request).await }
    })
    .await
}

/// The list of an engine that runs, or none when it does not: also when it
/// stops while it answers, as at the end of its idle time.
async fn probe<R, F>(running: impl Fn() -> R, ask: impl Fn(Request) -> F) -> Listing
where
    R: Future<Output = bool>,
    F: Future<Output = Result<serde_json::Value, EngineError>>,
{
    if !running().await {
        return Ok(None);
    }
    match read(None, ask).await {
        Err(_) if !running().await => Ok(None),
        listing => listing,
    }
}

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
    // The local engine always has a section, first.
    engines.entry(None).or_insert(Source::Local);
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
            let answer = tokio::time::timeout(ANSWER_TIME, answer)
                .await
                .unwrap_or_else(
                    |_| Err(browser_error("The engine does not answer.".into()).into()),
                );
            let mut section = WorkspaceSection {
                engine,
                current,
                stopped: false,
                error: None,
                settings: false,
                workspaces: Vec::new(),
            };
            match answer {
                Ok(Some((recent, sessions))) => {
                    section.workspaces = rows(recent, &sessions, &owners, &asking);
                }
                Ok(None) => section.stopped = true,
                Err(unlisted) => {
                    section.error = Some(unlisted.message);
                    section.settings = unlisted.settings;
                }
            }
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
    Ok(Some((parse(recent)?, sessions)))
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
                let engine = match source {
                    Source::Saved(engine) => engine,
                    // No window uses the local engine, which does not run.
                    Source::Local => return Ok(None),
                    Source::Window(_) => panic!("No window is open"),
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
                // No window has the label that asks, as a window of the
                // local engine has none: only the local section is current.
                assert_eq!(s.current, s.engine.is_none());
                (
                    s.engine.as_deref(),
                    s.stopped,
                    s.workspaces.len(),
                    s.error.as_deref(),
                    s.settings,
                )
            })
            .collect();
        assert_eq!(
            facts,
            [
                (None, true, 0, None, false),
                (
                    Some("denied"),
                    false,
                    0,
                    Some("Workspace access is off for this device."),
                    true
                ),
                (Some("offline"), false, 0, Some("Offline."), false),
                (
                    Some("protocol"),
                    false,
                    0,
                    Some("Different protocol."),
                    false
                ),
                (Some("read"), false, 1, None, false),
                (
                    Some("slow"),
                    false,
                    0,
                    Some("The engine does not answer."),
                    false
                ),
            ]
        );
        let row = &sections[4].workspaces[0];
        assert_eq!(row.key, "/runner");
        assert_eq!(row.terminals, 0);
        assert_eq!(row.window, None);
    }

    /// The answers of a local engine: its recent workspaces and no terminals.
    fn local_answer(
        request: Request,
    ) -> std::future::Ready<Result<serde_json::Value, EngineError>> {
        std::future::ready(match request {
            Request::ListRecentWorkspaces(_) => Ok(serde_json::json!([recent("/app", None)])),
            Request::ListSessions(_) => Ok(serde_json::json!([])),
            other => panic!("The list asks no {other:?}"),
        })
    }

    // The list never starts the local engine: an engine that does not run
    // gets no request, and an engine that stops while it answers, as at the
    // end of its idle time, is stopped, not an error.
    #[tokio::test]
    async fn the_local_engine_lists_only_while_it_runs() {
        let running = |answers: Vec<bool>| {
            let answers = std::sync::Mutex::new(answers);
            move || std::future::ready(answers.lock().unwrap().remove(0))
        };
        let never =
            |request: Request| -> std::future::Ready<Result<serde_json::Value, EngineError>> {
                panic!("A stopped engine gets no {request:?}")
            };
        let stopped = probe(running(vec![false]), never).await.unwrap();
        assert!(stopped.is_none());

        let (listed, sessions) = probe(running(vec![true]), local_answer)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(listed, [recent("/app", None)]);
        assert!(sessions.is_empty());

        let gone =
            |_: Request| std::future::ready(Err(browser_error("The engine stopped.".into())));
        assert!(
            probe(running(vec![true, false]), gone)
                .await
                .unwrap()
                .is_none()
        );
        let failed = probe(running(vec![true, true]), gone).await.unwrap_err();
        assert_eq!(failed.message, "The engine stopped.");
    }
}
