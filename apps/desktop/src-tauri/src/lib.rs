mod access;
mod agent_home;
mod browser;
mod document;
mod engine_file;
mod engines;
mod external_entry;
mod external_terminal;
mod links;
mod media;
mod media_listener;
mod menu;
mod settings;

use std::path::{Path, PathBuf};
use std::process::Command;

use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, State};
use vvorkflow_protocol::{EngineError, ErrorCode, FileRange, ReadRange, Request};
use vvorkflow_server::{Endpoint, EngineRouter};

use crate::engines::{EngineList, Engines, RemoteEngine, SystemSecrets};
use crate::settings::{Settings, SettingsFile};

/// The label of the webview of the web UI, the only one with permissions.
pub(crate) const MAIN_WEBVIEW: &str = "main";

/// The folders of the command line, which the app opens at start.
struct StartupFolders(Vec<String>);

/// The base of the URLs of the media for the web UI: the listener on
/// `127.0.0.1` on a webview that plays no video from the scheme `vvfile`, or
/// none for the scheme.
struct MediaBase(Option<String>);

/// Reads a part of a file of a worktree through the engine of the app, for
/// the scheme `vvfile` and its listener.
async fn read_range(app: &AppHandle, read: ReadRange) -> Result<FileRange, EngineError> {
    let engine = app.state::<EngineState>();
    let client = engine.inner().as_ref().map_err(Clone::clone)?;
    let value = client.request(Request::ReadRange(read)).await?;
    serde_json::from_value::<FileRange>(value).map_err(|error| EngineError {
        code: ErrorCode::FailedPrecondition,
        message: format!("The engine answered no part of a file: {error}."),
    })
}

/// The base of the URLs of the images, the videos, and the sounds of the
/// worktrees: `http://127.0.0.1:<port>/<secret>` on WebKitGTK, which plays
/// no video from a custom scheme (`docs/architecture.md`, "Files",
/// "Ranges", rule 7), or none for the scheme `vvfile`.
#[tauri::command]
fn media_base(base: State<'_, MediaBase>) -> Option<String> {
    base.0.clone()
}

/// The engines of the app, or the reason why the app has none. Each request
/// then answers that reason.
type EngineState = Result<EngineRouter, EngineError>;

/// The engines that the connection manager picked: a remote engine, or the
/// engine process of this user with the engines of its other versions
/// (`docs/architecture.md`, "Engine versions"). For the local engine, the app
/// starts `vvorkflow-server` from the folder of its own executable when no
/// engine of its version listens; the process gets the environment of the
/// app, such as `VVORKFLOW_ROOT`.
fn engine_client(engines: &Engines, settings: PathBuf) -> EngineState {
    let refused = |message: String| EngineError {
        code: ErrorCode::FailedPrecondition,
        message,
    };
    if let Some((address, credential)) = engines.current()? {
        use vvorkflow_server::{Credential, Device, DirectClient, direct_address};
        return match credential {
            Credential::Loopback(token) => Ok(EngineRouter::remote(address, token)),
            Credential::Direct(cert) => {
                let socket =
                    direct_address(address.trim_start_matches("wss://")).map_err(refused)?;
                let peer = DirectClient::new(&Device::load().map_err(refused)?, socket, &cert)
                    .map_err(refused)?;
                Ok(EngineRouter::direct(peer))
            }
        };
    }
    let endpoint = Endpoint::of_user().map_err(refused)?;
    let program = engine_file::program()
        .map_err(|error| refused(format!("The app cannot find its own folder: {error}.")))?;
    Ok(EngineRouter::new(endpoint, move || {
        let mut command = Command::new(&program);
        command.arg("--app-settings").arg(&settings);
        command
    }))
}

