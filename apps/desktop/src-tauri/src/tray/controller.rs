//! The tray of the local engines (`docs/architecture/workbench.md`, "Tray").
//! It reads the locks and the status files of the engines in the runtime
//! folder of the user, with no connection, so it never keeps an engine from
//! its idle stop and never starts one. It shows while an engine runs, and
//! keeps the app with no window for it.

use std::sync::Mutex;
use std::time::Duration;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconEvent};
use tauri::{AppHandle, Manager, Window};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use vvorkflow_protocol::EngineError;
use vvorkflow_server::{Endpoint, LocalEngine, local_engines};

use super::{model, platform};
use crate::desktop::workbenches;

const ID: &str = "engines";
const OPEN: &str = "tray-open";
const STOP: &str = "tray-stop";
const QUIT: &str = "tray-quit";
/// The time between two reads of the engines.
const POLL: Duration = Duration::from_secs(2);

/// The tray, which the app manages.
pub struct Tray {
    /// The endpoint of the engine of the user, whose folder has the engines
    /// of all versions, or none when the system gives no folder.
    endpoint: Option<Endpoint>,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    /// What the tray shows, or none while it hides.
    shown: Option<model::Menu>,
    /// Discard a poll that began before a newer read or a last close.
    revision: u64,
    lifecycle: model::Lifecycle,
    /// The window that had the focus last.
    last_window: Option<String>,
    /// Whether a stop of the engines runs.
    stopping: bool,
}

impl Tray {
    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// The engines that run now: none when the folder does not exist, or
    /// when its check refuses it.
    fn running(&self) -> Vec<LocalEngine> {
        self.endpoint
            .as_ref()
            .and_then(|endpoint| local_engines(endpoint).ok())
            .unwrap_or_default()
    }
}

/// Manages the tray, and reads the engines now and after each poll time,
/// on a system that has the tray.
pub fn start(app: &AppHandle) {
    app.manage(Tray {
        endpoint: Endpoint::of_user().ok(),
        state: Mutex::default(),
    });
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            refresh(&app).await;
            tokio::time::sleep(POLL).await;
        }
    });
}

/// The engines that run now, off the async threads.
async fn running(app: &AppHandle) -> Vec<LocalEngine> {
    let app = app.clone();
    crate::blocking::run(move || app.state::<Tray>().running())
        .await
        .unwrap_or_default()
}

/// Whether the engine of `endpoint` runs: its lock is a file, which it
/// reads off the async threads.
async fn runs(endpoint: &Endpoint) -> bool {
    let endpoint = endpoint.clone();
    crate::blocking::run(move || endpoint.is_running().unwrap_or(false))
        .await
        .unwrap_or(false)
}

fn view(engine: &LocalEngine) -> model::Engine {
    model::Engine {
        version: engine.version(),
        primary: engine.status.as_ref().map(|status| status.primary),
        sessions: engine.status.as_ref().map(|status| status.sessions),
    }
}

/// A host can appear and disappear while the app runs. Check it off the UI
/// thread on each poll. Keep the file read independent of the engine IPC.
fn engines(tray: &Tray, host_available: fn() -> bool) -> Vec<model::Engine> {
    let running = tray.running();
    if running.is_empty() || !host_available() {
        return Vec::new();
    }
    running.iter().map(view).collect()
}

fn next_read(app: &AppHandle) -> u64 {
    let tray = app.state::<Tray>();
    let mut state = tray.state();
    state.revision = state.revision.wrapping_add(1);
    state.revision
}

async fn refresh(app: &AppHandle) {
    let revision = next_read(app);
    let reader = app.clone();
    let Ok(running) =
        crate::blocking::run(move || engines(&reader.state::<Tray>(), platform::poll)).await
    else {
        return;
    };
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let tray = handle.state::<Tray>();
        if tray.state().revision != revision {
            return;
        }
        let windows = handle.windows().len();
        let visible = present(&handle, &running, windows);
        if tray.state().lifecycle.ends(visible, windows) {
            handle.exit(0);
        }
    });
}

