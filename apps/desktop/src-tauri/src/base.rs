//! One local connection while there are workbench windows. Each window
//! still has its own active router, including when that router is local.
use super::{EngineList, EngineState, Settings, SettingsFile, Workbenches, catalog, engine_client};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::Path,
    sync::{
        Arc, Mutex, Weak,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tauri::{Manager, State, Window, async_runtime::JoinHandle, ipc::Channel};
use tokio::sync::{Notify, OnceCell, watch};
use vvorkflow_protocol::{
    AgentCommands, DisplayScope, DisplaySlice, DisplaySnapshot, DisplayVersion, DisplayView,
    EngineError, ErrorCode, Event, Hello, InvalidateDisplay, MAX_DISPLAY_BOOTSTRAP,
    MAX_DISPLAY_PEERS, PROTOCOL_VERSION, PublishDisplay, ReadDisplay, Request,
};
use vvorkflow_server::EngineRouter;

// Retirement applies to the whole process, including local routers that
// already exist and a later window opened from the tray.
static RETIRED: AtomicBool = AtomicBool::new(false);

pub fn can_start() -> bool {
    !RETIRED.load(Ordering::Acquire)
}

const FIRST_PAINT: Duration = Duration::from_millis(500);

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Starting,
    Ready,
    Unavailable,
    Stopped,
    Retired,
}

#[derive(Default)]
pub struct BaseEngine {
    hold: Mutex<Option<Hold>>,
    // Serialize only the local mutations. Reads of peers stay parallel.
    write: tokio::sync::Mutex<()>,
    pub(super) inventory: super::agent_home::Scans,
    /// The commands of the agent programs of the local engine, which the
    /// supervisor sends to the engine at each connection and after each
    /// change.
    commands: watch::Sender<AgentCommands>,
}

struct Hold {
    display: Arc<BaseDisplay>,
    supervisor: JoinHandle<()>,
    listeners: HashMap<String, JoinHandle<()>>,
}

impl Drop for Hold {
    fn drop(&mut self) {
        self.supervisor.abort();
        for listener in self.listeners.values() {
            listener.abort();
        }
    }
}

// Only these live replies can supply engine facts. Parsing the reply as
// the protocol type drops roots, grants, program paths and arguments.
pub(super) enum Observation {
    Greeting,
    Profiles,
}

impl Observation {
    pub fn of(request: &Request) -> Option<Self> {
        match request {
            Request::Hello(_) => Some(Self::Greeting),
            Request::ListProfiles(_) => Some(Self::Profiles),
            _ => None,
        }
    }

    pub fn project(&self, value: &serde_json::Value) -> Option<DisplaySlice> {
        use vvorkflow_protocol::{DisplayFacts, DisplayProfile, TerminalProfile, Welcome};
        match self {
            Self::Greeting => {
                let welcome: Welcome = serde_json::from_value(value.clone()).ok()?;
                Some(DisplaySlice::Facts(DisplayFacts {
                    protocol: welcome.protocol,
                    engine_version: welcome.engine_version,
                    build_label: welcome.build_label,
                }))
            }
            Self::Profiles => {
                let profiles: Vec<TerminalProfile> = serde_json::from_value(value.clone()).ok()?;
                Some(DisplaySlice::Profiles(
                    profiles
                        .into_iter()
                        .map(|profile| DisplayProfile {
                            name: profile.name,
                            default: profile.default,
                        })
                        .collect(),
                ))
            }
        }
    }
}

impl BaseEngine {
    pub fn start(&self, app: &tauri::AppHandle, settings: &Path) {
        self.open(|| {
            let router = engine_client(None, settings.to_owned());
            super::pager::observe(app, None, &router);
            router
        });
    }

    fn open(&self, client: impl FnOnce() -> EngineState) {
        let mut hold = self.hold.lock().unwrap();
        if hold.is_none() && can_start() {
            let display = Arc::new(BaseDisplay::new(client()));
            let commands = self.commands.subscribe();
            *hold = Some(Hold {
                supervisor: tauri::async_runtime::spawn(supervise(display.clone(), commands)),
                display,
                listeners: HashMap::new(),
            });
        }
    }

