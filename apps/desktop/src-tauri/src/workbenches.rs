//! A workbench owns its router, byte acknowledgments, workspace lease and
//! media listener. Local routers share the daemon, never their stream sinks.
//!
//! A window owns the workspace that it shows and the workspaces that it
//! continues, on its engine (`docs/architecture/workspaces.md`, "Terminals of
//! a workspace"): no other window of the app owns them at the same time.
mod drops;
use super::{
    EngineState, MAIN_WEBVIEW, access,
    base::{BaseEngine, Layout},
    engine_client,
    engines::{EngineList, Engines},
    media_listener, read_range,
    settings::SettingsFile,
};
use drops::DroppedPaths;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
};
use tauri::{AppHandle, Emitter, Manager, Window};
use vvorkflow_protocol::{EngineError, Request};

type Route = (
    std::sync::Arc<vvorkflow_server::EngineRouter>,
    Option<String>,
);

pub struct Workbench {
    engine: EngineState,
    current: Option<String>,
    /// The keys of the workspaces that the window owns: the key of its
    /// workspace first, then the keys of the workspaces that it continues.
    workspaces: Vec<String>,
    /// The folders that the window opens at start, which a later start of
    /// the app or a switch to a workspace of another engine handed over, or
    /// none.
    pub(crate) startup: Option<Vec<String>>,
    layout: Option<Layout>,
    dropped: DroppedPaths,
    transfers: super::transfers::Owner,
    media: Option<media_listener::MediaListener>,
}

impl Workbench {
    pub fn new(
        app: &AppHandle,
        engine: EngineState,
        current: Option<String>,
    ) -> Result<Self, EngineError> {
        if current.is_some() {
            super::pager::observe(app, current.clone(), &engine);
        }
        let media = if cfg!(target_os = "linux") {
            let router = engine.clone();
            Some(
                media_listener::start(move |read| read_range(router.clone(), read))
                    .map_err(|e| EngineError::failed(e.to_string()))?,
            )
        } else {
            None
        };
        Ok(Self {
            engine,
            current,
            media,
            layout: None,
            dropped: DroppedPaths::default(),
            transfers: super::transfers::Owner::default(),
            workspaces: Vec::new(),
            startup: None,
        })
    }
}

/// The window that owns a workspace.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Owner {
    pub label: String,
    /// Whether the window shows the workspace, and does not only continue it.
    pub shows: bool,
}

pub struct Workbenches {
    pub base: BaseEngine,
    pub lists: super::workspace_list::Reads,
    views: Mutex<HashMap<String, Workbench>>,
    next: AtomicU64,
    pub settings: PathBuf,
    /// The draft counts and the journals of the local backups of the remote
    /// workspaces.
    pub drafts: std::sync::Arc<crate::drafts::BackupCache>,
}

impl Workbenches {
    pub fn new(settings: PathBuf) -> Self {
        Self {
            base: BaseEngine::default(),
            lists: Default::default(),
            views: Mutex::default(),
            next: AtomicU64::new(1),
            settings,
            drafts: std::sync::Arc::default(),
        }
    }

    pub fn router(&self, label: &str) -> EngineState {
        self.route(label).map(|(router, _)| router)
    }

    /// A window without a credential or with an offline router must not
    /// hide another window that has an open connection to the same engine.
    pub fn pager_remotes(
        &self,
    ) -> std::collections::BTreeMap<String, std::sync::Arc<vvorkflow_server::EngineRouter>> {
        self.views
            .lock()
            .unwrap()
            .values()
            .filter_map(|view| {
                let id = view.current.as_ref()?;
                let router = view.engine.as_ref().ok()?;
                (!router.is_local() && *router.pager().borrow())
                    .then(|| (id.clone(), router.clone()))
            })
            .collect()
    }
    pub(crate) fn transfers(&self, label: &str) -> Result<super::transfers::Route, EngineError> {
        let views = self.views.lock().unwrap();
        let view = views.get(label).ok_or_else(closed)?;
        let router = view.engine.clone()?;
        if router.is_local() {
            return Err(EngineError::invalid("Transfers need a remote window."));
        }
        Ok((router, view.transfers.0.clone()))
    }
    pub fn route(&self, label: &str) -> Result<Route, EngineError> {
        let views = self.views.lock().unwrap();
        let view = views.get(label).ok_or_else(closed)?;
        Ok((view.engine.clone()?, view.current.clone()))
    }
    /// The folders that a later start of the app handed to the window.
    pub fn startup(&self, label: &str) -> Option<Vec<String>> {
        self.views
            .lock()
            .unwrap()
            .get(label)
            .and_then(|v| v.startup.clone())
    }
    /// The key of the workspace that the window shows, if it shows one.
    pub fn workspace(&self, label: &str) -> Option<String> {
        self.views
            .lock()
            .unwrap()
            .get(label)
            .and_then(|v| v.workspaces.first().cloned())
    }
    pub fn current(&self, label: &str) -> Option<String> {
        self.views
            .lock()
            .unwrap()
            .get(label)
            .and_then(|v| v.current.clone())
    }
    /// The list of the engines for the window `label`: its engine, and Retry
    /// access for an engine whose router the window could not make, until a
    /// change of engine replaces the router. So a failed connection after
    /// Retry, or a credential that another window read since, keeps the
    /// action in this window (`docs/architecture/peers.md`, "Connection
    /// manager").
    pub fn engine_list(&self, label: &str, mut list: EngineList) -> EngineList {
        let views = self.views.lock().unwrap();
        list.open_engines = views
            .values()
            .filter_map(|view| view.current.clone())
            .collect();
        list.open_engines.sort();
        list.open_engines.dedup();
        let view = views.get(label);
        list.current = view.and_then(|v| v.current.clone());
        if let Some(id) = view
            .filter(|v| v.engine.is_err())
            .and_then(|v| v.current.clone())
            && !list.unavailable_credentials.contains(&id)
        {
            list.unavailable_credentials.push(id);
        }
        list
    }