/// Main thread only, from a refresh or ExitRequested. A menu counts as
/// shown only after the native tray accepted it. Never hold the state lock
/// across a system call.
fn present(app: &AppHandle, engines: &[model::Engine], windows: usize) -> bool {
    let tray = app.state::<Tray>();
    let menu = model::menu(&app.package_info().name, engines, windows);
    if tray.state().shown == menu {
        return menu.is_some();
    }
    let visible = match show(app, menu.as_ref()) {
        Ok(visible) => visible,
        Err(error) => {
            eprintln!("The tray of the engines fails: {error}");
            false
        }
    };
    tray.state().shown = if visible { menu } else { None };
    visible
}

fn show(app: &AppHandle, menu: Option<&model::Menu>) -> tauri::Result<bool> {
    let Some(menu) = menu else {
        if let Some(icon) = app.tray_by_id(ID) {
            icon.set_visible(false)?;
        }
        return Ok(false);
    };
    let items = rows(app, menu)?;
    match app.tray_by_id(ID) {
        Some(icon) => {
            icon.set_menu(Some(items))?;
            icon.set_tooltip(Some(&menu.tooltip))?;
            icon.set_visible(true)?;
        }
        None => {
            let Some(builder) = platform::builder(app, ID) else {
                return Ok(false);
            };
            builder
                .menu(&items)
                .tooltip(&menu.tooltip)
                .on_tray_icon_event(on_icon)
                .build(app)?;
        }
    }
    Ok(true)
}

fn rows(app: &AppHandle, menu: &model::Menu) -> tauri::Result<Menu<tauri::Wry>> {
    let items = Menu::new(app)?;
    items.append(&MenuItem::with_id(
        app,
        OPEN,
        menu.open,
        true,
        None::<&str>,
    )?)?;
    items.append(&PredefinedMenuItem::separator(app)?)?;
    for engine in &menu.engines {
        items.append(&MenuItem::new(app, engine, false, None::<&str>)?)?;
    }
    items.append(&MenuItem::with_id(
        app,
        STOP,
        menu.stop,
        true,
        None::<&str>,
    )?)?;
    items.append(&PredefinedMenuItem::separator(app)?)?;
    items.append(&MenuItem::with_id(app, QUIT, "Quit", true, None::<&str>)?)?;
    Ok(items)
}

fn on_icon(icon: &TrayIcon, event: TrayIconEvent) {
    if platform::LEFT_OPENS_WINDOW
        && let TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
        } = event
    {
        show_window(icon.app_handle());
    }
}

/// Does the action of a row of the tray menu. Returns false for each other
/// menu event.
pub fn on_menu(app: &AppHandle, id: &str) -> bool {
    match id {
        OPEN => open_window(app),
        STOP => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move { stop(&app).await });
        }
        QUIT => quit(app),
        _ => return false,
    }
    true
}

/// Notes the window that has the focus, which a left click on the tray
/// shows again.
pub fn focused(window: &Window) {
    window.state::<Tray>().state().last_window = Some(window.label().to_owned());
}

/// A Dock reopen with no visible window also restores a minimized window.
#[cfg(target_os = "macos")]
pub fn reopen(app: &AppHandle) {
    show_window(app);
}

/// The window that had the focus last, or a new one when none is open.
fn show_window(app: &AppHandle) {
    let last = app.state::<Tray>().state().last_window.clone();
    let windows = app.windows();
    match last
        .filter(|label| windows.contains_key(label))
        .or_else(|| windows.into_keys().next())
    {
        Some(label) => {
            let _ = workbenches::focus(app, &label);
        }
        None => open_first(app),
    }
}

/// The first row of the menu: a new window when one is open, else the
/// window of a start of the app.
fn open_window(app: &AppHandle) {
    if app.windows().is_empty() {
        open_first(app);
    } else if let Err(error) = workbenches::open(app, None) {
        eprintln!("The app cannot open a window: {}", error.message);
    }
}

fn open_first(app: &AppHandle) {
    let opened = workbenches::open_picked(app, |_, error| {
        eprintln!("The app cannot open its window: {}", error.message);
    });
    if let Err(error) = opened {
        eprintln!("The app cannot open its window: {error}");
    }
}

