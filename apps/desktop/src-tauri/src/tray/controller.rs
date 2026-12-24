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
    if !platform::AVAILABLE {
        return;
    }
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
    tauri::async_runtime::spawn_blocking(move || app.state::<Tray>().running())
        .await
        .unwrap_or_default()
}

fn view(engine: &LocalEngine) -> model::Engine {
    model::Engine {
        version: engine.version(),
        primary: engine.status.as_ref().map(|status| status.primary),
        sessions: engine.status.as_ref().map(|status| status.sessions),
    }
}

/// Reads the engines, shows the tray that they need, and ends the app that
/// stayed for its tray when no engine runs and no window is open.
async fn refresh(app: &AppHandle) {
    let engines: Vec<_> = running(app).await.iter().map(view).collect();
    let windows = app.windows().len();
    let menu = model::menu(&app.package_info().name, &engines, windows);
    let tray = app.state::<Tray>();
    let (changed, ends) = {
        let mut state = tray.state();
        let changed = state.shown != menu;
        state.shown.clone_from(&menu);
        (changed, state.lifecycle.ends(menu.is_some(), windows))
    };
    if ends {
        app.exit(0);
    } else if changed {
        // No lock while Tauri waits for the main thread, which can wait for
        // the lock in a menu event.
        if let Err(error) = show(app, menu.as_ref()) {
            eprintln!("The tray of the engines fails: {error}");
        }
    }
}

fn show(app: &AppHandle, menu: Option<&model::Menu>) -> tauri::Result<()> {
    let Some(menu) = menu else {
        return app
            .tray_by_id(ID)
            .map_or(Ok(()), |icon| icon.set_visible(false));
    };
    let items = rows(app, menu)?;
    match app.tray_by_id(ID) {
        Some(icon) => {
            icon.set_menu(Some(items))?;
            icon.set_tooltip(Some(&menu.tooltip))?;
            icon.set_visible(true)
        }
        None => platform::builder(app, ID)
            .menu(&items)
            .tooltip(&menu.tooltip)
            .on_tray_icon_event(on_icon)
            .build(app)
            .map(drop),
    }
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
    if let TrayIconEvent::Click {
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

/// A left click on the tray: the window that had the focus last, or a new
/// one when none is open.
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
    let Some(tray) = app.try_state::<Tray>().filter(|_| platform::AVAILABLE) else {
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
    if !platform::AVAILABLE {
        return false;
    }
    let tray = app.state::<Tray>();
    // A read now: an engine can start or stop after the last poll.
    let stays = tray
        .state()
        .lifecycle
        .exit_requested(code, || !tray.running().is_empty());
    if stays {
        platform::stayed(app, true);
        let app = app.clone();
        tauri::async_runtime::spawn(async move { refresh(&app).await });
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
            Err(_) if !engine.endpoint.is_running().unwrap_or(false) => {}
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
    for engine in engines {
        if let Err(error) = engine.stop(force).await
            && engine.endpoint.is_running().unwrap_or(false)
        {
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
