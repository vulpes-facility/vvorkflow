mod about;
mod access;
mod agent_home;
mod base;
mod browser;
mod dialogs;
mod document;
mod dropped;
use crate::drafts;
mod engine_file;
mod engines;
mod external_entry;
mod external_terminal;
mod instance;
use crate::links;
mod media;
mod media_listener;
mod menu;
mod pager;
mod settings;
mod transfers;
mod tray;
mod workbenches;
mod workspace_list;
use crate::blocking;
use std::sync::Arc;
use tauri::{Webview, Window};
use workbenches::{Workbench, Workbenches};

use std::path::{Path, PathBuf};

use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, State};
use vvorkflow_protocol::{CopyRange, EngineError, FileRange, Request};
use vvorkflow_server::{Endpoint, EngineRouter};

use self::engines::{EngineList, Engines, RemoteEngine, SystemSecrets};
use self::settings::{Settings, SettingsFile};

/// The first workbench window. Browser webviews have no native permissions.
const MAIN_WEBVIEW: &str = "main";

/// The folders of the command line, which the app opens at start.
struct StartupFolders(Vec<String>);

async fn read_range(engine: EngineState, read: media::Read) -> Result<FileRange, EngineError> {
    let client = engine?;
    let invalid = |error: serde_json::Error| {
        EngineError::failed(format!("The engine answered no part of a file: {error}."))
    };
    match read {
        media::Read::Range(read) => {
            let value = client.request(Request::ReadRange(read)).await?;
            serde_json::from_value::<FileRange>(value).map_err(invalid)
        }
        // The loose file of a token that a tab of this window opened.
        media::Read::Copy(read) => {
            let value = client.request(Request::ReadCopyRange(read)).await?;
            let part = serde_json::from_value::<CopyRange>(value).map_err(invalid)?;
            Ok(FileRange {
                data: part.data,
                size: part.size,
                revision: part.revision,
            })
        }
    }
}

/// The base of the URLs of the images, the videos, and the sounds of the
/// worktrees: `http://127.0.0.1:<port>/<secret>` on WebKitGTK, which plays
/// no video from a custom scheme (`docs/architecture.md`, "Files",
/// "Ranges", rule 7), or none for the scheme `vvfile`.
#[tauri::command]
fn media_base(window: Window, views: State<'_, Workbenches>) -> Option<String> {
    views.media(window.label())
}

/// The engines of the app, or the reason why the app has none. Each request
/// then answers that reason.
type EngineState = Result<Arc<EngineRouter>, EngineError>;

/// The engines that the connection manager picked: a remote engine, or the
/// engine process of this user with the engines of its other versions
/// (`docs/architecture.md`, "Engine versions"). For the local engine, the app
/// starts `vvorkflow-server` from the folder of its own executable when no
/// engine of its version listens; the process gets the environment of the
/// app, such as `VVORKFLOW_ROOT`.
fn engine_client(
    target: Option<(String, vvorkflow_server::Credential)>,
    settings: PathBuf,
) -> EngineState {
    if let Some((address, credential)) = target {
        use vvorkflow_server::{Credential, Device, DirectClient, direct_address};
        return match credential {
            Credential::Loopback(token) => Ok(Arc::new(EngineRouter::remote(address, token))),
            Credential::Direct(cert) => {
                let socket = direct_address(address.trim_start_matches("wss://"))?;
                let peer = DirectClient::new(&Device::load()?, socket, &cert)?;
                Ok(Arc::new(EngineRouter::direct(peer)))
            }
        };
    }
    let endpoint = Endpoint::of_user().map_err(EngineError::failed)?;
    let program = engine_file::program().map_err(|error| {
        EngineError::failed(format!("The app cannot find its own folder: {error}."))
    })?;
    Ok(Arc::new(
        EngineRouter::new(endpoint, move || {
            let mut command = vvorkflow_engine::process::helper(&program);
            command.arg("--app-settings").arg(&settings);
            command
        })
        .start_when(base::can_start),
    ))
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
    window: Window,
    views: State<'_, Workbenches>,
    mut request: Request,
) -> Result<serde_json::Value, EngineError> {
    // Only the native base client may publish or read desktop display values.
    if matches!(
        request,
        Request::ReadDisplay(_) | Request::PublishDisplay(_) | Request::InvalidateDisplay(_)
    ) {
        return Err(EngineError::denied("Local display only."));
    }
    if let Request::WriteSession(write) = &request {
        vvorkflow_engine::input_trace::mark_base64("app", &write.data);
    }
    let (router, current) = views.route(window.label())?;
    if router.is_local() {
        views.base.pause(false);
    }
    views
        .check_workspace_write(window.label(), current.as_deref(), &request)
        .await?;
    // The engine keeps the count of the drafts of the last backup, so that a
    // list of the workspaces reads no backup (`workspaces.md`, rule 10).
    if let Request::SaveWorkspaceState(save) = &mut request {
        save.drafts = Some(u32::try_from(drafts::unsaved(&save.state)).unwrap_or(u32::MAX));
    }
    let forgotten = match &request {
        Request::ForgetWorkspace(forget) => Some(forget.key.clone()),
        _ => None,
    };
    let resuming = matches!(request, Request::ResumeWorkspace(_));
    let refresh = matches!(request, Request::Hello(_) | Request::CreateSession(_));
    let observation = match base::Observation::of(&request) {
        Some(kind) => views.base.version().await.map(|at| (at, kind)),
        None => None,
    };
    let result = if let Some(id) = &current {
        drafts_of(&views, id.clone())
            .request(request, |r| router.request(r))
            .await?
    } else {
        router.request(request).await?
    };
    if let Some(key) = forgotten {
        forget_view(app.clone(), current.clone(), key).await?;
    }
    if resuming && !Arc::ptr_eq(&router, &views.router(window.label())?) {
        return Err(EngineError::unavailable("The window changed engines."));
    }
    if let Some((at, kind)) = observation
        && views
            .router(window.label())
            .is_ok_and(|now| Arc::ptr_eq(&now, &router))
        && let Some(value) = kind.project(&result)
    {
        views.base.publish(&at, current, value).await;
    }
    if refresh {
        tauri::async_runtime::spawn(sync_mail(app));
    }
    Ok(result)
}