/// Quit, and File > Exit: each window asks about its unsaved edits as it
/// closes, and the app ends after the last one. The engines and their
/// sessions keep running.
pub fn quit(app: &AppHandle) {
    let windows = app.windows();
    if windows.is_empty() {
        app.exit(0);
        return;
    }
    ending(app);
    for window in windows.values() {
        let _ = window.close();
    }
}

/// The app ends on purpose, such as for the restart of an update: the close
/// of its last window does not keep it for the tray.
pub fn ending(app: &AppHandle) {
    app.state::<Tray>().state().lifecycle.quit();
}

/// A window stays after its question about unsaved edits, or an update
/// fails: the quit stops there, and a later close of the last window keeps
/// the app for its tray again.
pub fn quit_canceled(app: &AppHandle) {
    app.state::<Tray>().state().lifecycle.quit_canceled();
}

/// A window of the app opened, by any path: at start, from the tray, or for
/// a later start of the app. The app no longer stays for its tray, whose
/// first row becomes New window.
pub fn window_opened(app: &AppHandle) {
    let Some(tray) = app.try_state::<Tray>() else {
        return;
    };
    if tray.state().lifecycle.window_opened() {
        platform::stayed(app, false);
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move { refresh(&app).await });
}

/// Whether the app stays when the system asks it to exit
/// (`RunEvent::ExitRequested` with `code`): see
/// [`model::Lifecycle::exit_requested`].
pub fn stays(app: &AppHandle, code: Option<i32>) -> bool {
    let tray = app.state::<Tray>();
    if !tray.state().lifecycle.may_stay(code) {
        return false;
    }
    // This event runs on the main thread. The engine or the desktop host
    // may have changed since the poll, or the first poll may still be due.
    next_read(app);
    let visible = present(app, &engines(&tray, platform::available), 0);
    let stays = tray.state().lifecycle.exit_requested(code, visible);
    if stays {
        platform::stayed(app, true);
    }
    stays
}

/// Stop engine… and Stop all engines…: stops the engines that run now,
/// after a question when they have sessions.
async fn stop(app: &AppHandle) {
    {
        let tray = app.state::<Tray>();
        let mut state = tray.state();
        if state.stopping {
            return;
        }
        state.stopping = true;
    }
    let engines = running(app).await;
    if let Err(error) = stop_engines(app, &engines).await {
        app.dialog()
            .message(error.message)
            .title("Stop engine")
            .kind(MessageDialogKind::Error)
            .show(|_| ());
    }
    app.state::<Tray>().state().stopping = false;
    refresh(app).await;
}

/// A stop with no session asks nothing and ends nothing: an engine where a
/// session starts in the meantime refuses, and tells why.
async fn stop_engines(app: &AppHandle, engines: &[LocalEngine]) -> Result<(), EngineError> {
    let mut live = Vec::with_capacity(engines.len());
    let mut sessions = Vec::with_capacity(engines.len());
    for engine in engines {
        match engine.sessions().await {
            Ok(count) => {
                live.push(engine);
                sessions.push(count);
            }
            // An engine that stopped by itself in the meantime is no error.
            Err(_) if !runs(&engine.endpoint).await => {}
            Err(error) => return Err(error),
        }
    }
    let engines = live;
    let force = match model::question(&sessions) {
        None => false,
        Some(question) => {
            if !confirm(app, question).await {
                return Ok(());
            }
            true
        }
    };
    let views = app.state::<workbenches::Workbenches>();
    let local = Endpoint::of_user().ok();
    for engine in engines {
        let base = local
            .as_ref()
            .is_some_and(|ep| ep.name() == engine.endpoint.name());
        if base {
            views.base.pause(true);
        }
        if let Err(error) = engine.stop(force).await
            && runs(&engine.endpoint).await
        {
            if base {
                views.base.pause(false);
            }
            return Err(error);
        }
    }
    Ok(())
}

async fn confirm(app: &AppHandle, question: model::Question) -> bool {
    let (answer, answered) = tokio::sync::oneshot::channel();
    app.dialog()
        .message(question.message)
        .title(question.title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            question.confirm.into(),
            "Cancel".into(),
        ))
        .show(move |ok| {
            let _ = answer.send(ok);
        });
    answered.await.unwrap_or(false)
}