    pub fn media(&self, label: &str) -> Option<String> {
        self.views
            .lock()
            .unwrap()
            .get(label)
            .and_then(|v| v.media.as_ref().map(|m| m.base.clone()))
    }
    pub fn contains(&self, label: &str) -> bool {
        self.views.lock().unwrap().contains_key(label)
    }
    pub fn in_use(&self, id: &str) -> bool {
        self.views
            .lock()
            .unwrap()
            .values()
            .any(|v| v.current.as_deref() == Some(id))
    }
    /// The window that owns the workspace of the first folder that a later
    /// start of the app handed over, on the local engine, as its new window
    /// would open it.
    pub fn owner_of_folder(&self, folders: &[String]) -> Option<String> {
        let path = std::path::Path::new(folders.first()?);
        // The engine keys a workspace by the real path of what it opens.
        let canonical = path
            .is_absolute()
            .then(|| vvorkflow_engine::RealPath::resolve(path).ok())??;
        let key = canonical.as_str();
        self.views
            .lock()
            .unwrap()
            .iter()
            .find(|(_, view)| view.current.is_none() && view.workspaces.iter().any(|k| k == key))
            .map(|(label, _)| label.clone())
    }
    pub fn multiple(&self) -> bool {
        self.views.lock().unwrap().len() > 1
    }
    pub async fn set_remote_enabled(&self, enabled: bool) {
        let routers: Vec<_> = self
            .views
            .lock()
            .unwrap()
            .values()
            .filter_map(|v| v.engine.clone().ok())
            .filter(|router| !router.is_local())
            .collect();
        for router in routers {
            router.set_remote_enabled(enabled).await;
        }
    }

    /// The engines that the windows use, the local engine first, each with
    /// the router of one of its windows. An engine that no window uses is
    /// not here, so no list wakes it.
    pub fn engines(&self) -> Vec<(Option<String>, EngineState)> {
        let views = self.views.lock().unwrap();
        let mut engines: Vec<(Option<String>, EngineState)> = Vec::new();
        for view in views.values() {
            if !engines.iter().any(|(id, _)| *id == view.current) {
                engines.push((view.current.clone(), view.engine.clone()));
            }
        }
        engines.sort_by_key(|(id, _)| id.clone());
        engines
    }

    /// The window that owns the workspace `key` on the engine `engine`: the
    /// window that shows it or continues it.
    pub fn owner(&self, engine: Option<&str>, key: &str) -> Option<String> {
        self.owners(engine).remove(key).map(|owner| owner.label)
    }

