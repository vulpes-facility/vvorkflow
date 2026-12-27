//! Workspaces of open windows and saved remote engines for the Workspaces view
//! and the Switch workspace list (`docs/architecture/workbench.md`,
//! "Workspaces view"): the recent workspaces of the engine, the count of
//! their running terminals and of their unsaved drafts, and the window of
//! this app that shows each one. The shown Workspaces view also reads the
//! local engine that no window uses, only when it runs: nothing here starts
//! it. The last answer of each engine stays in memory, so that the view
//! shows it at once when it opens, while it asks again.
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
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
    /// Whether the engine gave no answer yet, so that the view checks it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    checking: bool,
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
            stopped: false,
            checking: false,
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

/// Only the visible Workspaces view asks for saved connections. The
/// Welcome tab and menus can still read the engines of open windows.
#[tauri::command]
pub async fn list_workspaces(
    app: AppHandle,
    window: Window,
    views: State<'_, Workbenches>,
    answers: State<'_, LastAnswers>,
    include_saved: bool,
) -> Result<Vec<WorkspaceSection>, EngineError> {
    let saved = saved_engines(&app, include_saved).await?;
    let listed = sections(&views, window.label(), saved, &answers, |source, drafts| {
        let app = app.clone();
        listing(source, drafts, move |engine| saved_router(app, engine))
    })
    .await?;
    // The list of the view names each engine of the app: the last answers
    // keep only these and the local engine.
    if include_saved {
        let engines: Vec<_> = listed
            .iter()
            .map(|section| section.engine.clone())
            .collect();
        answers.retain(&engines);
    }
    Ok(listed)
}

/// The saved remote engines that the list asks: only for the view, and only
/// while remote connections are on. It reads the file of the listener and
/// the trust file off the async threads.
async fn saved_engines(
    app: &AppHandle,
    include_saved: bool,
) -> Result<Vec<RemoteEngine>, EngineError> {
    if !include_saved {
        return Ok(Vec::new());
    }
    let app = app.clone();
    crate::blocking::run(move || {
        if vvorkflow_server::access::configured(&app.state::<Workbenches>().settings) {
            app.state::<Engines>().catalog().engines
        } else {
            Vec::new()
        }
    })
    .await
}

/// The last answer of each engine to the list, the local engine for none,
/// which the Workspaces view shows at once when it opens, while it asks
/// again (`docs/architecture/workbench.md`, "Workspaces view", rule 1).
/// It stays in memory only, until the app ends.
#[derive(Default)]
pub struct LastAnswers(Mutex<HashMap<Option<String>, Listing>>);

impl LastAnswers {
    fn answers(&self) -> MutexGuard<'_, HashMap<Option<String>, Listing>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Keeps the answer of an engine, a list or an error, in the place of
    /// the one before.
    fn keep(&self, engine: Option<String>, answer: &Listing) {
        self.answers().insert(engine, answer.clone());
    }

    fn last(&self, engine: &Option<String>) -> Option<Listing> {
        self.answers().get(engine).cloned()
    }

    /// Keeps only the answers of these engines and of the local engine, so
    /// that an engine that left the app, or a saved engine while remote
    /// connections are off, never shows again.
    fn retain(&self, engines: &[Option<String>]) {
        self.answers()
            .retain(|engine, _| engine.is_none() || engines.contains(engine));
    }

    /// Takes a workspace that Remove from recent took out of its engine out
    /// of the last answer of that engine.
    fn forget(&self, engine: &Option<String>, key: &str) {
        if let Some(Ok(Some((recent, _)))) = self.answers().get_mut(engine) {
            recent.retain(|workspace| workspace.key != key);
        }
    }
}

/// What the Workspaces view shows at once when it opens: the last answer of
/// each engine of the list, and of the local engine that no window uses.
#[derive(Debug, Serialize)]
pub struct LastWorkspaces {
    /// The engines of the list, in its order: an engine with no answer yet
    /// checks.
    sections: Vec<WorkspaceSection>,
    /// The local engine that no window uses, when it answered before.
    local: Option<WorkspaceSection>,
}

