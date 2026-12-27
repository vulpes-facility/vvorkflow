//! Live per-engine workspace reads. The base keeps only display rows.
//! Compute ownership separately for every caller after the read.
use std::collections::HashMap;
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager, State, Window};
use vvorkflow_protocol::{
    DisplayScope, DisplaySlice, DisplayWorkspace, EngineError, ErrorCode, ForgetWorkspace,
    ListRecentWorkspaces, ListSessions, Reachability, RecentWorkspace, Request, SessionInfo,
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
    /// Whether the fix of the error is in Settings > Engine: a credential
    /// that the app cannot read, or an access that the engine turned off.
    settings: bool,
    workspaces: Vec<WorkspaceRow>,
}

impl WorkspaceSection {
    /// The section of an engine with no rows, no error and no state yet.
    fn new(engine: Option<String>, current: bool) -> Self {
        Self {
            engine,
            current,
            error: None,
            settings: false,
            workspaces: Vec::new(),
        }
    }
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

/// Why an engine gave no list, and whether its fix is in Settings > Engine.
#[derive(Clone, Debug)]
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
    crate::blocking::run(move || {
        let settings = &app.state::<Workbenches>().settings;
        let engines = app.state::<Engines>();
        let target = engines.target(&engine, Prompt::Never)?;
        if !vvorkflow_server::access::configured(settings) || engines.find(&engine.id)? != engine {
            return Err(browser_error("The remote connection changed.".into()));
        }
        engine_client(Some(target), settings.clone())
    })
    .await?
}

// Only simultaneous reads share a result. It has no window claims, and
// nothing in this map keeps an answer or a connection alive.
type Flight = tokio::sync::OnceCell<Listing>;

#[derive(Default)]
pub struct Reads(Mutex<HashMap<Option<String>, Weak<Flight>>>);

impl Reads {
    fn begin(&self, id: &Option<String>) -> Arc<Flight> {
        let mut reads = self.0.lock().unwrap();
        reads.retain(|_, read| read.strong_count() != 0);
        if let Some(read) = reads.get(id).and_then(Weak::upgrade) {
            return read;
        }
        let read = Arc::new(Flight::new());
        reads.insert(id.clone(), Arc::downgrade(&read));
        read
    }

    fn current(&self, id: &Option<String>, read: &Arc<Flight>) -> bool {
        self.0
            .lock()
            .unwrap()
            .get(id)
            .is_some_and(|entry| entry.ptr_eq(&Arc::downgrade(read)))
    }

    pub async fn invalidate(&self, base: &super::base::BaseEngine, scope: DisplayScope) {
        self.0.lock().unwrap().retain(|id, _| match &scope {
            DisplayScope::Peers => id.is_none(),
            DisplayScope::Workspace { engine, .. } | DisplayScope::Engine { engine } => {
                id != engine
            }
            DisplayScope::Sharing => true,
        });
        base.invalidate(scope).await;
    }
}

fn projection(recent: &[RecentWorkspace], sessions: &[SessionInfo], local: bool) -> DisplaySlice {
    DisplaySlice::Workspaces(
        recent
            .iter()
            .map(|row| DisplayWorkspace {
                key: row.key.clone(),
                name: row.name.clone(),
                file: row.file.clone(),
                drafts: if local { row.drafts } else { None },
                terminals: u32::try_from(count(sessions, &row.key)).ok(),
            })
            .collect(),
    )
}

fn count(sessions: &[SessionInfo], key: &str) -> usize {
    sessions
        .iter()
        .filter(|session| session.workspace.as_deref() == Some(key))
        .count()
}

fn changed() -> Unlisted {
    Unlisted {
        message: "The workspace list changed. Retry.".into(),
        settings: true,
    }
}

// A paired engine lookup reads the trust file. Read it and the listener
// settings off the runtime worker, both before and after the request.
async fn saved(app: &AppHandle, id: &str) -> Result<RemoteEngine, EngineError> {
    let (app, id) = (app.clone(), id.to_owned());
    crate::blocking::run(move || {
        if !vvorkflow_server::access::configured(&app.state::<Workbenches>().settings) {
            return Err(browser_error("Remote connections are off.".into()));
        }
        app.state::<Engines>().find(&id)
    })
    .await?
}