    /// Keeps the commands of the agent programs of the local engine
    /// (`docs/architecture/workbench.md`, "IDE actions of agents", rule 6),
    /// and sends them to the engine when they change.
    pub fn set_commands(&self, commands: AgentCommands) {
        self.commands.send_if_modified(|current| {
            let changed = *current != commands;
            *current = commands;
            changed
        });
    }

    pub fn close(&self, label: &str, last: bool) {
        let mut current = self.hold.lock().unwrap();
        if last {
            *current = None;
        } else if let Some(hold) = current.as_mut()
            && let Some(listener) = hold.listeners.remove(label)
        {
            listener.abort();
        }
    }

    // An explicit tray stop suspends recovery until the next local request.
    pub fn pause(&self, paused: bool) {
        if let Some(hold) = self.hold.lock().unwrap().as_ref() {
            hold.display.paused.send_if_modified(|old| {
                let changed = *old != paused;
                *old = paused;
                changed
            });
        }
    }

    pub fn router(&self) -> EngineState {
        self.pause(false);
        self.hold
            .lock()
            .unwrap()
            .as_ref()
            .filter(|_| can_start())
            .ok_or_else(|| EngineError::failed("The base engine is unavailable."))?
            .display
            .router
            .clone()
    }

    // Take the revision before dispatch. A base outage must never prevent
    // a live read from a remote window.
    pub async fn version(&self) -> Option<DisplayVersion> {
        let display = self.hold.lock().unwrap().as_ref()?.display.clone();
        let snapshot = tokio::time::timeout(
            FIRST_PAINT,
            display.snapshot(ReadDisplay {
                sources: vec![],
                view: Some(DisplayView::Version),
            }),
        )
        .await
        .ok()??;
        Some(snapshot.version)
    }

    // A conflict calls for new source data. Never retry the old bytes at
    // the latest revision. A size limit leaves the earlier answer intact.
    pub async fn publish(
        &self,
        at: &DisplayVersion,
        engine: Option<String>,
        value: DisplaySlice,
    ) -> bool {
        let _write = self.write.lock().await;
        let Ok(router) = self.router() else {
            return false;
        };
        let request = Request::PublishDisplay(PublishDisplay {
            at: at.clone(),
            engine,
            value,
        });
        matches!(
            tokio::time::timeout(FIRST_PAINT, router.request(request)).await,
            Ok(Err(EngineError {
                code: ErrorCode::Conflict,
                ..
            }))
        )
    }

    pub async fn invalidate(&self, scope: DisplayScope) {
        let _write = self.write.lock().await;
        let Ok(router) = self.router() else { return };
        // A removal is still valid after an unrelated section was updated.
        // Serialize it against the new version, including an absent key.
        for _ in 0..4 {
            let Some(at) = self.version().await else {
                return;
            };
            let request = Request::InvalidateDisplay(InvalidateDisplay {
                at,
                scope: scope.clone(),
            });
            if !matches!(
                tokio::time::timeout(FIRST_PAINT, router.request(request)).await,
                Ok(Err(EngineError {
                    code: ErrorCode::Conflict,
                    ..
                }))
            ) {
                break;
            }
        }
    }

    // Replacing the listener on reload also closes the old page's channel.
    fn listen(&self, label: &str, channel: Channel<Status>) -> Option<Arc<BaseDisplay>> {
        let mut current = self.hold.lock().unwrap();
        let hold = current.as_mut()?;
        hold.display.paused.send_replace(false);
        let mut status = hold.display.status.subscribe();
        let listener = tauri::async_runtime::spawn(async move {
            while status.changed().await.is_ok() {
                if channel.send(*status.borrow_and_update()).is_err() {
                    break;
                }
            }
        });
        if let Some(previous) = hold.listeners.insert(label.to_owned(), listener) {
            previous.abort();
        }
        Some(hold.display.clone())
    }
}

type Read = OnceCell<Option<DisplaySnapshot>>;

struct BaseDisplay {
    router: EngineState,
    status: watch::Sender<Status>,
    paused: watch::Sender<bool>,
    wake: Arc<Notify>,
    // Share only identical projections, including the window and its sources.
    reading: Mutex<(ReadDisplay, Weak<Read>)>,
}