/// Sends one request of the web UI to its engine, with an id: a request for a
/// session of an engine of another version to that engine, and each other
/// request to the engine of this version.
///
/// Returns the value of the request, or its error. When no engine can start,
/// returns why, for example the message of a projects root that is not
/// correct.
#[tauri::command]
async fn request(
    app: AppHandle,
    engine: State<'_, EngineState>,
    engines: State<'_, Engines>,
    settings: State<'_, SettingsFile>,
    mut request: Request,
) -> Result<serde_json::Value, EngineError> {
    if let Request::OpenFolder(open) = &mut request {
        settings
            .read()
            .scope_folder(open, engines.list().current.as_deref());
    }
    let refresh = matches!(request, Request::Hello(_) | Request::CreateSession(_));
    let result = engine
        .inner()
        .as_ref()
        .map_err(Clone::clone)?
        .request(request)
        .await?;
    if refresh {
        tauri::async_runtime::spawn(sync_mail(app));
    }
    Ok(result)
}

/// Takes the channel of the web UI: on it, the app core sends each event of
/// the engines as JSON, and each binary frame as its bytes, each in the order
/// of its connection (`docs/architecture.md`, "Protocol", rules 11 to 13). A
/// new channel replaces the last one.
#[tauri::command]
fn stream(
    engine: State<'_, EngineState>,
    channel: Channel<InvokeResponseBody>,
) -> Result<(), EngineError> {
    let client = engine.inner().as_ref().map_err(Clone::clone)?;
    client.stream(move |bytes| {
        let _ = channel.send(InvokeResponseBody::Raw(bytes));
    });
    Ok(())
}

/// Tells the app core the bytes of the channel that the web UI took: of the
/// frames that its terminals wrote, and of the events that it noted.
#[tauri::command]
fn ack(engine: State<'_, EngineState>, bytes: u64) {
    if let Ok(client) = engine.inner() {
        client.ack(usize::try_from(bytes).unwrap_or(usize::MAX));
    }
}

/// The folders to open at start: each argument of the command line, as an
/// absolute path, for example `vvorkflow-desktop ~/workspaces/app`.
#[tauri::command]
fn startup_folders(folders: State<'_, StartupFolders>) -> Vec<String> {
    folders.0.clone()
}

/// Builds the menu bar of macOS from the menus of the web UI
/// (`docs/architecture.md`, "Menus"). Does nothing on Windows and Linux,
/// whose title bar holds the menus.
#[tauri::command]
fn set_menus(app: AppHandle, menus: Vec<menu::MenuSpec>) -> Result<(), EngineError> {
    if cfg!(target_os = "macos") {
        let bar =
            menu::from_specs(&app, &menus).map_err(|error| browser_error(error.to_string()))?;
        app.set_menu(bar)
            .map_err(|error| browser_error(error.to_string()))?;
    }
    Ok(())
}

/// The remote engines of the connection manager, and the one that the app
/// uses. The list has no token.
#[tauri::command]
fn list_engines(engines: State<'_, Engines>) -> EngineList {
    engines.list()
}

// Keep terminal mail on the local daemon when the window changes engines.
// Serialize updates so an earlier keychain read cannot undo a removal.
async fn sync_mail(app: AppHandle) {
    let engines = app.state::<Engines>();
    let _guard = engines.mail_sync.lock().await;
    let Ok(endpoint) = Endpoint::of_user() else {
        return;
    };
    let handle = app.clone();
    if let Ok(targets) =
        tauri::async_runtime::spawn_blocking(move || handle.state::<Engines>().mail_targets()).await
    {
        // The local daemon need not be running when the window is remote.
        let _ = vvorkflow_server::configure_connections(&endpoint, targets).await;
    }
}

/// Only the public certificate is available to the workbench.
#[tauri::command]
fn device_certificate() -> Result<String, EngineError> {
    vvorkflow_server::Device::load()
        .map(|device| device.certificate().to_owned())
        .map_err(|message| EngineError {
            code: ErrorCode::FailedPrecondition,
            message,
        })
}