/// The last answers for the view that opens, with the windows of now. It
/// asks no engine and reads no credential.
#[tauri::command]
pub async fn last_workspaces(
    window: Window,
    views: State<'_, Workbenches>,
    answers: State<'_, LastAnswers>,
    include_saved: bool,
) -> Result<LastWorkspaces, EngineError> {
    let mut listed: Vec<_> = views.engines().into_iter().map(|(id, _)| id).collect();
    for engine in saved_engines(window.app_handle(), include_saved).await? {
        let id = Some(engine.id);
        if !listed.contains(&id) {
            listed.push(id);
        }
    }
    Ok(last_sections(
        listed,
        views.current(window.label()),
        include_saved,
        |engine| views.owners(engine),
        window.label(),
        &answers,
    ))
}

/// The sections of the last answers of `engines`, in the order of the list,
/// each with the windows that `owners` gives now; with `local`, also the
/// last answer of the local engine when no window uses it.
fn last_sections(
    mut engines: Vec<Option<String>>,
    used: Option<String>,
    local: bool,
    owners: impl Fn(Option<&str>) -> HashMap<String, Owner>,
    asking: &str,
    answers: &LastAnswers,
) -> LastWorkspaces {
    let shown = |engine: Option<String>, answer: Listing| {
        let current = engine == used;
        let owners = owners(engine.as_deref());
        section(engine, current, answer, &owners, asking)
    };
    let local = (local && !engines.contains(&None))
        .then(|| answers.last(&None).map(|answer| shown(None, answer)))
        .flatten();
    // The order of the list (`sections`).
    engines.sort();
    let sections = engines
        .into_iter()
        .map(|engine| match answers.last(&engine) {
            Some(answer) => shown(engine, answer),
            None => {
                let current = engine == used;
                WorkspaceSection {
                    checking: true,
                    ..WorkspaceSection::new(engine, current)
                }
            }
        })
        .collect();
    LastWorkspaces { sections, local }
}

/// The list of one engine, through the connection of a window or a
/// temporary connection to a saved engine, which `connect` makes.
async fn listing<C: Future<Output = EngineState>>(
    source: Source,
    drafts: Option<Drafts>,
    connect: impl FnOnce(RemoteEngine) -> C,
) -> Listing {
    let router = match source {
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

/// The recent workspaces and the terminals of an engine, or none for a local
/// engine that does not run.
type Listing = Result<Option<(Vec<RecentWorkspace>, Vec<SessionInfo>)>, Unlisted>;

/// The section of the local engine for the shown Workspaces view, when no
/// window uses that engine; none when a window uses it, as the list then has
/// its section. Only the opening of the view, Retry and Start ask for it, so
/// that a change of focus or a terminal opens no connection to the engine
/// and it keeps its idle stop.
#[tauri::command]
pub async fn probe_local_workspaces(
    window: Window,
    views: State<'_, Workbenches>,
    answers: State<'_, LastAnswers>,
) -> Result<Option<WorkspaceSection>, EngineError> {
    if views.engines().iter().any(|(engine, _)| engine.is_none()) {
        return Ok(None);
    }
    let answer = tokio::time::timeout(ANSWER_TIME, local_listing())
        .await
        .unwrap_or_else(|_| Err(browser_error("The engine does not answer.".into()).into()));
    answers.keep(None, &answer);
    Ok(Some(section(
        None,
        false,
        answer,
        &views.owners(None),
        window.label(),
    )))
}

/// A client of the local engine that never starts it.
fn local_client() -> Result<EngineClient, EngineError> {
    Endpoint::of_user()
        .map(EngineClient::of_user)
        .map_err(browser_error)
}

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
            crate::blocking::run(move || endpoint.is_running().unwrap_or(false))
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

/// The section of each engine of the windows and of `saved`, which asks
/// them at the same time, and keeps each answer in `answers`.
async fn sections<F: Future<Output = Listing> + Send + 'static>(
    views: &Workbenches,
    asking: &str,
    saved: Vec<RemoteEngine>,
    answers: &LastAnswers,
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
        let drafts = engine.clone().map(|id| drafts_of(views, id));
        let answer = list(source, drafts);
        reads.spawn(async move {
            let answer = tokio::time::timeout(ANSWER_TIME, answer)
                .await
                .unwrap_or_else(
                    |_| Err(browser_error("The engine does not answer.".into()).into()),
                );
            (index, engine, answer)
        });
    }
    let mut listed: Vec<(usize, Option<String>, Listing)> = Vec::new();
    while let Some(done) = reads.join_next().await {
        listed.push(done.map_err(|error| browser_error(error.to_string()))?);
    }
    listed.sort_by_key(|(index, ..)| *index);
    Ok(listed
        .into_iter()
        .map(|(_, engine, answer)| {
            answers.keep(engine.clone(), &answer);
            // The windows of now, after the reads.
            let owners = views.owners(engine.as_deref());
            let current = engine == used;
            section(engine, current, answer, &owners, asking)
        })
        .collect())
}