    /// The window that owns each workspace on the engine `engine`.
    pub fn owners(&self, engine: Option<&str>) -> HashMap<String, Owner> {
        self.views
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, view)| view.current.as_deref() == engine)
            .flat_map(|(label, view)| {
                view.workspaces.iter().enumerate().map(move |(index, key)| {
                    let owner = Owner {
                        label: label.clone(),
                        shows: index == 0,
                    };
                    (key.clone(), owner)
                })
            })
            .collect()
    }

    pub fn layout(&self, label: &str) -> Option<Layout> {
        self.views
            .lock()
            .unwrap()
            .get(label)
            .and_then(|view| view.layout)
    }

    pub fn remember_layout(&self, label: &str, layout: Layout) {
        if let Some(view) = self.views.lock().unwrap().get_mut(label) {
            view.layout = Some(layout);
        }
    }

    pub fn replace(&self, label: &str, mut view: Workbench) -> Result<(), EngineError> {
        let mut views = self.views.lock().unwrap();
        let previous = views.get_mut(label).ok_or_else(closed)?;
        view.layout = previous.layout;
        *previous = view;
        Ok(())
    }

    // Adding a second folder can write an existing workspace file before
    // the UI tries to claim the result. Check the owner before dispatch,
    // including for drafts that the app saves locally for a remote engine.
    pub async fn check_workspace_write(
        &self,
        label: &str,
        engine: Option<&str>,
        request: &Request,
    ) -> Result<(), EngineError> {
        let key = match request {
            Request::SaveWorkspaceState(save) => &save.key,
            Request::WriteWorkspace(write) => &write.path,
            _ => return Ok(()),
        };
        if !self.multiple() {
            return Ok(());
        }
        // Only the engine that owns a path can resolve its aliases.
        let canonical = if engine.is_none() && matches!(request, Request::WriteWorkspace(_)) {
            let path = PathBuf::from(key);
            crate::blocking::run(move || vvorkflow_engine::RealPath::resolve(path).ok()).await?
        } else {
            None
        };
        let views = self.views.lock().unwrap();
        if views.iter().any(|(id, view)| {
            id != label
                && view.current.as_deref() == engine
                && view.workspaces.iter().any(|owner| {
                    owner == key || canonical.as_ref().is_some_and(|p| p.as_str() == owner)
                })
        }) {
            return Err(EngineError::failed(
                "This workspace is open in another window. Use that window or choose a different file.",
            ));
        }
        Ok(())
    }

    /// Gives the window `label` the workspace `key`, or none, and the
    /// workspaces of `continues` that no other window owns on its engine.
    fn claim(
        &self,
        label: &str,
        key: Option<String>,
        continues: Vec<String>,
    ) -> Result<Claim, EngineError> {
        let mut views = self.views.lock().unwrap();
        let current = &views.get(label).ok_or_else(closed)?.current;
        let owner = |wanted: &str| {
            views
                .iter()
                .find(|(id, view)| {
                    id.as_str() != label
                        && &view.current == current
                        && view.workspaces.iter().any(|owned| owned == wanted)
                })
                .map(|(id, _)| id.clone())
        };
        let Some(key) = key else {
            views.get_mut(label).unwrap().workspaces.clear();
            return Ok(Claim::Owned(Vec::new()));
        };
        if let Some(other) = owner(&key) {
            return Ok(Claim::Taken(other));
        }
        let mut kept: Vec<String> = Vec::new();
        for wanted in continues {
            if wanted != key && !kept.contains(&wanted) && owner(&wanted).is_none() {
                kept.push(wanted);
            }
        }
        views.get_mut(label).unwrap().workspaces =
            std::iter::once(key).chain(kept.iter().cloned()).collect();
        Ok(Claim::Owned(kept))
    }

    /// The workbenches that read the saved settings again: each one but the
    /// window that changed them, or each one after a change of the app core.
    fn settings_recipients(&self, writer: Option<&str>) -> Vec<String> {
        self.views
            .lock()
            .unwrap()
            .keys()
            .filter(|label| Some(label.as_str()) != writer)
            .cloned()
            .collect()
    }

    /// The remote engine of the window `label` and the workspaces that the
    /// window shows on it, or none for a window of the local engine.
    fn shown(&self, label: &str) -> Option<(String, Vec<String>)> {
        let views = self.views.lock().unwrap();
        let view = views.get(label)?;
        Some((view.current.clone()?, view.workspaces.clone()))
    }

    pub fn remove(&self, label: &str) {
        let mut views = self.views.lock().unwrap();
        if views.remove(label).is_some() {
            self.base.close(label, views.is_empty());
        }
    }
}

/// Send no settings data. Release the views lock before emitting an event.
pub fn settings_changed(app: &AppHandle, writer: Option<&str>) {
    let Some(views) = app.try_state::<Workbenches>() else {
        return;
    };
    if let Some(settings) = app.try_state::<SettingsFile>() {
        views
            .base
            .set_commands(settings.read().local_agent_commands());
    }
    for label in views.settings_recipients(writer) {
        let _ = app.emit_to(label.as_str(), "settings-changed", ());
    }
}

/// Zooms the page of each workbench window, and not the pages of the
/// browser tabs, which have zooms of their own.
pub fn zoom(app: &AppHandle, factor: f64) {
    let labels: Vec<String> = app
        .state::<Workbenches>()
        .views
        .lock()
        .unwrap()
        .keys()
        .cloned()
        .collect();
    for label in labels {
        if let Some(page) = app.get_webview(&label) {
            let _ = page.set_zoom(factor);
        }
    }
}

/// What a claim gives a window.
#[derive(Debug, PartialEq)]
enum Claim {
    /// The window owns the workspace, and these workspaces that it continues.
    Owned(Vec<String>),
    /// The window with this label owns the workspace.
    Taken(String),
}