/// Takes the channel of the web UI: on it, the app core sends each event of
/// the engines as JSON, and each binary frame as its bytes, each in the order
/// of its connection, in batches (`docs/architecture/protocol.md`, rules 11
/// to 13). A new channel replaces the last one.
#[tauri::command]
fn stream(
    window: Window,
    views: State<'_, Workbenches>,
    channel: Channel<InvokeResponseBody>,
) -> Result<(), EngineError> {
    let client = views.router(window.label())?;
    client.stream(crate::stream::sink(channel));
    Ok(())
}

/// Tells the app core the bytes of the channel that the web UI took: of the
/// frames that its terminals wrote, and of the events that it noted.
#[tauri::command]
fn ack(window: Window, views: State<'_, Workbenches>, bytes: u64) {
    if let Ok(client) = views.router(window.label()) {
        client.ack(usize::try_from(bytes).unwrap_or(usize::MAX));
    }
}

/// The folders to open at start: each argument of the command line, as an
/// absolute path, for example `vvorkflow-desktop ~/workspaces/app`. A window
/// opens the folders that a later start of the app or a switch to a
/// workspace of another engine handed to it, or else, for another window
/// than the first, none.
#[tauri::command]
fn startup_folders(
    window: Window,
    folders: State<'_, StartupFolders>,
    views: State<'_, Workbenches>,
) -> Option<Vec<String>> {
    if let Some(handed) = views.startup(window.label()) {
        return Some(handed);
    }
    if window.label() != MAIN_WEBVIEW {
        return None;
    }
    Some(if views.current(window.label()).is_none() {
        folders.0.clone()
    } else {
        Vec::new()
    })
}

/// WebKitGTK pastes CLIPBOARD even for the middle button. Read the
/// requested selection on the GTK thread and only for a workbench.
#[cfg(target_os = "linux")]
#[tauri::command]
async fn read_terminal_selection(
    webview: tauri::Webview,
    views: State<'_, Workbenches>,
    primary: bool,
    image: Option<bool>,
) -> Result<tauri::ipc::Response, &'static str> {
    const FAILED: &str = "Cannot read the clipboard.";
    if !views.contains(webview.label()) || !webview.window().is_focused().unwrap_or(false) {
        return Err(FAILED);
    }
    let allow_image = !primary
        && image == Some(true)
        && views
            .route(webview.label())
            .is_ok_and(|(router, _)| !router.is_local());
    enum Selection {
        Text(String),
        Png(Vec<u8>),
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    webview
        .run_on_main_thread(move || {
            let selection = if primary {
                gtk::gdk::SELECTION_PRIMARY
            } else {
                gtk::gdk::SELECTION_CLIPBOARD
            };
            gtk::Clipboard::get(&selection).request_text(move |clipboard, text| {
                if !allow_image || text.is_some_and(|s| !s.is_empty()) {
                    let _ = tx.send(text.map(str::to_owned).map(Selection::Text).ok_or(FAILED));
                    return;
                }
                // Ask for encoded bytes only. GTK must not decode an image
                // on the UI thread. PRIMARY never comes through this branch.
                let png = gtk::gdk::Atom::intern("image/png");
                clipboard.request_contents(&png, move |_, item| {
                    let result = if item.length() > 16 * 1024 * 1024 {
                        Err("Paste a PNG of 16 MiB or less.")
                    } else if item.length() <= 0 || item.format() != 8 || item.data_type() != png {
                        Err("Copy text or a PNG image, then paste again.")
                    } else {
                        Ok(Selection::Png(item.data()))
                    };
                    let _ = tx.send(result);
                });
            });
        })
        .map_err(|_| FAILED)?;
    let value = match rx.await.map_err(|_| FAILED)?? {
        Selection::Text(text) => {
            InvokeResponseBody::Json(serde_json::to_string(&text).map_err(|_| FAILED)?)
        }
        Selection::Png(png) => InvokeResponseBody::Raw(png),
    };
    Ok(tauri::ipc::Response::new(value))
}

/// Builds the menu bar of macOS from the menus of the web UI
/// (`docs/architecture.md`, "Menus"). Does nothing on Windows and Linux,
/// whose title bar holds the menus.
#[tauri::command]
fn set_menus(
    app: AppHandle,
    window: Window,
    menus: Vec<menu::MenuSpec>,
) -> Result<(), EngineError> {
    if cfg!(target_os = "macos") && window.is_focused().unwrap_or(false) {
        let bar = menu::from_specs(&app, &menus)
            .map_err(|error| EngineError::failed(error.to_string()))?;
        app.set_menu(bar)
            .map_err(|error| EngineError::failed(error.to_string()))?;
    }
    Ok(())
}