/// The section of an engine from its answer.
fn section(
    engine: Option<String>,
    current: bool,
    answer: Listing,
    owners: &HashMap<String, Owner>,
    asking: &str,
) -> WorkspaceSection {
    let mut section = WorkspaceSection::new(engine, current);
    match answer {
        Ok(Some((recent, sessions))) => {
            section.workspaces = rows(recent, &sessions, owners, asking);
        }
        Ok(None) => section.stopped = true,
        Err(unlisted) => {
            section.error = Some(unlisted.message);
            section.settings = unlisted.settings;
        }
    }
    section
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
    answers: State<'_, LastAnswers>,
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
            Via::Window(router) => Asker::Router(router?),
            Via::Saved(id) => {
                let handle = app.clone();
                let saved =
                    crate::blocking::run(move || handle.state::<Engines>().find(&id)).await??;
                Asker::Router(saved_router(app, saved).await?)
            }
            // A running local engine that no window uses: a client that
            // never starts it.
            Via::Local => Asker::Client(Arc::new(local_client()?)),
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
    // The next opening of the view shows the last answer without it.
    answers.forget(&forgotten.0, &forgotten.1);
    Ok(())
}

/// How Remove from recent reaches the engine of a workspace.
enum Via {
    Window(EngineState),
    Saved(String),
    Local,
}

/// The connection of a window to the engine `engine`, the local engine for
/// none; else a saved remote engine while remote connections are on, or a
/// client of the local engine that never starts it.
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

/// A router of a window or a saved engine, or a client of the local engine.
#[derive(Clone)]
enum Asker {
    Router(Arc<vvorkflow_server::EngineRouter>),
    Client(Arc<EngineClient>),
}