fn closed() -> EngineError {
    EngineError::failed("The workspace window closed.")
}

/// The engine of a window, and the id of its remote engine.
pub type Picked = (EngineState, Option<String>);

/// The engine of the first window (`docs/architecture/workspaces.md`,
/// "Startup"): the local engine for the folders of the command line, else
/// the engine that a window moved to last, or the local engine when remote
/// connections are off or that engine is gone. A saved engine that does not
/// answer or whose credential the app cannot read stays the engine of the
/// window, which then shows the error. The base runs independently.
/// The credential store can be slow or wait for the user.
pub fn picked(engines: &Engines, settings: &Path, folders: bool) -> Picked {
    let local = || (engine_client(None, settings.to_owned()), None);
    if folders || !vvorkflow_server::access::configured(settings) {
        return local();
    }
    let current = engines.list().current;
    let engine = match engines.current() {
        Ok(None) => return local(),
        Err(error) if error.code == vvorkflow_protocol::ErrorCode::NotFound => return local(),
        target => target.and_then(|target| engine_client(target, settings.to_owned())),
    };
    (engine, current)
}

/// Picks the engine of the first window with `pick` on a thread of its own,
/// and gives it to `open` there. The credential store can be slow or wait
/// for the user, and the thread that starts the app runs its windows, so it
/// MUST go on.
pub fn first(
    pick: impl FnOnce() -> Picked + Send + 'static,
    open: impl FnOnce(Picked) + Send + 'static,
) -> std::io::Result<()> {
    std::thread::Builder::new()
        .name("first window".into())
        .spawn(move || open(pick()))
        .map(drop)
}

/// Opens the first window of the app with the engine that the app picked.
pub fn open_first(app: &AppHandle, (engine, current): Picked) -> Result<String, EngineError> {
    build(app, true, engine, current, None)
}

/// Opens the window of a start of the app, on the engine that it picks on a
/// thread of its own ([`first`]). `failed` gets the error of a window that
/// does not open.
pub fn open_picked(
    app: &AppHandle,
    failed: impl FnOnce(&AppHandle, EngineError) + Send + 'static,
) -> std::io::Result<()> {
    let (reader, handle) = (app.clone(), app.clone());
    let settings = app.state::<Workbenches>().settings.clone();
    let folders = !app.state::<super::StartupFolders>().0.is_empty();
    first(
        move || picked(&reader.state::<Engines>(), &settings, folders),
        move |picked| {
            if let Err(error) = open_first(&handle, picked) {
                failed(&handle, error);
            }
        },
    )
}

/// Opens another window, on the local engine, with the folders that a later
/// start of the app handed over.
pub fn open(app: &AppHandle, startup: Option<Vec<String>>) -> Result<String, EngineError> {
    let settings = app.state::<Workbenches>().settings.clone();
    open_on(app, engine_client(None, settings), None, startup)
}

/// Opens a new window on the engine of `engine`, the local engine for none,
/// with the folders of `startup`.
pub fn open_on(
    app: &AppHandle,
    engine: EngineState,
    current: Option<String>,
    startup: Option<Vec<String>>,
) -> Result<String, EngineError> {
    build(app, false, engine, current, startup)
}

/// Tells each window that the workspaces of the windows changed, so that
/// their lists of the workspaces read them again.
pub fn claims_changed(app: &AppHandle) {
    for label in app.windows().keys() {
        let _ = app.emit_to(label.as_str(), "workspace-claims", ());
    }
}

fn build(
    app: &AppHandle,
    main: bool,
    engine: EngineState,
    current: Option<String>,
    startup: Option<Vec<String>>,
) -> Result<String, EngineError> {
    let views = app.state::<Workbenches>();
    let mut config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == MAIN_WEBVIEW)
        .cloned()
        .ok_or_else(closed)?;
    if !main {
        config.label = format!("workbench-{}", views.next.fetch_add(1, Ordering::Relaxed));
    }
    let label = config.label.clone();
    let mut view = Workbench::new(app, engine, current)?;
    view.startup = startup;
    {
        let mut open = views.views.lock().unwrap();
        views.base.start(app, &views.settings);
        open.insert(label.clone(), view);
    }
    let result = tauri::WebviewWindowBuilder::from_config(app, &config).and_then(|builder| {
        builder
            .on_web_resource_request(crate::worker_policy::add)
            .enable_clipboard_access()
            .build()
    });
    match result {
        // The page takes the zoom of the settings before it loads, so it
        // does not show at another zoom first.
        Ok(window) => {
            #[cfg(target_os = "linux")]
            prevent_pinch_zoom(&window);
            // The workbench has no browser keys of WebView2, also not F12 of
            // DevTools; a debug build opens DevTools with the window instead.
            #[cfg(debug_assertions)]
            if std::env::var_os("VVORKFLOW_DEVTOOLS").is_some() {
                window.open_devtools();
            }
            let _ = window.set_zoom(app.state::<SettingsFile>().zoom_factor());
            super::tray::window_opened(app);
            Ok(label)
        }
        Err(error) => {
            views.remove(&label);
            Err(EngineError::failed(error.to_string()))
        }
    }
}