async fn read_source(
    app: &AppHandle,
    views: &Workbenches,
    id: &Option<String>,
    flight: &Arc<Flight>,
) -> Listing {
    let binding = match id {
        Some(key) => Some(saved(app, key).await.map_err(unusable)?),
        None => None,
    };
    if !views.lists.current(id, flight) {
        return Err(changed());
    }
    let source = match &binding {
        None => Source::Window(views.base.router()),
        Some(remote) => views
            .engines()
            .into_iter()
            .find(|(key, _)| key == id)
            .map_or_else(
                || Source::Saved(remote.clone()),
                |(_, router)| Source::Window(router),
            ),
    };
    let drafts = id.clone().map(|key| drafts_of(views, key));
    let answer = listing(source, drafts, |engine| saved_router(app.clone(), engine)).await;
    if let Some(remote) = binding
        && saved(app, &remote.id).await.as_ref().ok() != Some(&remote)
    {
        return Err(changed());
    }
    answer
}

// All sections start independently. A slow or offline peer cannot delay
// a row action or publication for a different engine.
async fn refresh(
    app: &AppHandle,
    views: &Workbenches,
    id: &Option<String>,
    flight: &Arc<Flight>,
) -> Listing {
    let deadline = tokio::time::Instant::now() + ANSWER_TIME;
    for attempt in 0..2 {
        let at = views.base.version().await;
        let answer = tokio::time::timeout_at(deadline, read_source(app, views, id, flight))
            .await
            .unwrap_or_else(|_| Err(browser_error("The engine does not answer.".into()).into()));
        if !views.lists.current(id, flight) {
            return Err(changed());
        }
        if answer.as_ref().is_err_and(|error| error.settings) {
            views
                .base
                .invalidate(DisplayScope::Engine { engine: id.clone() })
                .await;
            return answer;
        }
        if let Some(at) = at {
            let status = if let Ok((recent, sessions)) = &answer {
                let conflict = views
                    .base
                    .publish(&at, id.clone(), projection(recent, sessions, id.is_none()))
                    .await;
                if conflict && attempt == 0 {
                    continue;
                }
                Reachability::Online
            } else {
                Reachability::Offline
            };
            views
                .base
                .publish(&at, id.clone(), DisplaySlice::Reachability(status))
                .await;
        }
        return answer;
    }
    Err(changed())
}

#[tauri::command]
pub async fn list_workspaces(
    app: AppHandle,
    window: Window,
    views: State<'_, Workbenches>,
    engine: Option<String>,
) -> Result<WorkspaceSection, EngineError> {
    let flight = views.lists.begin(&engine);
    let answer = flight
        .get_or_init(|| refresh(&app, &views, &engine, &flight))
        .await;
    if !views.lists.current(&engine, &flight) {
        return Err(browser_error(changed().message));
    }
    let owners = views.owners(engine.as_deref());
    let current = views.current(window.label()) == engine;
    let mut section = WorkspaceSection::new(engine, current);
    match answer {
        Ok((recent, sessions)) => {
            section.workspaces = rows(recent.clone(), sessions, &owners, window.label())
        }
        Err(error) => {
            section.error = Some(error.message.clone());
            section.settings = error.settings;
        }
    }
    Ok(section)
}

/// The list of one engine, through the connection of a window or a
/// temporary connection to a saved engine, which `connect` makes.
async fn listing<C: Future<Output = EngineState>>(
    source: Source,
    drafts: Option<Drafts>,
    connect: impl FnOnce(RemoteEngine) -> C,
) -> Listing {
    let router = match source {
        Source::Window(router) if drafts.is_none() => router?,
        Source::Window(router) => router.map_err(unusable)?,
        Source::Saved(engine) => connect(engine).await.map_err(unusable)?,
    };
    read(drafts, |request| {
        let router = Arc::clone(&router);
        async move { router.request(request).await }
    })
    .await
}

/// A window or a saved engine with no connection lacks a credential, an
/// address or remote connections: Settings > Engine has the fix.
fn unusable(error: EngineError) -> Unlisted {
    Unlisted {
        message: error.message,
        settings: true,
    }
}

type Listing = Result<(Vec<RecentWorkspace>, Vec<SessionInfo>), Unlisted>;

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
    let via = forget_via(
        views.engines(),
        engine.as_deref(),
        super::remote_enabled(&app).await?,
    )?;
    let temporary = !matches!(via, Via::Window(_));
    let forgotten = (engine.clone(), key.clone());
    let operation = async {
        let asker = match via {
            Via::Window(router) => router?,
            Via::Saved(id) => {
                let saved = saved(&app, &id).await?;
                saved_router(app, saved).await?
            }
            Via::Local => views.base.router()?,
        };
        let ask = |request: Request| {
            let asker = asker.clone();
            async move { asker.request(request).await }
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
    }?;
    // Fence any earlier read, even if the base had no row yet.
    views
        .lists
        .invalidate(
            &views.base,
            DisplayScope::Workspace {
                engine: forgotten.0,
                key: forgotten.1,
            },
        )
        .await;
    Ok(())
}