impl Asker {
    async fn request(&self, request: Request) -> Result<serde_json::Value, EngineError> {
        match self {
            Asker::Router(router) => router.request(request).await,
            Asker::Client(client) => client.request(request).await,
        }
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
        let answers = LastAnswers::default();
        let sections = sections(&views, "main", saved.into(), &answers, |source, drafts| {
            let ready = ready.clone();
            async move {
                let Source::Saved(engine) = source else {
                    panic!("No window is open");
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
        let row = &sections[3].workspaces[0];
        assert_eq!(row.key, "/runner");
        assert_eq!(row.terminals, 0);
        assert_eq!(row.window, None);
        // Each answer stays for the next opening of the view, an error too.
        assert!(matches!(
            answers.last(&Some("read".into())),
            Some(Ok(Some(_)))
        ));
        assert!(matches!(answers.last(&Some("slow".into())), Some(Err(_))));
    }

    fn listed(keys: &[&str]) -> Listing {
        Ok(Some((
            keys.iter().map(|key| recent(key, None)).collect(),
            vec![session("a", Some(keys[0]))],
        )))
    }

    // The view that opens shows the last answer of each engine at once, with
    // the windows of now, and checks an engine with no answer yet; it asks
    // no engine.
    #[test]
    fn the_last_answers_show_with_the_windows_of_now() {
        let answers = LastAnswers::default();
        answers.keep(Some("build".into()), &listed(&["/runner", "/deploy"]));
        answers.keep(
            Some("lab".into()),
            &Err(Unlisted {
                message: "Offline.".into(),
                settings: false,
            }),
        );
        // A window of this app shows /runner since that answer.
        let owners = |engine: Option<&str>| {
            let mut owners = HashMap::new();
            if engine == Some("build") {
                let owner = Owner {
                    label: "main".into(),
                    shows: true,
                };
                owners.insert("/runner".to_owned(), owner);
            }
            owners
        };
        let engines = vec![Some("lab".into()), Some("new".into()), Some("build".into())];
        let last = last_sections(
            engines,
            Some("build".into()),
            false,
            owners,
            "main",
            &answers,
        );
        let facts: Vec<_> = last
            .sections
            .iter()
            .map(|s| {
                let rows: Vec<_> = s
                    .workspaces
                    .iter()
                    .map(|row| (row.key.as_str(), row.terminals, row.window))
                    .collect();
                (
                    s.engine.as_deref(),
                    s.current,
                    s.checking,
                    s.error.as_deref(),
                    rows,
                )
            })
            .collect();
        assert_eq!(
            facts,
            [
                (
                    Some("build"),
                    true,
                    false,
                    None,
                    vec![("/runner", 1, Some("this")), ("/deploy", 0, None)]
                ),
                (Some("lab"), false, false, Some("Offline."), vec![]),
                (Some("new"), false, true, None, vec![]),
            ]
        );
        assert!(last.local.is_none());
    }

    // The last answer of the local engine that no window uses shows only for
    // the view, and only while no window uses that engine.
    #[test]
    fn the_last_answer_of_the_local_engine_shows_while_no_window_uses_it() {
        let answers = LastAnswers::default();
        let none = |_: Option<&str>| HashMap::new();
        assert!(
            last_sections(vec![], None, true, none, "main", &answers)
                .local
                .is_none()
        );
        answers.keep(None, &Ok(None));
        let local = last_sections(vec![], None, true, none, "main", &answers).local;
        assert!(local.is_some_and(|section| section.stopped && !section.checking));
        assert!(
            last_sections(vec![], None, false, none, "main", &answers)
                .local
                .is_none()
        );
        let windowed = last_sections(vec![None], None, true, none, "main", &answers);
        assert!(windowed.local.is_none());
        assert!(windowed.sections[0].stopped);
    }

    // A refusal replaces the rows of an engine, Remove from recent takes a
    // row out, and an engine that left the list never shows again.
    #[test]
    fn the_last_answers_follow_refusals_removals_and_the_engines_of_the_app() {
        let answers = LastAnswers::default();
        let build = Some("build".to_owned());
        answers.keep(build.clone(), &listed(&["/runner", "/deploy"]));
        answers.keep(None, &listed(&["/app"]));
        answers.forget(&build, "/runner");
        let Some(Ok(Some((kept, _)))) = answers.last(&build) else {
            panic!("Build box keeps its rows");
        };
        assert_eq!(kept, [recent("/deploy", None)]);
        answers.keep(
            build.clone(),
            &Err(Unlisted {
                message: "Workspace access is off for this device.".into(),
                settings: true,
            }),
        );
        assert!(matches!(answers.last(&build), Some(Err(unlisted)) if unlisted.settings));
        answers.keep(Some("lab".into()), &listed(&["/lab"]));
        answers.retain(&[Some("lab".into())]);
        assert!(answers.last(&build).is_none());
        assert!(answers.last(&Some("lab".into())).is_some());
        assert!(answers.last(&None).is_some());
    }

    // A window that has no connection, as for a credential that the app
    // could not read at start, or a saved engine with no credential, gets
    // Engine settings, not Retry; the engine itself gets no request.
    #[tokio::test]
    async fn an_engine_with_no_connection_points_to_engine_settings() {
        let failed = || browser_error("Cannot read the credential for Build box.".into());
        let window = listing(Source::Window(Err(failed())), None, |_| async {
            panic!("A window has its connection")
        })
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

    // Remove from recent reaches a running local engine that no window uses
    // through a client that never starts it, and a saved engine only while
    // remote connections are on.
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