/// Adds a remote engine, with its credential in the credential store of the
/// system. See [`Engines::add`].
#[tauri::command]
async fn add_engine(
    app: AppHandle,
    engines: State<'_, Engines>,
    name: String,
    address: String,
    token: String,
) -> Result<RemoteEngine, EngineError> {
    let added = engines.add(&name, &address, &token)?;
    sync_mail(app).await;
    Ok(added)
}

/// Removes a remote engine that the app does not use. See
/// [`Engines::remove`].
#[tauri::command]
async fn remove_engine(
    app: AppHandle,
    engines: State<'_, Engines>,
    id: String,
) -> Result<(), EngineError> {
    engines.remove(&id)?;
    sync_mail(app).await;
    Ok(())
}

/// Picks the engine of the app, a remote engine or none for the local
/// engine, and starts the app again on it, so that no state of the last
/// engine stays. Refuses an unknown engine (`notFound`).
#[tauri::command]
async fn use_engine(
    app: AppHandle,
    engines: State<'_, Engines>,
    id: Option<String>,
) -> Result<(), EngineError> {
    // A mail-only device is useful without switching the workbench.
    // Refuse an unavailable or unauthorized direct target before restart.
    if let Some(selected) = &id
        && let Some(target) = engines
            .list()
            .engines
            .into_iter()
            .find(|item| &item.id == selected)
        && target.address.starts_with("wss://")
        && let (address, vvorkflow_server::Credential::Direct(cert)) = engines.target(&target)?
    {
        use vvorkflow_protocol::{Hello, PROTOCOL_VERSION};
        use vvorkflow_server::{Device, DirectClient, EngineClient, direct_address};
        let refused = |message| EngineError {
            code: ErrorCode::FailedPrecondition,
            message,
        };
        let peer = DirectClient::new(
            &Device::load().map_err(refused)?,
            direct_address(address.trim_start_matches("wss://")).map_err(refused)?,
            &cert,
        )
        .map_err(refused)?;
        tokio::time::timeout(
            std::time::Duration::from_secs(10),
            EngineClient::direct(peer).request(Request::Hello(Hello {
                protocol: PROTOCOL_VERSION,
            })),
        )
        .await
        .map_err(|_| refused("The remote engine did not respond.".into()))??;
    }
    engines.select(id.as_deref())?;
    app.restart()
}

fn browser_error(message: String) -> EngineError {
    EngineError {
        code: ErrorCode::FailedPrecondition,
        message,
    }
}

fn address_error(message: String) -> EngineError {
    EngineError {
        code: ErrorCode::InvalidArgument,
        message,
    }
}

/// Opens the page of a browser tab at an address, over its area. Refuses an
/// address that is not `http` or `https` (`invalidArgument`). An async
/// command runs off the main thread, which builds the webview.
#[tauri::command]
async fn browser_open(
    app: AppHandle,
    id: String,
    address: String,
    bounds: browser::Bounds,
) -> Result<(), EngineError> {
    browser::page_url(&address).map_err(address_error)?;
    browser::open(&app, &id, &address, bounds).map_err(browser_error)
}

/// Places the page of a browser tab over its area, and shows or hides it.
#[tauri::command]
async fn browser_place(
    app: AppHandle,
    id: String,
    bounds: browser::Bounds,
    visible: bool,
) -> Result<(), EngineError> {
    browser::place(&app, &id, bounds, visible).map_err(browser_error)
}

/// Opens an address in the page of a browser tab. Returns the URL that
/// opens. Refuses an address that is not `http` or `https`
/// (`invalidArgument`).
#[tauri::command]
async fn browser_navigate(
    app: AppHandle,
    id: String,
    address: String,
) -> Result<String, EngineError> {
    let url = browser::page_url(&address).map_err(address_error)?;
    let page = browser::page(&app, &id).map_err(browser_error)?;
    page.navigate(url.clone())
        .map_err(|error| browser_error(error.to_string()))?;
    Ok(url.to_string())
}