/// The remote engines of the connection manager, and the one that the app
/// uses. The list has no token.
#[tauri::command]
async fn list_engines(
    app: AppHandle,
    window: Window,
    views: State<'_, Workbenches>,
) -> Result<EngineList, EngineError> {
    Ok(views.engine_list(window.label(), catalog(&app).await?))
}

/// The engines of the connection manager with the paired devices
/// ([`Engines::catalog`]), which it reads from the trust file off the async
/// threads.
pub(crate) async fn catalog(app: &AppHandle) -> Result<EngineList, EngineError> {
    let app = app.clone();
    blocking::run(move || {
        let mut list = app.state::<Engines>().catalog();
        list.remote_enabled = Some(vvorkflow_server::access::configured(
            &app.state::<Workbenches>().settings,
        ));
        list
    })
    .await
}

/// Whether remote connections are on
/// ([`vvorkflow_server::access::configured`]), which it reads from the file
/// of the listener off the async threads.
pub(crate) async fn remote_enabled(app: &AppHandle) -> Result<bool, EngineError> {
    let settings = app.state::<Workbenches>().settings.clone();
    blocking::run(move || vvorkflow_server::access::configured(&settings)).await
}

// Keep terminal mail on the local daemon when the window changes engines.
// Serialize updates so an earlier keychain read cannot undo a removal.
async fn sync_mail(app: AppHandle) {
    let engines = app.state::<Engines>();
    let _guard = engines.mail_sync.lock().await;
    let Ok(endpoint) = access::endpoint().await else {
        return;
    };
    let handle = app.clone();
    let Ok(targets) = blocking::run(move || {
        vvorkflow_server::access::configured(&handle.state::<Workbenches>().settings)
            .then(|| handle.state::<Engines>().mail_targets())
    })
    .await
    else {
        return;
    };
    let Some(targets) = targets else {
        engines.clear_credentials();
        let _ = vvorkflow_server::configure_connections(&endpoint, Vec::new()).await;
        return;
    };
    // The base may still be starting or recovering.
    let _ = vvorkflow_server::configure_connections(&endpoint, targets).await;
}

/// Only the public certificate is available to the workbench. The first read
/// makes the key of this device, which Windows keeps in its Credential
/// Manager.
#[tauri::command]
async fn device_certificate() -> Result<String, EngineError> {
    blocking::run(|| vvorkflow_server::Device::load().map(|device| device.certificate().to_owned()))
        .await?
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
    let _change = engines.change.lock().await;
    access::require_enabled(&app).await?;
    let handle = app.clone();
    let added = blocking::run(move || {
        let engines = handle.state::<Engines>();
        if engines
            .catalog()
            .engines
            .iter()
            .any(|e| e.address == address.trim())
        {
            return Err(EngineError::invalid("This address is already saved."));
        }
        engines.add(&name, &address, &token)
    })
    .await??;
    access::changed(&app);
    sync_mail(app).await;
    Ok(added)
}

/// The folder of the local backups of the workspaces of the remote engines.
fn backups_folder(views: &Workbenches) -> std::path::PathBuf {
    views.settings.with_file_name("peer-workspaces")
}

/// The local backups of the workspaces of a remote engine.
pub(crate) fn drafts_of(views: &Workbenches, id: String) -> drafts::Drafts {
    drafts::Drafts::new(backups_folder(views), id).sharing(std::sync::Arc::clone(&views.drafts))
}

/// The unsaved drafts that removing an engine deletes, for the question
/// before it. Deletes nothing.
#[tauri::command]
async fn engine_drafts(views: State<'_, Workbenches>, id: String) -> Result<usize, EngineError> {
    let drafts = drafts_of(&views, id);
    blocking::run(move || drafts.count()).await?
}

async fn forget_view(
    app: AppHandle,
    engine: Option<String>,
    key: String,
) -> Result<(), EngineError> {
    blocking::run(move || {
        app.state::<SettingsFile>()
            .forget_workspace(engine.as_deref(), &key)
    })
    .await?
}

/// Forgets the settings that only the removed engine `id` uses, and makes
/// the local engine the engine of the next start when it was `id`: both
/// write files, off the async threads.
pub(crate) async fn forget_settings(app: &AppHandle, id: &str) -> Result<(), EngineError> {
    let (app, id) = (app.clone(), id.to_owned());
    blocking::run(move || {
        app.state::<SettingsFile>().forget_engine(&id)?;
        app.state::<Engines>().unselect(&id)
    })
    .await?
}

/// Removes a remote engine that the app does not use, with its local
/// backups and agent commands. See [`Engines::remove`] and
/// [`drafts::Drafts::forget`].
#[tauri::command]
async fn remove_engine(
    app: AppHandle,
    engines: State<'_, Engines>,
    id: String,
) -> Result<(), EngineError> {
    let _change = engines.change.lock().await;
    let views = app.state::<Workbenches>();
    if views.in_use(&id) {
        return Err(EngineError::failed(
            "Close the windows that use this engine, or open a workspace on another engine in them first.",
        ));
    }
    // No copy of its files opens again, also when the removal fails.
    let (handle, gone) = (app.clone(), id.clone());
    blocking::run(move || {
        handle
            .state::<crate::remote_copies::RemoteCopies>()
            .forget(&gone);
    })
    .await?;
    drafts_of(&views, id.clone())
        .forget(|| async {
            // A saved engine and a paired device alike.
            forget_settings(&app, &id).await?;
            if let Some(peer) = id.strip_prefix(engines::PEER) {
                access::control(
                    &app,
                    vvorkflow_server::access::Action::Forget {
                        id: peer.to_owned(),
                    },
                )
                .await
                .map(drop)
            } else {
                let (handle, id) = (app.clone(), id.clone());
                blocking::run(move || handle.state::<Engines>().remove(&id)).await?
            }
        })
        .await?;
    views
        .lists
        .invalidate(
            &views.base,
            vvorkflow_protocol::DisplayScope::Engine { engine: Some(id) },
        )
        .await;
    access::changed(&app);
    sync_mail(app).await;
    Ok(())
}