impl BaseDisplay {
    fn new(router: EngineState) -> Self {
        let wake = Arc::new(Notify::new());
        if let Ok(client) = &router {
            let weak = Arc::downgrade(client);
            let signal = wake.clone();
            client.stream(move |bytes: Vec<u8>| {
                match serde_json::from_slice::<Event>(&bytes) {
                    Ok(Event::EngineRetired(_)) => {
                        RETIRED.store(true, Ordering::Release);
                        signal.notify_one();
                    }
                    Ok(Event::ConnectionClosed(_)) => signal.notify_one(),
                    _ => {}
                }
                if let Some(client) = weak.upgrade() {
                    client.ack(bytes.len());
                }
            });
        }
        Self {
            router,
            wake,
            status: watch::channel(Status::Starting).0,
            paused: watch::channel(false).0,
            reading: Mutex::default(),
        }
    }

    fn report(&self, next: Status) {
        self.status.send_if_modified(|old| {
            if *old == next {
                return false;
            }
            *old = next;
            true
        });
    }

    fn pending(&self, request: &ReadDisplay) -> Arc<Read> {
        let mut reading = self.reading.lock().unwrap();
        if request == &reading.0
            && let Some(read) = reading.1.upgrade()
        {
            return read;
        }
        let read = Arc::new(Read::new());
        *reading = (request.clone(), Arc::downgrade(&read));
        read
    }

    async fn snapshot(&self, request: ReadDisplay) -> Option<DisplaySnapshot> {
        let mut status = self.status.subscribe();
        let ready = *status.wait_for(|s| *s != Status::Starting).await.ok()?;
        if ready != Status::Ready || !can_start() {
            return None;
        }
        let read = self.pending(&request);
        read.get_or_init(|| async {
            let client = self.router.as_ref().ok()?;
            let value = client.request(Request::ReadDisplay(request)).await.ok()?;
            serde_json::from_value(value).ok()
        })
        .await;
        // Only concurrent callers need another copy.
        match Arc::try_unwrap(read) {
            Ok(cell) => cell.into_inner().flatten(),
            Err(read) => read.get().cloned().flatten(),
        }
    }
}

async fn connect(client: &EngineRouter) -> bool {
    client
        .request(Request::Hello(Hello {
            protocol: PROTOCOL_VERSION,
        }))
        .await
        .is_ok()
}

/// Sends the commands of the agent programs to the local engine, which keeps
/// them in a file of its own for its launches. A refusal leaves the commands
/// that the engine had, and the next connection sends them again.
async fn send_commands(client: &EngineRouter, commands: AgentCommands) {
    if let Err(error) = client.request(Request::SetAgentCommands(commands)).await {
        eprintln!("The local engine did not take the agent commands: {error}");
    }
}