/// Goes back, forward, or loads the page of a browser tab again.
#[tauri::command]
async fn browser_history(app: AppHandle, id: String, step: String) -> Result<(), EngineError> {
    let page = browser::page(&app, &id).map_err(browser_error)?;
    match step.as_str() {
        "back" => page.eval("history.back()"),
        "forward" => page.eval("history.forward()"),
        "reload" => page.reload(),
        _ => {
            return Err(address_error(format!(
                "{step} is not a step of the history."
            )));
        }
    }
    .map_err(|error| browser_error(error.to_string()))
}

/// Closes the page of a browser tab. Does nothing for a tab with no page.
#[tauri::command]
async fn browser_close(app: AppHandle, id: String) -> Result<(), EngineError> {
    match browser::page(&app, &id) {
        Ok(page) => page
            .close()
            .map_err(|error| browser_error(error.to_string())),
        Err(_) => Ok(()),
    }
}

/// Whether the app has the public key of its updates, and so the updater
/// (`docs/conventions/release.md`).
struct Updates(bool);

/// Whether the configuration has a public key of the updates.
fn has_update_key(config: &tauri::Config) -> bool {
    config
        .plugins
        .0
        .get("updater")
        .and_then(|updater| updater.get("pubkey"))
        .and_then(|key| key.as_str())
        .is_some_and(|key| !key.trim().is_empty())
}

fn update_error(message: String) -> EngineError {
    EngineError {
        code: ErrorCode::FailedPrecondition,
        message,
    }
}

/// The version of an update of the app on GitHub Releases, or none: also
/// for an app with no public key of its updates. Fails when the check fails.
#[tauri::command]
async fn check_update(
    app: AppHandle,
    updates: State<'_, Updates>,
) -> Result<Option<String>, EngineError> {
    use tauri_plugin_updater::UpdaterExt;
    if !updates.0 {
        return Ok(None);
    }
    let updater = app
        .updater()
        .map_err(|error| update_error(error.to_string()))?;
    let update = updater
        .check()
        .await
        .map_err(|error| update_error(format!("The app cannot check for updates: {error}.")))?;
    Ok(update.map(|update| update.version))
}

/// Downloads the update of the app, verifies its signature, installs it, and
/// starts the app again. Fails when no update is there, or when a step
/// fails; the app then stays as it is.
#[tauri::command]
async fn install_update(app: AppHandle, updates: State<'_, Updates>) -> Result<(), EngineError> {
    use tauri_plugin_updater::UpdaterExt;
    if !updates.0 {
        return Err(update_error(
            "The app has no key of its updates.".to_owned(),
        ));
    }
    let updater = app
        .updater()
        .map_err(|error| update_error(error.to_string()))?;
    let update = updater
        .check()
        .await
        .map_err(|error| update_error(format!("The app cannot check for updates: {error}.")))?
        .ok_or_else(|| update_error("No update is there.".to_owned()))?;
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|error| update_error(format!("The app cannot install the update: {error}.")))?;
    app.restart()
}

/// The settings of the app, or their defaults.
#[tauri::command]
fn read_settings(settings: State<'_, SettingsFile>) -> Settings {
    settings.read()
}

/// Keeps new settings of the app. See [`SettingsFile::write`].
#[tauri::command]
fn write_settings(
    settings: State<'_, SettingsFile>,
    next: Settings,
) -> Result<Settings, EngineError> {
    settings.write(next)
}

/// The terminal apps of this computer, for the setting of the external
/// terminal.
#[tauri::command]
fn external_terminals() -> Vec<external_terminal::ExternalTerminal> {
    external_terminal::installed()
}

/// Opens a folder of the local engine in the terminal app of the settings.
/// See [`external_terminal::open`].
#[tauri::command]
fn open_external_terminal(
    settings: State<'_, SettingsFile>,
    folder: String,
) -> Result<(), EngineError> {
    let wanted = settings.read().external_terminal;
    external_terminal::open(wanted.as_deref(), &PathBuf::from(folder))
}