// WebKitGTK scales the visual viewport on a native pinch without sending
// a wheel event. Stop only that gesture in the workbench. Browser tabs
// have their own webviews and keep their own zoom.
#[cfg(target_os = "linux")]
fn prevent_pinch_zoom(window: &tauri::WebviewWindow) {
    use gtk::{gdk::EventType, prelude::WidgetExt};
    let _ = window.with_webview(|view| {
        view.inner()
            .connect_event(|_, event| (event.event_type() == EventType::TouchpadPinch).into());
    });
}

/// Gives the focus to the window of a later start of the app: the window
/// that owns the workspace of its first folder, as a second claim does, or a
/// new window with its folders.
pub fn open_handed(app: &AppHandle, folders: Vec<String>) -> Result<(), String> {
    let label = match app.state::<Workbenches>().owner_of_folder(&folders) {
        Some(owner) => owner,
        None => {
            open(app, Some(folders).filter(|f| !f.is_empty())).map_err(|error| error.message)?
        }
    };
    focus(app, &label).map_err(|error| error.message)
}

pub fn focus(app: &AppHandle, label: &str) -> Result<(), EngineError> {
    let target = app.get_window(label).ok_or_else(closed)?;
    let _ = target.unminimize();
    take_foreground(&target).map_err(|err| EngineError::failed(err.to_string()))
}

/// Brings a window to the foreground as the system allows, and never with a
/// pressed key: on Windows, `set_focus` presses Alt when the system refuses,
/// and that ends a composition of the IME in the window of another program.
/// Windows lets the app take the foreground when it has the foreground, or
/// when a later start that may take it lets the app take it
/// (`instance::start`). Else the taskbar button of the window flashes.
#[cfg(windows)]
fn take_foreground(window: &tauri::Window) -> tauri::Result<()> {
    use windows_sys::Win32::UI::WindowsAndMessaging::SetForegroundWindow;
    let handle = window.hwnd()?;
    // SAFETY: the handle is the handle of an open window of this app.
    if unsafe { SetForegroundWindow(handle.0) } == 0 {
        window.request_user_attention(Some(tauri::UserAttentionType::Informational))?;
    }
    Ok(())
}

#[cfg(not(windows))]
fn take_foreground(window: &tauri::Window) -> tauri::Result<()> {
    window.set_focus()
}

#[tauri::command]
pub async fn new_window(app: AppHandle) -> Result<(), EngineError> {
    open(&app, None).map(|_| ())
}

/// Gives the window the workspace `key`, or none, and the workspaces of
/// `continues` that no other window owns.
///
/// Returns the keys of `continues` that the window owns now, or none when
/// another window owns `key`: that window gets the focus.
#[tauri::command]
pub fn claim_workspace(
    app: AppHandle,
    window: Window,
    key: Option<String>,
    continues: Vec<String>,
) -> Result<Option<Vec<String>>, EngineError> {
    let views = window.state::<Workbenches>();
    let before = views.shown(window.label());
    match views.claim(window.label(), key, continues)? {
        Claim::Owned(kept) => {
            compact_hidden(&views, before, window.label());
            claims_changed(&app);
            Ok(Some(kept))
        }
        Claim::Taken(other) => focus(&app, &other).map(|()| None),
    }
}

/// Writes the whole local backup of each workspace of a remote engine that
/// the window `label` showed in `before` and shows no more, off the thread
/// of the caller, so that an app of an earlier version reads the last
/// backup (`docs/architecture/workspaces.md`, "Workspace backups").
fn compact_hidden(views: &Workbenches, before: Option<(String, Vec<String>)>, label: &str) {
    let Some((engine, shown)) = before else {
        return;
    };
    let now = views
        .shown(label)
        .filter(|(current, _)| *current == engine)
        .map(|(_, keys)| keys)
        .unwrap_or_default();
    let hidden: Vec<String> = shown.into_iter().filter(|key| !now.contains(key)).collect();
    if hidden.is_empty() {
        return;
    }
    let drafts = super::drafts_of(views, engine);
    tauri::async_runtime::spawn(crate::blocking::run(move || {
        for key in hidden {
            drafts.compact(&key);
        }
    }));
}

pub fn destroyed(window: &Window) {
    let views = window.state::<Workbenches>();
    let before = views.shown(window.label());
    views.remove(window.label());
    compact_hidden(&views, before, window.label());
    window.state::<access::Pairing>().close(window.label());
    claims_changed(window.app_handle());
}