/// Reads the credential of the engine `id` again, for Pager and for the
/// windows that use it (`docs/architecture/peers.md`, "Connection manager").
/// A window that uses that engine connects to it again with the credential.
///
/// Returns whether that window connected again, so that the web UI loads
/// again.
#[tauri::command]
async fn authorize_engine(
    app: AppHandle,
    window: Window,
    views: State<'_, Workbenches>,
    engines: State<'_, Engines>,
    id: String,
) -> Result<bool, EngineError> {
    // The read can wait for a dialog of the credential store, so it holds no
    // lock of the engine changes: no other change waits behind the dialog.
    engine_target(&app, &id).await?;
    {
        let _change = engines.change.lock().await;
        sync_mail(app.clone()).await;
        access::changed(&app);
    }
    if views.current(window.label()).as_deref() != Some(id.as_str()) {
        return Ok(false);
    }
    change_engine(&app, &window, &views, &engines, Some(id), None).await?;
    Ok(true)
}

/// Gives the focus to the window, other than `except`, that owns the
/// workspace `key` of the engine `engine`, the local engine for none.
///
/// Returns whether a window got the focus.
fn focus_owner(
    app: &AppHandle,
    views: &Workbenches,
    engine: Option<&str>,
    key: &str,
    except: Option<&str>,
) -> Result<bool, EngineError> {
    match views
        .owner(engine, key)
        .filter(|owner| Some(owner.as_str()) != except)
    {
        Some(owner) => workbenches::focus(app, &owner).map(|()| true),
        None => Ok(false),
    }
}

/// Gives the focus to the other window that owns the workspace `key` of the
/// engine `engine`, with no change of this window and no backup before.
///
/// Returns whether a window got the focus.
#[tauri::command]
fn focus_workspace(
    app: AppHandle,
    window: Window,
    views: State<'_, Workbenches>,
    engine: Option<String>,
    key: String,
) -> Result<bool, EngineError> {
    focus_owner(&app, &views, engine.as_deref(), &key, Some(window.label()))
}

/// Shows the workspace `key` of the engine `engine`, the local engine for
/// none, in this window: the window that owns it gets the focus, and this
/// window stays as it is; else this window moves to that engine and opens
/// `path` there (`docs/architecture/workbench.md`, "Workspaces view"). The
/// web UI writes its backup before.
///
/// Returns whether this window moved, so that the web UI loads again.
#[tauri::command]
async fn switch_workspace(
    app: AppHandle,
    window: Window,
    views: State<'_, Workbenches>,
    engines: State<'_, Engines>,
    engine: Option<String>,
    key: String,
    path: String,
) -> Result<bool, EngineError> {
    show_on(&app, &window, &views, &engines, engine, &key, path).await
}

/// Gives the focus to the other window that owns the workspace `key` of the
/// engine `engine`, or moves this window to that engine, where it opens
/// `path`. Returns whether this window moved.
async fn show_on(
    app: &AppHandle,
    window: &Window,
    views: &Workbenches,
    engines: &Engines,
    engine: Option<String>,
    key: &str,
    path: String,
) -> Result<bool, EngineError> {
    if focus_owner(app, views, engine.as_deref(), key, Some(window.label()))? {
        return Ok(false);
    }
    change_engine(app, window, views, engines, engine, Some(vec![path])).await?;
    Ok(true)
}

/// The router of the engine `id`, the local engine for none: the router of a
/// window that uses it, or a new one, which starts the local engine at its
/// first request.
async fn router_of(app: &AppHandle, views: &Workbenches, id: Option<&str>) -> EngineState {
    if let Some((_, router)) = views
        .engines()
        .into_iter()
        .find(|(engine, _)| engine.as_deref() == id)
    {
        return router;
    }
    new_router(app, id).await?
}

/// Makes the project `name` in the projects root of the engine `engine`, the
/// local engine for none, and gives its path, which opens it as a
/// workspace. The engine refuses a name that it does not take, or that is
/// there already.
#[tauri::command]
async fn create_engine_workspace(
    app: AppHandle,
    views: State<'_, Workbenches>,
    engine: Option<String>,
    name: String,
) -> Result<String, EngineError> {
    use vvorkflow_protocol::{CreateProject, Project};
    let router = router_of(&app, &views, engine.as_deref()).await?;
    let made = router
        .request(Request::CreateProject(CreateProject { name }))
        .await?;
    let project: Project = serde_json::from_value(made)
        .map_err(|error| EngineError::failed(format!("The engine gave no project: {error}.")))?;
    Ok(project.path)
}