/// Opens a link of the Markdown preview outside the app: a web link in the
/// browser, and a mail link in the mail app of the system.
///
/// Refuses each other link (`invalidArgument`); fails when the system opens
/// nothing (`failedPrecondition`).
#[tauri::command]
fn open_link(url: String) -> Result<(), EngineError> {
    let url = links::checked(&url).map_err(|message| EngineError {
        code: ErrorCode::InvalidArgument,
        message,
    })?;
    tauri_plugin_opener::open_url(url.as_str(), None::<&str>).map_err(|error| EngineError {
        code: ErrorCode::FailedPrecondition,
        message: format!("The system does not open the link: {error}."),
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let folders = std::env::args()
        .skip(1)
        .filter(|argument| !argument.starts_with('-'))
        .map(|argument| {
            std::path::absolute(PathBuf::from(&argument))
                .map_or(argument, |path| path.to_string_lossy().into_owned())
        })
        .collect();
    let builder = tauri::Builder::default().on_menu_event(menu::on_event);
    #[cfg(target_os = "macos")]
    let builder = builder.menu(menu::build);
    builder
        .plugin(tauri_plugin_dialog::init())
        .manage(StartupFolders(folders))
        .manage(access::Pairing::default())
        .invoke_handler(tauri::generate_handler![
            request,
            stream,
            ack,
            startup_folders,
            media_base,
            document::read_document,
            set_menus,
            open_link,
            external_entry::open_external_entry,
            external_terminals,
            open_external_terminal,
            list_engines,
            device_certificate,
            agent_home::agent_home,
            agent_home::read_agent_instruction,
            access::local_access,
            access::pair_device,
            access::pairing_decision,
            add_engine,
            remove_engine,
            use_engine,
            read_settings,
            write_settings,
            browser_open,
            browser_place,
            browser_navigate,
            browser_history,
            browser_close,
            check_update,
            install_update
        ])
        // The images, videos, and sounds of the worktrees, off the thread of
        // the web UI (`docs/architecture.md`, "Files", "Ranges").
        .register_asynchronous_uri_scheme_protocol("vvfile", |context, request, responder| {
            // Only the web UI reads the files of the worktrees; a page of the
            // browser panel is another webview of the same app.
            if context.webview_label() != MAIN_WEBVIEW {
                responder.respond(media::refused());
                return;
            }
            let app = context.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                let answer = media::answer(&request, |read| read_range(&app, read)).await;
                responder.respond(answer);
            });
        })
        .setup(|app| {
            // The engines of the connection manager, in the config folder of
            // the app, pick the engine before the first request.
            // The updater needs the public key of the updates, which only
            // the configuration of a bundle has.
            let updates = has_update_key(app.config());
            if updates {
                app.handle()
                    .plugin(tauri_plugin_updater::Builder::new().build())?;
            }
            app.manage(Updates(updates));
            if cfg!(windows)
                && let Some(folder) = engine_file::program()
                    .ok()
                    .and_then(|program| program.parent().map(Path::to_path_buf))
            {
                engine_file::clean(&folder);
            }
            // The media player of WebKitGTK reads no custom scheme.
            let base = if cfg!(target_os = "linux") {
                let handle = app.handle().clone();
                let listener = media_listener::start(move |read| {
                    let handle = handle.clone();
                    async move { read_range(&handle, read).await }
                })?;
                Some(listener.base)
            } else {
                None
            };
            app.manage(MediaBase(base));
            let config = app.path().app_config_dir()?;
            app.manage(SettingsFile::load(config.join("settings.json")));
            let engines = Engines::load(config.join("engines.json"), Box::new(SystemSecrets));
            app.manage(engine_client(&engines, config.join("settings.json")));
            app.manage(engines);
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            // Paste of the Edit menu of Windows and Linux reads the clipboard,
            // which only a webview built with the access can do.
            if let Some(window) = app
                .config()
                .app
                .windows
                .iter()
                .find(|window| window.label == MAIN_WEBVIEW)
            {
                tauri::WebviewWindowBuilder::from_config(app.handle(), window)?
                    .enable_clipboard_access()
                    .build()?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}