#[cfg(test)]
mod tests {
    use super::*;

    fn three_windows() -> Workbenches {
        let views = Workbenches::new(PathBuf::new());
        for (label, current) in [
            ("main", None),
            ("workbench-1", None),
            ("workbench-2", Some("peer".into())),
        ] {
            views.views.lock().unwrap().insert(
                label.to_owned(),
                Workbench {
                    current,
                    engine: Err(closed()),
                    layout: None,
                    dropped: DroppedPaths::default(),
                    transfers: Default::default(),
                    workspaces: Vec::new(),
                    startup: None,
                    media: None,
                },
            );
        }
        views
    }

    #[test]
    fn a_settings_change_notifies_each_window_but_the_one_that_made_it() {
        let views = three_windows();
        let mut labels = views.settings_recipients(Some("workbench-1"));
        labels.sort();
        assert_eq!(labels, ["main", "workbench-2"]);
        // A change of the app core itself, such as the removal of an
        // engine, goes to each window.
        let mut labels = views.settings_recipients(None);
        labels.sort();
        assert_eq!(labels, ["main", "workbench-1", "workbench-2"]);
        views.remove("main");
        assert_eq!(
            views.settings_recipients(Some("workbench-2")),
            ["workbench-1"]
        );
        views.remove("workbench-1");
        assert!(views.settings_recipients(Some("workbench-2")).is_empty());
    }

    #[test]
    fn a_route_change_keeps_only_its_own_sidebar() {
        let views = three_windows();
        let layout = serde_json::json!({"view": "workspaces", "sideBarOpen": false});
        views.remember_layout("main", serde_json::from_value(layout.clone()).unwrap());
        let next = views.views.lock().unwrap().remove("workbench-1").unwrap();
        views.replace("main", next).unwrap();
        assert_eq!(serde_json::to_value(views.layout("main")).unwrap(), layout);
        assert!(views.layout("workbench-2").is_none());
        views.remove("main");
        assert!(views.layout("main").is_none());
    }

    #[test]
    fn the_window_keeps_the_listener_state_and_the_trust_file_error() {
        let views = three_windows();
        let catalog = EngineList {
            remote_enabled: Some(true),
            paired_problem: Some("Cannot read the trust file.".into()),
            ..Default::default()
        };
        let list = views.engine_list("main", catalog);
        assert_eq!(list.open_engines, ["peer"]);
        assert_eq!(list.remote_enabled, Some(true));
        assert_eq!(
            list.paired_problem.as_deref(),
            Some("Cannot read the trust file.")
        );
    }

    // Start on a saved engine whose credential the app could not read, then
    // Retry access while the engine is offline: the read fills the shared
    // cache, the connection fails, and the window keeps its failed router.
    #[test]
    fn a_window_keeps_retry_until_its_router_is_replaced() {
        let views = three_windows();
        let catalog = || EngineList {
            current: Some("someone else".into()),
            ..Default::default()
        };
        let list = views.engine_list("workbench-2", catalog());
        assert_eq!(list.current.as_deref(), Some("peer"));
        assert_eq!(list.unavailable_credentials, ["peer"]);
        // A window on the local engine has nothing to retry.
        let list = views.engine_list("main", catalog());
        assert_eq!(list.current, None);
        assert!(list.unavailable_credentials.is_empty());
        // The catalog names it too: once.
        let mut failed = catalog();
        failed.unavailable_credentials.push("peer".into());
        let list = views.engine_list("workbench-2", failed);
        assert_eq!(list.unavailable_credentials, ["peer"]);
        // A new router ends it.
        let router = std::sync::Arc::new(vvorkflow_server::EngineRouter::remote(
            "127.0.0.1:1".into(),
            vvorkflow_server::Token::new(&"a".repeat(32)).unwrap(),
        ));
        views
            .views
            .lock()
            .unwrap()
            .get_mut("workbench-2")
            .unwrap()
            .engine = Ok(router);
        let list = views.engine_list("workbench-2", catalog());
        assert!(list.unavailable_credentials.is_empty());
    }

    fn drop_windows() -> Workbenches {
        use std::sync::Arc;
        use vvorkflow_server::{Endpoint, EngineRouter, Token};

        let views = three_windows();
        let local = Arc::new(EngineRouter::new(
            Endpoint::in_folder(PathBuf::new()),
            || panic!("a drop check must not start an engine"),
        ));
        let remote = Arc::new(EngineRouter::remote(
            "127.0.0.1:1".into(),
            Token::new(&"a".repeat(32)).unwrap(),
        ));
        {
            let mut windows = views.views.lock().unwrap();
            windows.get_mut("main").unwrap().engine = Ok(local.clone());
            windows.get_mut("workbench-1").unwrap().engine = Ok(local);
            windows.get_mut("workbench-2").unwrap().engine = Ok(remote);
        }
        views
    }