async fn supervise(display: Arc<BaseDisplay>, mut commands: watch::Receiver<AgentCommands>) {
    let Ok(client) = &display.router else {
        display.report(Status::Unavailable);
        return;
    };
    let minimum = Duration::from_millis(500);
    let mut retry = minimum;
    let mut paused = display.paused.subscribe();
    while can_start() {
        if *paused.borrow() {
            display.report(Status::Stopped);
            drop(paused.wait_for(|stopped| !*stopped).await);
            display.report(Status::Starting);
        }
        if connect(client).await && can_start() {
            display.report(Status::Ready);
            // Each connection sends the commands, so an engine that started
            // after a change gets them too.
            commands.mark_changed();
            loop {
                tokio::select! {
                    () = display.wake.notified() => break,
                    Ok(()) = commands.changed() => {
                        let set = commands.borrow_and_update().clone();
                        send_commands(client, set).await;
                    }
                }
            }
            retry = minimum;
        }
        if !can_start() {
            break;
        }
        display.report(Status::Unavailable);
        tokio::time::sleep(retry).await;
        retry = (retry * 2).min(Duration::from_secs(10));
    }
    display.report(Status::Retired);
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Layout {
    view: View,
    side_bar_open: bool,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
enum View {
    Explorer,
    Workspaces,
    Search,
    SourceControl,
    Agents,
    Mail,
}

#[tauri::command]
pub fn remember_layout(window: Window, views: State<'_, Workbenches>, layout: Layout) {
    views.remember_layout(window.label(), layout);
}

#[derive(Serialize)]
pub struct Bootstrap {
    settings: Settings,
    engines: EngineList,
    layout: Option<Layout>,
    status: Status,
    display: Option<DisplaySnapshot>,
    overlays: Vec<Overlay>,
}

#[derive(Serialize)]
struct Overlay {
    engine: Option<String>,
    key: String,
    window: Option<&'static str>,
    drafts: Option<u32>,
}

fn eligible(catalog: &EngineList) -> Vec<String> {
    if catalog.remote_enabled != Some(true) {
        return Vec::new();
    }
    catalog
        .engines
        .iter()
        .filter(|item| !catalog.unavailable_credentials.contains(&item.id))
        .take(MAX_DISPLAY_PEERS)
        .map(|item| item.id.clone())
        .collect()
}

fn window_read(catalog: &EngineList, layout: Option<Layout>) -> ReadDisplay {
    let visible = layout
        .filter(|layout| layout.side_bar_open)
        .map(|layout| layout.view);
    let sharing = matches!(visible, Some(View::Workspaces));
    let mut sources = eligible(catalog);
    sources.retain(|id| {
        sharing || catalog.current.as_ref() == Some(id) || catalog.open_engines.contains(id)
    });
    ReadDisplay {
        sources,
        view: Some(DisplayView::Window {
            current: catalog.current.clone(),
            sharing,
            inventory: matches!(visible, Some(View::Agents)) && catalog.current.is_none(),
        }),
    }
}

fn overlays(views: &Workbenches, label: &str, snapshot: &DisplaySnapshot) -> Vec<Overlay> {
    let mut result = Vec::new();
    for entry in &snapshot.entries {
        let DisplaySlice::Workspaces(rows) = &entry.value else {
            continue;
        };
        let owners = views.owners(entry.engine.as_deref());
        let backups = entry
            .engine
            .as_ref()
            .map(|id| super::drafts_of(views, id.clone()));
        for row in rows {
            result.push(Overlay {
                engine: entry.engine.clone(),
                key: row.key.clone(),
                window: owners.get(&row.key).and_then(|owner| {
                    if owner.label != label {
                        Some("other")
                    } else {
                        owner.shows.then_some("this")
                    }
                }),
                drafts: backups.as_ref().map_or(row.drafts, |backups| {
                    u32::try_from(backups.drafts_in(&row.key)).ok()
                }),
            });
        }
    }
    result
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum FirstPaint {
    Complete(Box<Bootstrap>),
    Deferred {
        layout: Option<Layout>,
        status: Status,
    },
}

impl Bootstrap {
    // Count the actual JSON including claims, draft counts and settings.
    // Keep each list whole so an omitted answer never means an empty list.
    fn bounded(mut self) -> FirstPaint {
        let size = |v: &Self| serde_json::to_vec(v).expect("a bootstrap serializes").len();
        if size(&self) > MAX_DISPLAY_BOOTSTRAP {
            self.overlays.clear();
            self.display = None;
            if size(&self) > MAX_DISPLAY_BOOTSTRAP {
                return FirstPaint::Deferred {
                    layout: self.layout,
                    status: self.status,
                };
            }
        }
        FirstPaint::Complete(Box::new(self))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Surface {
    Engines,
    Workspaces,
}

#[derive(Serialize)]
pub struct SurfaceDisplay {
    display: DisplaySnapshot,
    overlays: Vec<Overlay>,
}

// A later read uses the current catalog. The page cannot supply source IDs.
#[tauri::command]
pub async fn surface_display(
    window: Window,
    views: State<'_, Workbenches>,
    surface: Surface,
) -> Result<Option<SurfaceDisplay>, EngineError> {
    let label = window.label().to_owned();
    let app = window.app_handle().clone();
    let base = views
        .base
        .hold
        .lock()
        .unwrap()
        .as_ref()
        .map(|hold| hold.display.clone());
    let Some(base) = base else { return Ok(None) };
    let request = ReadDisplay {
        sources: eligible(&views.engine_list(&label, catalog(&app).await?)),
        view: Some(match surface {
            Surface::Engines => DisplayView::Engines,
            Surface::Workspaces => DisplayView::Workspaces,
        }),
    };
    let Ok(Some(mut display)) = tokio::time::timeout(FIRST_PAINT, base.snapshot(request)).await
    else {
        return Ok(None);
    };
    let allowed = eligible(&views.engine_list(&label, catalog(&app).await?));
    display
        .entries
        .retain(|e| e.engine.as_ref().is_none_or(|id| allowed.contains(id)));
    crate::blocking::run(move || {
        let overlays = overlays(&app.state::<Workbenches>(), &label, &display);
        Some(SurfaceDisplay { display, overlays })
    })
    .await
}

#[tauri::command]
pub async fn bootstrap(
    window: Window,
    views: State<'_, Workbenches>,
    settings: State<'_, SettingsFile>,
    changes: Channel<Status>,
) -> Result<FirstPaint, EngineError> {
    let label = window.label();
    let app = window.app_handle().clone();
    let mut result = Bootstrap {
        settings: settings.read(),
        engines: views.engine_list(label, catalog(&app).await?),
        layout: views.layout(label),
        status: if can_start() {
            Status::Unavailable
        } else {
            Status::Retired
        },
        display: None,
        overlays: Vec::new(),
    };
    let Some(base) = views.base.listen(label, changes) else {
        return Ok(result.bounded());
    };
    let request = window_read(&result.engines, result.layout);
    let current = result.engines.current.clone();
    let deadline = tokio::time::Instant::now() + FIRST_PAINT;
    let snapshot = tokio::time::timeout_at(deadline, base.snapshot(request))
        .await
        .ok()
        .flatten();
    if !can_start() {
        result.status = Status::Retired;
    } else if let Some(mut snapshot) = snapshot {
        result.engines = views.engine_list(label, catalog(&app).await?);
        if current != result.engines.current {
            result.status = Status::Ready;
            return Ok(result.bounded());
        }
        let allowed = window_read(&result.engines, result.layout).sources;
        snapshot.entries.retain(|e| {
            if matches!(e.value, DisplaySlice::Inventory(_)) {
                return result.engines.current.is_none() && e.engine.is_none();
            }
            e.engine.as_ref().is_none_or(|id| allowed.contains(id))
        });
        // Reading a local backup for the first time can require disk I/O.
        // Keep it inside the same budget and off the runtime threads.
        let asking = label.to_owned();
        let joined = crate::blocking::run(move || {
            let rows = overlays(&app.state::<Workbenches>(), &asking, &snapshot);
            (snapshot, rows)
        });
        if let Ok(Ok((snapshot, rows))) = tokio::time::timeout_at(deadline, joined).await {
            result.overlays = rows;
            result.display = Some(snapshot);
        }
        result.status = Status::Ready;
    } else if *base.status.borrow() == Status::Ready {
        // A stalled snapshot must not leave a permanent error after recovery.
        base.wake.notify_one();
    }
    Ok(result.bounded())
}

#[cfg(test)]
mod tests {
    use super::super::RemoteEngine;
    use super::*;
    use tokio::time::timeout;
    use vvorkflow_server::{Endpoint, Limits, serve_configured};

    #[test]
    fn windows_only_request_open_sections_until_workspaces_is_visible() {
        let mut catalog = EngineList {
            remote_enabled: Some(true),
            current: Some("active".into()),
            open_engines: vec!["open".into()],
            engines: ["active", "open", "saved"]
                .map(|id| RemoteEngine {
                    id: id.into(),
                    name: id.into(),
                    address: "private".into(),
                })
                .to_vec(),
            ..EngineList::default()
        };
        assert_eq!(window_read(&catalog, None).sources, ["active", "open"]);
        let mut layout = Layout {
            view: View::Workspaces,
            side_bar_open: false,
        };
        assert_eq!(
            window_read(&catalog, Some(layout)).sources,
            ["active", "open"]
        );
        layout.side_bar_open = true;
        assert_eq!(
            window_read(&catalog, Some(layout)).sources,
            ["active", "open", "saved"]
        );
        layout.view = View::Agents;
        let inventory = |catalog: &EngineList| {
            matches!(
                window_read(catalog, Some(layout)).view,
                Some(DisplayView::Window {
                    inventory: true,
                    ..
                })
            )
        };
        assert!(!inventory(&catalog));
        catalog.current = None;
        assert!(inventory(&catalog));
    }

    #[test]
    fn first_paint_counts_overlays_and_can_defer_oversized_configuration() {
        let answer = |settings| {
            Bootstrap {
                settings,
                engines: EngineList::default(),
                layout: None,
                status: Status::Ready,
                display: Some(DisplaySnapshot {
                    version: DisplayVersion {
                        epoch: "one".into(),
                        revision: 1,
                    },
                    entries: vec![],
                    usage: vec![],
                }),
                overlays: vec![Overlay {
                    engine: None,
                    key: "x".repeat(MAX_DISPLAY_BOOTSTRAP),
                    window: None,
                    drafts: None,
                }],
            }
            .bounded()
        };
        let small = answer(Settings::default());
        assert!(serde_json::to_vec(&small).unwrap().len() <= MAX_DISPLAY_BOOTSTRAP);
        assert!(
            matches!(small,FirstPaint::Complete(v) if v.display.is_none() && v.overlays.is_empty())
        );
        let huge = answer(Settings {
            terminal_profile: Some("x".repeat(MAX_DISPLAY_BOOTSTRAP)),
            ..Settings::default()
        });
        assert!(serde_json::to_vec(&huge).unwrap().len() <= MAX_DISPLAY_BOOTSTRAP);
        assert!(matches!(huge, FirstPaint::Deferred { .. }));
    }

    #[test]
    fn only_display_fields_leave_a_live_response() {
        use serde_json::json;
        let hello = json!({"root":"/private","protocol":21,"engineVersion":"1.2.3",
            "buildLabel":"preview","permissions":[]});
        let facts = Observation::Greeting.project(&hello).unwrap();
        assert_eq!(
            serde_json::to_value(facts).unwrap(),
            json!({"kind":"facts",
            "data":{"protocol":21,"engineVersion":"1.2.3","buildLabel":"preview"}})
        );
        let profiles =
            json!([{"name":"shell","program":"/bin/sh","arguments":["private"],"default":true}]);
        let names = Observation::Profiles.project(&profiles).unwrap();
        assert_eq!(
            serde_json::to_value(names).unwrap(),
            json!({"kind":"profiles",
            "data":[{"name":"shell","default":true}]})
        );
        assert!(Observation::Greeting.project(&profiles).is_none());
        assert!(Observation::Profiles.project(&hello).is_none());
    }

    #[test]
    fn only_saved_available_sources_fit_in_a_read() {
        let mut catalog = EngineList {
            engines: (0..MAX_DISPLAY_PEERS + 2)
                .map(|i| RemoteEngine {
                    id: i.to_string(),
                    name: "example".into(),
                    address: "private".into(),
                })
                .collect(),
            unavailable_credentials: vec!["0".into()],
            ..EngineList::default()
        };
        assert!(eligible(&catalog).is_empty());
        catalog.remote_enabled = Some(false);
        assert!(eligible(&catalog).is_empty());
        catalog.remote_enabled = Some(true);
        let allowed = eligible(&catalog);
        assert_eq!(allowed.len(), MAX_DISPLAY_PEERS);
        assert_eq!(allowed[0], "1");
        let base = BaseDisplay::new(Err(EngineError::failed("offline")));
        let allowed = ReadDisplay {
            sources: allowed,
            view: Some(DisplayView::Engines),
        };
        let read = base.pending(&allowed);
        assert!(Arc::ptr_eq(&read, &base.pending(&allowed)));
        assert!(!Arc::ptr_eq(
            &read,
            &base.pending(&ReadDisplay {
                view: Some(DisplayView::Workspaces),
                ..allowed.clone()
            })
        ));
        assert_eq!(Arc::strong_count(&read), 1);
    }

    #[tokio::test]
    async fn a_slow_start_does_not_hold_the_page_or_cancel_startup() {
        let base = BaseDisplay::new(Err(EngineError::failed("offline")));
        assert!(
            timeout(FIRST_PAINT, base.snapshot(ReadDisplay::default()))
                .await
                .is_err()
        );
        assert_eq!(*base.status.borrow(), Status::Starting);
        let base = Arc::new(base);
        supervise(base.clone(), watch::channel(AgentCommands::default()).1).await;
        assert!(base.snapshot(ReadDisplay::default()).await.is_none());
        assert_eq!(*base.status.borrow(), Status::Unavailable);
    }

    #[tokio::test]
    async fn one_hold_recovers_and_only_the_last_window_releases_it() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().canonicalize().unwrap();
        let endpoint = Endpoint::in_folder(path.join("run"));
        let projects = path.join("projects");
        std::fs::create_dir(&projects).unwrap();
        let base = BaseEngine::default();
        let commands = |program: &str| -> AgentCommands {
            serde_json::from_value(serde_json::json!({"codex": {"program": program, "args": ""}}))
                .unwrap()
        };
        // The commands before the engine starts reach it at its connection.
        base.set_commands(commands("/opt/codex"));
        let kept = path.join("agent-commands.json");
        let engine_keeps = |program: &str| {
            let (kept, want) = (kept.clone(), commands(program));
            async move {
                while std::fs::read(&kept)
                    .ok()
                    .and_then(|bytes| serde_json::from_slice::<AgentCommands>(&bytes).ok())
                    != Some(want.clone())
                {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
            }
        };
        let open = || {
            base.open(|| {
                Ok(Arc::new(
                    EngineRouter::new(endpoint.clone(), || {
                        panic!("a retired or disabled starter must never spawn")
                    })
                    .start_when(|| false),
                ))
            });
            base.hold
                .lock()
                .unwrap()
                .as_ref()
                .unwrap()
                .display
                .status
                .subscribe()
        };
        let start = || {
            let endpoint = endpoint.clone();
            let engine = Arc::new(vvorkflow_engine::Engine::new(&projects).unwrap());
            let limits = Limits {
                idle: Duration::from_secs(2),
                ..Limits::default()
            };
            let file = path.join("settings.json");
            tokio::spawn(async move {
                serve_configured(&endpoint, engine, limits, None, None, Some(file))
                    .await
                    .unwrap()
            })
        };
        timeout(Duration::from_secs(15), async {
            let mut state = open();
            drop(
                state
                    .wait_for(|status| *status == Status::Unavailable)
                    .await
                    .unwrap(),
            );
            let mut server = start();
            drop(
                state
                    .wait_for(|status| *status == Status::Ready)
                    .await
                    .unwrap(),
            );
            engine_keeps("/opt/codex").await;
            // A change of the settings reaches the connected engine.
            base.set_commands(commands("/usr/bin/codex"));
            engine_keeps("/usr/bin/codex").await;
            base.open(|| panic!("a second window must share the hold"));
            let display = base.hold.lock().unwrap().as_ref().unwrap().display.clone();
            let snapshot = display.snapshot(ReadDisplay::default()).await.unwrap();
            assert!(snapshot.entries.is_empty());
            let id = Some("peer".to_owned());
            let value = DisplaySlice::Workspaces(vec![vvorkflow_protocol::DisplayWorkspace {
                key: "/web".into(),
                name: "web".into(),
                file: None,
                terminals: Some(1),
                drafts: None,
            }]);
            assert!(
                !base
                    .publish(&snapshot.version, id.clone(), value.clone())
                    .await
            );
            let warm = display
                .snapshot(ReadDisplay {
                    sources: vec!["peer".into()],
                    view: None,
                })
                .await
                .unwrap();
            assert_eq!(warm.entries[0].value, value);
            assert!(
                display
                    .snapshot(ReadDisplay::default())
                    .await
                    .unwrap()
                    .entries
                    .is_empty()
            );
            base.invalidate(DisplayScope::Workspace {
                engine: id.clone(),
                key: "/web".into(),
            })
            .await;
            assert!(base.publish(&warm.version, id, value).await);
            assert_eq!(
                display
                    .snapshot(ReadDisplay {
                        sources: vec!["peer".into()],
                        view: None
                    })
                    .await
                    .unwrap()
                    .entries[0]
                    .value,
                DisplaySlice::Workspaces(vec![])
            );
            drop(display);
            base.close("first", false);
            assert!(base.router().is_ok());
            assert!(
                timeout(Duration::from_millis(2200), &mut server)
                    .await
                    .is_err()
            );
            base.close("last", true);
            assert!(base.router().is_err());
            server.await.unwrap();
            let server = start();
            let mut reopened = open();
            drop(
                reopened
                    .wait_for(|status| *status == Status::Ready)
                    .await
                    .unwrap(),
            );
            let client = base.router().unwrap();
            base.pause(true);
            client
                .request(Request::Shutdown(vvorkflow_protocol::Shutdown {
                    force: None,
                }))
                .await
                .unwrap();
            server.await.unwrap();
            drop(reopened.wait_for(|s| *s == Status::Stopped).await.unwrap());
            base.close("reopened", true);
        })
        .await
        .unwrap();
    }
}