/// Reads a remote folder, including the connection in the three-second limit.
#[tauri::command]
async fn browse_engine_folder(
    app: AppHandle,
    views: State<'_, Workbenches>,
    engine: String,
    folder: vvorkflow_protocol::BrowseFolder,
) -> Result<vvorkflow_protocol::FolderListing, EngineError> {
    let list = async {
        let router = router_of(&app, &views, Some(&engine)).await?;
        let reply = router.request(Request::BrowseFolder(folder)).await?;
        serde_json::from_value(reply).map_err(|error| {
            EngineError::failed(format!("The engine gave no folder listing: {error}."))
        })
    };
    tokio::time::timeout(std::time::Duration::from_secs(3), list)
        .await
        .unwrap_or_else(|_| Err(unanswered()))
}

#[derive(serde::Deserialize)]
struct PickedFolder {
    version: String,
    approve: bool,
}

/// Opens the folder `path` of the engine `engine`, the local engine for none,
/// as a workspace: the other window that owns it gets the focus, or this
/// window moves to that engine and opens it. A folder of the local engine is
/// a path of this computer, whose real path is the key of its workspace.
///
/// Returns whether this window moved, so that the web UI loads again.
#[tauri::command]
async fn open_engine_folder(
    app: AppHandle,
    window: Window,
    views: State<'_, Workbenches>,
    engines: State<'_, Engines>,
    engine: Option<String>,
    path: String,
    picked: Option<PickedFolder>,
) -> Result<bool, EngineError> {
    if let Some(picked) = picked {
        let id = engine
            .as_deref()
            .ok_or_else(|| EngineError::failed("Choose a remote engine."))?;
        if focus_owner(&app, &views, Some(id), &path, Some(window.label()))? {
            return Ok(false);
        }
        // Confirm the selection on the target before replacing this window's
        // router. Startup gets only the canonical path, never an approval.
        let router = router_of(&app, &views, Some(id)).await?;
        let reply = router
            .request(Request::OpenWorkspace(vvorkflow_protocol::OpenWorkspace {
                path,
                picked_folder_version: Some(picked.version),
                approve: picked.approve.then_some(true),
                watch: None,
            }))
            .await?;
        let workspace: vvorkflow_protocol::Workspace =
            serde_json::from_value(reply).map_err(|error| {
                EngineError::failed(format!("The engine gave no workspace: {error}."))
            })?;
        return show_on(
            &app,
            &window,
            &views,
            &engines,
            engine,
            &workspace.key,
            workspace.key.clone(),
        )
        .await;
    }
    let key = match engine {
        Some(_) => path.clone(),
        None => local_folder_key(path.clone()).await?,
    };
    show_on(&app, &window, &views, &engines, engine, &key, path).await
}

/// Gives the focus to the other window that owns the folder `path` of the
/// engine `engine` as its workspace, with no change of this window, so that
/// no backup or question comes before.
///
/// Returns whether a window got the focus.
#[tauri::command]
async fn focus_engine_folder(
    app: AppHandle,
    window: Window,
    views: State<'_, Workbenches>,
    engine: Option<String>,
    path: String,
) -> Result<bool, EngineError> {
    let key = match engine {
        Some(_) => path,
        None => local_folder_key(path).await?,
    };
    focus_owner(&app, &views, engine.as_deref(), &key, Some(window.label()))
}

/// Resolve the path from the local system dialog. Remote engines supply their own keys.
async fn local_folder_key(folder: String) -> Result<String, EngineError> {
    blocking::run(move || {
        vvorkflow_engine::RealPath::resolve(&folder).map_or(folder, |real| real.as_str().to_owned())
    })
    .await
}

/// Opens the workspace `key` of the engine `engine` in a new window, with
/// `path`, or gives the focus to the window that owns it.
#[tauri::command]
async fn open_workspace_window(
    app: AppHandle,
    views: State<'_, Workbenches>,
    engine: Option<String>,
    key: String,
    path: String,
) -> Result<(), EngineError> {
    if focus_owner(&app, &views, engine.as_deref(), &key, None)? {
        return Ok(());
    }
    let router = new_router(&app, engine.as_deref()).await?;
    workbenches::open_on(&app, router, engine, Some(vec![path])).map(drop)
}

/// The address and the credential of the remote engine `id`. The read of the
/// credential store runs off the async threads, and can wait for a dialog of
/// the store, so the caller holds no lock of the engine changes.
async fn engine_target(
    app: &AppHandle,
    id: &str,
) -> Result<(String, vvorkflow_server::Credential), EngineError> {
    access::require_enabled(app).await?;
    let (app, id) = (app.clone(), id.to_owned());
    blocking::run(move || {
        let engines = app.state::<Engines>();
        engines.target(&engines.find(&id)?, engines::Prompt::Allow)
    })
    .await?
}

/// A new router of the engine `id`, the local engine for none. For a remote
/// engine, it reads the credential ([`engine_target`]), and for a paired
/// device the key of this device, off the async threads. Fails when it
/// cannot read the credential; a router that cannot connect is the state of
/// the window, which shows its error.
async fn new_router(app: &AppHandle, id: Option<&str>) -> Result<EngineState, EngineError> {
    let settings = app.state::<Workbenches>().settings.clone();
    let target = match id {
        Some(id) => Some(engine_target(app, id).await?),
        None => None,
    };
    blocking::run(move || engine_client(target, settings)).await
}