    #[test]
    fn only_the_local_workbench_of_a_drop_can_inspect_and_copy_its_paths() {
        use vvorkflow_protocol::ErrorCode;

        let views = drop_windows();
        let files = ["/a/one".to_owned(), "/a/two".to_owned()];
        let first = &files[..1];
        let paths = files.each_ref().map(PathBuf::from);
        assert!(views.inspect_drop("main", first).is_err());
        assert!(views.copy_drop("main", first).is_err());
        views.receive_drop("main", &paths);
        assert!(views.inspect_drop("workbench-1", first).is_err());
        assert!(views.inspect_drop("main", &[]).is_err());
        for extra in ["/a/other", "/a/./one", "/a/one/child"] {
            let mixed = [files[0].clone(), extra.to_owned()];
            assert!(views.inspect_drop("main", &mixed).is_err());
        }
        assert!(views.copy_drop("main", first).is_err());
        views.inspect_drop("main", first).unwrap();
        assert!(views.copy_drop("workbench-1", first).is_err());
        assert!(views.copy_drop("main", &files).is_err());
        // Another drop during the question does not change its sources.
        views.receive_drop("main", &paths[1..]);
        assert!(views.copy_drop("main", first).is_ok());
        assert!(views.copy_drop("main", &files[1..]).is_err());
        views.inspect_drop("main", &files[1..]).unwrap();
        assert!(views.copy_drop("main", first).is_err());
        assert!(views.copy_drop("main", &files[1..]).is_ok());

        views.receive_drop("workbench-2", &paths);
        let denied = views.inspect_drop("workbench-2", first).err().unwrap();
        assert_eq!(denied.code, ErrorCode::PermissionDenied);
        assert!(denied.message.contains("remote engine"));
        assert!(views.copy_drop("workbench-2", first).is_err());

        // Even another local workbench at the same label starts empty.
        views.receive_drop("main", &paths);
        let next = views.views.lock().unwrap().remove("workbench-1").unwrap();
        views.replace("main", next).unwrap();
        assert!(views.inspect_drop("main", first).is_err());
        assert!(views.copy_drop("main", &files[1..]).is_err());
        views.receive_drop("main", &paths);
        views.inspect_drop("main", &files).unwrap();
        assert!(views.copy_drop("main", first).is_ok());
        views.remove("main");
        assert!(views.copy_drop("main", first).is_err());
    }

    #[test]
    fn a_drop_keeps_the_exact_drive_letter_at_inspection_and_copy() {
        let views = drop_windows();
        let original = [r"C:\a\x".to_owned()];
        let changed = [r"c:\a\x".to_owned()];
        views.receive_drop("main", &[PathBuf::from(&original[0])]);
        assert!(views.inspect_drop("main", &changed).is_err());
        views.inspect_drop("main", &original).unwrap();
        assert!(views.copy_drop("main", &changed).is_err());
        assert!(views.copy_drop("main", &original).is_ok());
    }

    #[test]
    fn only_an_open_copy_question_keeps_its_sources() {
        let views = drop_windows();
        let files = ["/a/one".to_owned()];
        let inspect = || {
            views.receive_drop("main", &files.each_ref().map(PathBuf::from));
            views.inspect_drop("main", &files).unwrap()
        };
        let copy = || views.copy_drop("main", &files);
        let reading = inspect();
        assert!(copy().is_err());
        // A drop without a copy question, or an inspection that failed.
        views.end_drop("main", reading);
        assert!(copy().is_err());
        drop(inspect());
        let copying = copy().unwrap();
        assert!(copy().is_err());
        // A failed copy releases the selection for another try.
        drop(copying);
        let retry = copy().unwrap();
        views.end_drop("main", retry);
        assert!(copy().is_err());
        // A late answer cannot clear the next drop of the same file.
        let old = inspect();
        drop(inspect());
        views.end_drop("main", old);
        let cancelled = copy().unwrap();
        views.end_drop("main", cancelled);
        assert!(copy().is_err());
    }

    fn claim(views: &Workbenches, label: &str, key: &str, continues: &[&str]) -> Claim {
        let continues = continues.iter().map(|key| key.to_string()).collect();
        views.claim(label, Some(key.into()), continues).unwrap()
    }

    fn owned(keys: &[&str]) -> Claim {
        Claim::Owned(keys.iter().map(|key| key.to_string()).collect())
    }

    #[test]
    fn only_one_window_can_write_a_workspace_on_each_engine() {
        let views = three_windows();
        assert_eq!(claim(&views, "main", "work", &[]), owned(&[]));
        assert_eq!(
            claim(&views, "workbench-1", "work", &[]),
            Claim::Taken("main".into())
        );
        assert_eq!(claim(&views, "workbench-2", "work", &[]), owned(&[]));
        views.remove("main");
        assert_eq!(claim(&views, "workbench-1", "work", &[]), owned(&[]));
        assert!(
            views
                .claim("main", Some("work".into()), Vec::new())
                .is_err()
        );
        assert!(views.router("browser-main").is_err());
    }