/// How Remove from recent reaches the engine of a workspace.
enum Via {
    Window(EngineState),
    Saved(String),
    Local,
}

/// The connection of a window to the engine `engine`, the local engine for
/// none; else a saved remote engine while remote connections are on, or the base.
fn forget_via(
    windows: Vec<(Option<String>, EngineState)>,
    engine: Option<&str>,
    remote: bool,
) -> Result<Via, EngineError> {
    if let Some((_, router)) = windows.into_iter().find(|(id, _)| id.as_deref() == engine) {
        return Ok(Via::Window(router));
    }
    match engine {
        None => Ok(Via::Local),
        Some(id) if remote => Ok(Via::Saved(id.to_owned())),
        Some(_) => Err(browser_error("No window uses this engine.".into())),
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
            terminals: count(sessions, &workspace.key),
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
            shell: None,
            engine_version: None,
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
    async fn simultaneous_reads_share_one_source_and_invalidation_fences_a_late_answer() {
        let views = Workbenches::new(std::path::PathBuf::new());
        let id = Some("peer".to_owned());
        let first = views.lists.begin(&id);
        let joined = views.lists.begin(&id);
        assert!(Arc::ptr_eq(&first, &joined));
        let local = views.lists.begin(&None);
        views
            .lists
            .invalidate(&views.base, DisplayScope::Peers)
            .await;
        assert!(!views.lists.current(&id, &first));
        assert!(views.lists.current(&None, &local));
        let next = views.lists.begin(&id);
        assert!(!Arc::ptr_eq(&first, &next));
        views
            .lists
            .invalidate(
                &views.base,
                DisplayScope::Workspace {
                    engine: id.clone(),
                    key: "/app".into(),
                },
            )
            .await;
        assert!(!views.lists.current(&id, &next));
    }

    #[test]
    fn the_projection_keeps_only_counts_and_local_drafts() {
        let recent = [recent("/app", Some(7))];
        for (local, drafts) in [(false, None), (true, Some(7))] {
            let DisplaySlice::Workspaces(rows) =
                projection(&recent, &[session("private", Some("/app"))], local)
            else {
                unreachable!()
            };
            assert_eq!(rows[0].drafts, drafts);
            assert_eq!(rows[0].terminals, Some(1));
            assert!(!serde_json::to_string(&rows).unwrap().contains("private"));
        }
    }

    #[tokio::test]
    async fn a_read_denial_stops_before_sessions_but_a_session_denial_keeps_rows() {
        let denied = || EngineError {
            code: ErrorCode::PermissionDenied,
            message: "No permission.".into(),
        };
        let refusal = read(None, |request| {
            assert!(matches!(request, Request::ListRecentWorkspaces(_)));
            std::future::ready(Err(denied()))
        })
        .await
        .unwrap_err();
        assert!(refusal.settings);
        let (rows, sessions) = read(None, |request| {
            std::future::ready(match request {
                Request::ListRecentWorkspaces(_) => Ok(serde_json::json!([recent("/app", None)])),
                Request::ListSessions(_) => Err(denied()),
                _ => unreachable!(),
            })
        })
        .await
        .unwrap();
        assert_eq!(rows[0].key, "/app");
        assert!(sessions.is_empty());
    }

    #[tokio::test]
    async fn an_engine_with_no_connection_points_to_engine_settings() {
        let failed = || browser_error("Cannot read the credential for Build box.".into());
        let window = listing(
            Source::Window(Err(failed())),
            Some(Drafts::new(Default::default(), "remote".into())),
            |_| async { panic!("A window has its connection") },
        )
        .await
        .unwrap_err();
        assert_eq!(window.message, failed().message);
        assert!(window.settings);
        let engine = RemoteEngine {
            id: "build".into(),
            name: "Build box".into(),
            address: "127.0.0.1:7878".into(),
        };
        let saved = listing(Source::Saved(engine), None, |_| async { Err(failed()) })
            .await
            .unwrap_err();
        assert!(saved.settings);
    }

    #[test]
    fn remove_from_recent_reaches_the_engine_of_the_workspace() {
        let window = || {
            vec![(
                Some("build".to_owned()),
                Err(browser_error("closed".into())),
            )]
        };
        assert!(matches!(
            forget_via(Vec::new(), None, false),
            Ok(Via::Local)
        ));
        assert!(matches!(forget_via(window(), None, true), Ok(Via::Local)));
        assert!(matches!(
            forget_via(window(), Some("build"), false),
            Ok(Via::Window(_))
        ));
        assert!(
            matches!(forget_via(window(), Some("lab"), true), Ok(Via::Saved(id)) if id == "lab")
        );
        assert!(forget_via(window(), Some("lab"), false).is_err());
    }
}