/// Moves the window to the engine `id`, the local engine for none, with the
/// folders that it opens when it loads again.
async fn change_engine(
    app: &AppHandle,
    window: &Window,
    views: &Workbenches,
    engines: &Engines,
    id: Option<String>,
    startup: Option<Vec<String>>,
) -> Result<(), EngineError> {
    // The credential store can wait for the user: read it before the lock.
    let router = new_router(app, id.as_deref()).await??;
    let _change = engines.change.lock().await;
    if id.is_some() {
        use vvorkflow_protocol::{Hello, PROTOCOL_VERSION};
        tokio::time::timeout(
            std::time::Duration::from_secs(10),
            router.request(Request::Hello(Hello {
                protocol: PROTOCOL_VERSION,
            })),
        )
        .await
        .map_err(|_| EngineError::failed("The peer did not respond."))??;
    }
    let mut next = Workbench::new(app, Ok(router), id.clone())?;
    next.startup = startup;
    // The first window of a later start opens on the engine that a window
    // moved to last.
    let (handle, picked) = (app.clone(), id.clone());
    blocking::run(move || handle.state::<Engines>().select(picked.as_deref())).await??;
    // The new view owns no workspace, so the claims of the window end here.
    views.replace(window.label(), next)?;
    workbenches::claims_changed(app);
    for page in window
        .webviews()
        .into_iter()
        .filter(|v| v.label().starts_with("browser-"))
    {
        let _ = page.close();
    }
    Ok(())
}

/// An engine that does not answer in the time of a request: the app core
/// cannot reach it now (`unavailable`), and a later request can succeed.
fn unanswered() -> EngineError {
    EngineError::unavailable("The engine does not answer.")
}

/// Opens the page of a browser tab at an address, over its area. Refuses an
/// address that is not `http` or `https` (`invalidArgument`). An async
/// command runs off the main thread, which builds the webview.
#[tauri::command]
async fn browser_open(
    window: Window,
    webview: Webview,
    settings: State<'_, SettingsFile>,
    id: String,
    address: String,
    bounds: browser::Bounds,
) -> Result<(), EngineError> {
    let app = web_ui(&webview)?;
    browser::page_url(&address, &app).map_err(EngineError::invalid)?;
    let bounds = bounds.zoomed(settings.zoom_factor());
    browser::open(&window, &id, &address, &app, bounds).map_err(EngineError::failed)
}

/// The address of the web UI that calls a command, which the pages of the
/// browser panel do not open.
fn web_ui(webview: &Webview) -> Result<tauri::Url, EngineError> {
    webview
        .url()
        .map_err(|error| EngineError::failed(error.to_string()))
}

/// Places the page of a browser tab over its area, and shows or hides it.
#[tauri::command]
async fn browser_place(
    window: Window,
    settings: State<'_, SettingsFile>,
    id: String,
    bounds: browser::Bounds,
    visible: bool,
) -> Result<(), EngineError> {
    let bounds = bounds.zoomed(settings.zoom_factor());
    browser::place(&window, &id, bounds, visible).map_err(EngineError::failed)
}

/// Opens an address in the page of a browser tab. Returns the URL that
/// opens. Refuses an address that is not `http` or `https`
/// (`invalidArgument`).
#[tauri::command]
async fn browser_navigate(
    window: Window,
    webview: Webview,
    id: String,
    address: String,
) -> Result<String, EngineError> {
    let url = browser::page_url(&address, &web_ui(&webview)?).map_err(EngineError::invalid)?;
    let page = browser::page(&window, &id).map_err(EngineError::failed)?;
    page.navigate(url.clone())
        .map_err(|error| EngineError::failed(error.to_string()))?;
    Ok(url.to_string())
}

/// Goes back, forward, or loads the page of a browser tab again.
#[tauri::command]
async fn browser_history(window: Window, id: String, step: String) -> Result<(), EngineError> {
    let page = browser::page(&window, &id).map_err(EngineError::failed)?;
    match step.as_str() {
        "back" => page.eval("history.back()"),
        "forward" => page.eval("history.forward()"),
        "reload" => page.reload(),
        _ => {
            return Err(EngineError::invalid(format!(
                "{step} is not a step of the history."
            )));
        }
    }
    .map_err(|error| EngineError::failed(error.to_string()))
}