    /// The list of the workspaces asks each engine that a window uses once,
    /// the local engine first, and names the owner of a workspace on its
    /// own engine only.
    #[test]
    fn each_engine_of_a_window_has_one_section_and_its_own_owners() {
        let views = three_windows();
        let engines: Vec<_> = views.engines().into_iter().map(|(id, _)| id).collect();
        assert_eq!(engines, [None, Some("peer".to_owned())]);
        claim(&views, "workbench-1", "work", &["older"]);
        claim(&views, "workbench-2", "work", &[]);
        assert_eq!(views.owner(None, "work").as_deref(), Some("workbench-1"));
        assert_eq!(views.owner(None, "older").as_deref(), Some("workbench-1"));
        let owners = views.owners(None);
        assert!(owners["work"].shows);
        assert!(!owners["older"].shows);
        assert_eq!(
            views.owner(Some("peer"), "work").as_deref(),
            Some("workbench-2")
        );
        assert_eq!(views.owner(Some("other"), "work"), None);
    }

    #[test]
    fn a_window_keeps_the_workspace_that_it_continues() {
        let views = three_windows();
        assert_eq!(claim(&views, "main", "project", &[]), owned(&[]));
        // Add project saves a workspace file, which continues the project.
        assert_eq!(
            claim(&views, "main", "file", &["project"]),
            owned(&["project"])
        );
        assert_eq!(
            claim(&views, "workbench-1", "project", &[]),
            Claim::Taken("main".into())
        );
        // A workspace that another window owns stays with that window.
        assert_eq!(claim(&views, "workbench-1", "other", &[]), owned(&[]));
        assert_eq!(
            claim(&views, "main", "file", &["project", "other", "file"]),
            owned(&["project"])
        );
        // A window that shows no workspace owns none.
        views.claim("main", None, Vec::new()).unwrap();
        assert_eq!(claim(&views, "workbench-1", "project", &[]), owned(&[]));
    }

    #[test]
    fn a_handed_folder_goes_to_the_window_that_owns_its_workspace() {
        let views = three_windows();
        let root = tempfile::tempdir().unwrap();
        for folder in ["app", "other"] {
            std::fs::create_dir(root.path().join(folder)).unwrap();
        }
        let path = |relative: &str| root.path().join(relative).to_str().unwrap().to_owned();
        let key = root.path().join("app").canonicalize().unwrap();
        let key = key.to_str().unwrap();
        let handed = [path("other/../app")];
        assert_eq!(views.owner_of_folder(&handed), None);
        // A window of a remote engine shows another computer.
        claim(&views, "workbench-2", key, &[]);
        assert_eq!(views.owner_of_folder(&handed), None);
        claim(&views, "workbench-1", key, &[]);
        assert_eq!(views.owner_of_folder(&handed), Some("workbench-1".into()));
        assert_eq!(views.owner_of_folder(&[path("other")]), None);
        assert_eq!(views.owner_of_folder(&[path("missing")]), None);
        assert_eq!(views.owner_of_folder(&["app".into()]), None);
        assert_eq!(views.owner_of_folder(&[]), None);
    }

    #[tokio::test]
    async fn a_save_dialog_or_late_draft_cannot_overwrite_another_windows_workspace() {
        use vvorkflow_protocol::{SaveWorkspaceState, WriteWorkspace};
        let views = three_windows();
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("active.vvorkflow-workspace");
        std::fs::write(&file, "{}").unwrap();
        std::fs::create_dir(root.path().join("folder")).unwrap();
        let key = file.canonicalize().unwrap().to_str().unwrap().to_owned();
        views.claim("main", Some(key.clone()), Vec::new()).unwrap();
        let save = Request::WriteWorkspace(WriteWorkspace {
            expected_version: None,
            path: root
                .path()
                .join("folder/../active.vvorkflow-workspace")
                .to_str()
                .unwrap()
                .to_owned(),
            projects: Vec::new(),
            settings: Default::default(),
        });
        let draft = Request::SaveWorkspaceState(SaveWorkspaceState {
            key,
            state: serde_json::json!({}),
            drafts: None,
        });
        for request in [save, draft] {
            assert!(
                views
                    .check_workspace_write("workbench-1", None, &request)
                    .await
                    .is_err()
            );
            views
                .check_workspace_write("main", None, &request)
                .await
                .unwrap();
            views
                .check_workspace_write("workbench-2", Some("peer"), &request)
                .await
                .unwrap();
        }
    }
}