/// Closes the page of a browser tab. Does nothing for a tab with no page.
#[tauri::command]
async fn browser_close(window: Window, id: String) -> Result<(), EngineError> {
    match browser::page(&window, &id) {
        Ok(page) => page
            .close()
            .map_err(|error| EngineError::failed(error.to_string())),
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
        .map_err(|error| EngineError::failed(error.to_string()))?;
    let update = updater.check().await.map_err(|error| {
        EngineError::failed(format!("The app cannot check for updates: {error}."))
    })?;
    Ok(update.map(|update| update.version))
}

/// Downloads the update of the app, verifies its signature, installs it, and
/// starts the app again. Fails when no update is there, or when a step
/// fails; the app then stays as it is.
#[tauri::command]
async fn install_update(app: AppHandle, updates: State<'_, Updates>) -> Result<(), EngineError> {
    use tauri_plugin_updater::UpdaterExt;
    if app.state::<Workbenches>().multiple() {
        return Err(EngineError::failed(
            "Close the other workspace windows before installing the update.",
        ));
    }
    if !updates.0 {
        return Err(EngineError::failed("The app has no key of its updates."));
    }
    let updater = app
        .updater()
        .map_err(|error| EngineError::failed(error.to_string()))?;
    let update = updater
        .check()
        .await
        .map_err(|error| {
            EngineError::failed(format!("The app cannot check for updates: {error}."))
        })?
        .ok_or_else(|| EngineError::failed("No update is there."))?;
    // The installer of Windows closes the windows: from the end of the
    // download on, their close ends the app, with no tray.
    let installing = app.clone();
    let installed = update
        .download_and_install(|_, _| {}, move || tray::ending(&installing))
        .await;
    if let Err(error) = installed {
        tray::quit_canceled(&app);
        return Err(EngineError::failed(format!(
            "The app cannot install the update: {error}."
        )));
    }
    app.restart()
}

/// File > Exit: see [`tray::quit`].
#[tauri::command]
fn quit_app(app: AppHandle) {
    tray::quit(&app);
}

/// A window stays after its question about unsaved edits: see
/// [`tray::quit_canceled`].
#[tauri::command]
fn cancel_quit(app: AppHandle) {
    tray::quit_canceled(&app);
}

/// The settings of the app, or their defaults.
#[tauri::command]
fn read_settings(settings: State<'_, SettingsFile>) -> Settings {
    settings.read()
}

/// Applies the changes of the settings that a window sends. See
/// [`SettingsFile::update`], which writes the file off the async threads. A
/// new window zoom zooms each workbench window.
#[tauri::command]
async fn write_settings(
    app: AppHandle,
    window: Window,
    patch: serde_json::Value,
) -> Result<Settings, EngineError> {
    let (handle, writer) = (app.clone(), window.label().to_owned());
    let (zoom, kept) = blocking::run(move || {
        let settings = handle.state::<SettingsFile>();
        let zoom = settings.zoom_factor();
        settings
            .update(patch, Some(&writer))
            .map(|kept| (zoom, kept))
    })
    .await??;
    if kept.zoom_factor() != zoom {
        // The zoom of now, also after a later write of another window.
        workbenches::zoom(&app, app.state::<SettingsFile>().zoom_factor());
    }
    Ok(kept)
}

/// The terminal apps of this computer, for the setting of the external
/// terminal. Linux finds them in the folders of the applications.
#[tauri::command]
async fn external_terminals() -> Result<Vec<external_terminal::ExternalTerminal>, EngineError> {
    blocking::run(external_terminal::installed).await
}

/// Opens a folder of the local engine in the terminal app of the settings.
/// See [`external_terminal::open`].
#[tauri::command]
async fn open_external_terminal(
    window: Window,
    views: State<'_, Workbenches>,
    settings: State<'_, SettingsFile>,
    folder: external_terminal::Folder,
) -> Result<(), EngineError> {
    let router = views.router(window.label())?;
    if !router.is_local() {
        return Err(EngineError::failed(
            "Open external terminals only for local folders.",
        ));
    }
    let workspace = views.workspace(window.label());
    let folder = folder.resolve(|request| router.request(request)).await?;
    if !Arc::ptr_eq(&router, &views.router(window.label())?)
        || workspace != views.workspace(window.label())
    {
        return Err(EngineError::failed(
            "The workspace changed before the terminal opened.",
        ));
    }
    let wanted = settings.read().external_terminal;
    blocking::run(move || external_terminal::open(wanted.as_deref(), &folder)).await?
}

/// Asks for a folder in the dialog of the system.
///
/// Returns its path, or none when the user cancels.
#[tauri::command]
async fn pick_folder(window: Window) -> Result<Option<String>, EngineError> {
    let picked =
        blocking::run(move || dialogs::pick(&window, |dialog| dialog.blocking_pick_folder()))
            .await?;
    let Some(folder) = picked else {
        return Ok(None);
    };
    let path = folder
        .simplified()
        .into_path()
        .ok()
        .and_then(|path| path.into_os_string().into_string().ok())
        .ok_or_else(|| EngineError::invalid("The path of the folder is not UTF-8."))?;
    Ok(Some(path))
}

/// Opens a link of the Markdown preview outside the app: a web link in the
/// browser, and a mail link in the mail app of the system.
///
/// Refuses each other link (`invalidArgument`); fails when the system opens
/// nothing (`failedPrecondition`). The system can wait to start the app of
/// the link, so the call runs off the main thread.
#[tauri::command]
async fn open_link(url: String) -> Result<(), EngineError> {
    let url = links::checked(&url)?;
    blocking::run(move || tauri_plugin_opener::open_url(url.as_str(), None::<&str>))
        .await?
        .map_err(|error| {
            EngineError::failed(format!("The system does not open the link: {error}."))
        })
}

pub fn run() {
    let folders = std::env::args()
        .skip(1)
        .filter(|argument| !argument.starts_with('-'))
        .map(|argument| {
            std::path::absolute(PathBuf::from(&argument))
                .map_or(argument, |path| path.to_string_lossy().into_owned())
        })
        .collect();
    // The children of the app, such as the engine and the webviews, start in
    // its folder too.
    vvorkflow_engine::process::leave_folder();
    let builder = tauri::Builder::default().on_menu_event(menu::on_event);
    #[cfg(target_os = "macos")]
    let builder = builder.menu(menu::build);
    builder
        .plugin(tauri_plugin_dialog::init())
        // With support for child webviews, Wry sends the drop to the
        // webview. Only the workbench has the label of its window. A
        // browser tab in that window cannot give it any paths.
        .on_webview_event(|webview, event| {
            if let tauri::WebviewEvent::DragDrop(tauri::DragDropEvent::Drop { paths, position }) =
                event
                && webview.label() == webview.window().label()
            {
                transfers::received(&webview.window(), paths, position.x, position.y);
            }
        })
        .on_window_event(|window, event| match event {
            // Wry sends the drop here for a window with a single content webview.
            tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, position }) => {
                transfers::received(window, paths, position.x, position.y);
            }
            tauri::WindowEvent::Destroyed => workbenches::destroyed(window),
            tauri::WindowEvent::Focused(true) => tray::focused(window),
            _ => {}
        })
        .manage(StartupFolders(folders))
        .manage(access::Pairing::default())
        .invoke_handler(tauri::generate_handler![
            request,
            pager::pager_engines,
            pager::pager_request,
            stream,
            ack,
            startup_folders,
            workbenches::new_window,
            workbenches::claim_workspace,
            media_base,
            document::read_document,
            set_menus,
            #[cfg(target_os = "linux")]
            read_terminal_selection,
            open_link,
            external_entry::open_external_entry,
            external_entry::remote_file_class,
            external_entry::external_entry_apps,
            dropped::inspect_dropped_paths,
            dropped::import_dropped_entries,
            pick_folder,
            transfers::start_transfer,
            transfers::transfer_state,
            transfers::answer_transfer,
            transfers::cancel_transfer,
            external_terminals,
            open_external_terminal,
            list_engines,
            device_certificate,
            agent_home::agent_home,
            agent_home::pager_hooks,
            agent_home::claude_status_line,
            agent_home::check_mail_plugin,
            agent_home::read_agent_instruction,
            access::local_access,
            access::local_sharing,
            access::pair_device,
            access::pairing_decision,
            add_engine,
            authorize_engine,
            engine_drafts,
            switch_workspace,
            create_engine_workspace,
            browse_engine_folder,
            open_engine_folder,
            focus_engine_folder,
            focus_workspace,
            open_workspace_window,
            workspace_list::list_workspaces,
            workspace_list::forget_workspace,
            remove_engine,
            base::bootstrap,
            base::surface_display,
            base::remember_layout,
            read_settings,
            write_settings,
            browser_open,
            browser_place,
            browser_navigate,
            browser_history,
            browser_close,
            check_update,
            install_update,
            quit_app,
            cancel_quit,
            about::about_app,
            crate::notices::third_party_notices
        ])
        // The images, videos, and sounds of the worktrees, off the thread of
        // the web UI (`docs/architecture.md`, "Files", "Ranges").
        .register_asynchronous_uri_scheme_protocol(media::SCHEME, |context, request, responder| {
            // Only the web UI reads the files of the worktrees; a page of the
            // browser panel is another webview of the same app.
            if !context
                .app_handle()
                .state::<Workbenches>()
                .contains(context.webview_label())
            {
                responder.respond(media::refused());
                return;
            }
            let engine = context
                .app_handle()
                .state::<Workbenches>()
                .router(context.webview_label());
            tauri::async_runtime::spawn(async move {
                let answer = media::answer(&request, |read| read_range(engine.clone(), read)).await;
                responder.respond(answer);
            });
        })
        .setup(|app| {
            let config = app.path().app_config_dir()?;
            // One app process for each settings folder: a later start opens
            // its window here, and stops before it changes anything.
            let folders = app.state::<StartupFolders>().0.clone();
            match instance::endpoint(&config).and_then(|endpoint| {
                tauri::async_runtime::block_on(instance::start(&endpoint, &folders))
            }) {
                Ok(instance::Start::Handed) => std::process::exit(0),
                Ok(instance::Start::First(first)) => {
                    let handle = app.handle().clone();
                    tauri::async_runtime::spawn(
                        first.serve(move |folders| workbenches::open_handed(&handle, folders)),
                    );
                }
                Err(error) => eprintln!("Each start of the app runs alone: {error}"),
            }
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
                // No window waits for it.
                tauri::async_runtime::spawn(blocking::run(move || engine_file::clean(&folder)));
            }
            let windows = app.handle().clone();
            app.manage(
                SettingsFile::load(config.join("settings.json"))
                    .with_notice(move |writer| workbenches::settings_changed(&windows, writer)),
            );
            let engines = Engines::load(config.join("engines.json"), Box::new(SystemSecrets));
            let views = Workbenches::new(config.join("settings.json"));
            views
                .base
                .set_commands(app.state::<SettingsFile>().read().local_agent_commands());
            // Start independently of the first window's credential lookup.
            views.base.start(app.handle(), &views.settings);
            app.manage(views);
            {
                use crate::remote_copies::{Limits, RemoteCopies, SystemClock, provenance};
                app.manage(RemoteCopies::new(
                    app.path().app_cache_dir()?.join("remote-copies"),
                    Limits::DEFAULT,
                    std::sync::Arc::new(SystemClock),
                    provenance::system(),
                ));
            }
            app.manage(engines);
            tray::start(app.handle());
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            workbenches::open_picked(app.handle(), |handle, error| {
                eprintln!("The app cannot open its window: {}", error.message);
                handle.exit(1);
            })?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } = event
            {
                tray::reopen(app);
            }
            // An app of an earlier version reads only the files of the
            // backups (`docs/architecture/workspaces.md`, "Workspace backups").
            if matches!(event, tauri::RunEvent::Exit) {
                let views = app.state::<Workbenches>();
                views.drafts.compact(&backups_folder(&views));
            }
            // The app stays for the tray of its engines when its last window
            // closes.
            if let tauri::RunEvent::ExitRequested { code, api, .. } = event
                && tray::stays(app, code)
            {
                api.prevent_exit();
            }
        });
}
