//! Actions on a file or a folder in another app: the Explorer menu and the
//! menu of a terminal link (`docs/architecture/files.md`, "External apps
//! and file managers"). Only the engine resolves an entry, and only a local
//! engine gives a path that this computer opens. A file of an engine on
//! another computer opens as a checked copy (`remote_copies`).

use std::borrow::Cow;
use std::path::Path;

use tauri::State;
use tauri_plugin_opener::{open_path, reveal_item_in_dir};
use vvorkflow_protocol::{
    CopySource, EngineError, EntryKind, ErrorCode, Request, ResolveEntry, ResolveLoose,
    ResolvedEntry,
};
use vvorkflow_server::EngineClient;

use super::Workbenches;
use crate::remote_copies::classify::Class;
use crate::remote_copies::{RemoteCopies, Wanted};

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;

#[derive(serde::Serialize)]
pub(crate) struct App {
    name: String,
    app: String,
}

/// What the action opens: an entry of an open worktree, or the loose file of
/// a token that `entry.locate` gave the connection of the window.
#[derive(serde::Deserialize)]
#[serde(untagged)]
pub(crate) enum Target {
    Entry(ResolveEntry),
    Loose(ResolveLoose),
}

#[derive(Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Action {
    /// The app that the system assigns to the type of the file.
    Open,
    /// The chooser of the system, which opens the file with the app that
    /// the user picks.
    OpenWith,
    OpenWithApp {
        app: String,
    },
    /// The file manager, with the entry selected in its folder.
    Reveal,
}

fn failed(message: String) -> EngineError {
    EngineError {
        code: ErrorCode::FailedPrecondition,
        message,
    }
}

#[tauri::command]
pub(crate) async fn open_external_entry(
    window: tauri::Window,
    views: State<'_, Workbenches>,
    copies: State<'_, RemoteCopies>,
    entry: Target,
    action: Action,
) -> Result<(), EngineError> {
    let (router, device) = views.route(window.label())?;
    let workspace = views.workspace(window.label());
    // The user may leave Other… open through a revocation or file change.
    // Resolve the file for launch only after the panel returns.
    #[cfg(target_os = "macos")]
    let chosen = if matches!(action, Action::OpenWith) {
        let Some(bundle) = macos::pick(&window).await.map_err(failed)? else {
            return Ok(());
        };
        Some(bundle)
    } else {
        None
    };

    let resolved = resolve(&router, device, workspace.clone(), &copies, entry, &action).await?;
    if !std::sync::Arc::ptr_eq(&router, &views.router(window.label())?)
        || workspace != views.workspace(window.label())
    {
        return Err(failed(
            "The workspace changed before the file opened.".into(),
        ));
    }
    let opener = SystemOpener {
        #[cfg(not(target_os = "macos"))]
        window,
        #[cfg(target_os = "macos")]
        chosen,
    };
    tauri::async_runtime::spawn_blocking(move || open(&opener, resolved, action))
        .await
        .map_err(|err| failed(err.to_string()))?
}

/// The checked copy of a remote file. Never interpret an answer from another
/// computer as a local path: only the copy that this app made opens, and the
/// file manager never shows it.
async fn remote_copy(
    copies: &RemoteCopies,
    client: &EngineClient,
    wanted: &Wanted,
    action: &Action,
) -> Result<ResolvedEntry, EngineError> {
    if matches!(action, Action::Reveal) {
        return Err(EngineError {
            code: ErrorCode::PermissionDenied,
            message: "Only local files and folders show in the file manager of this computer."
                .to_owned(),
        });
    }
    let copied = copies.copy(client, wanted).await?;
    let path = copied
        .path
        .to_str()
        .ok_or_else(|| failed("The folder of the copies is not UTF-8.".to_owned()))?;
    Ok(ResolvedEntry {
        path: path.to_owned(),
        kind: EntryKind::File,
    })
}

async fn resolve(
    router: &vvorkflow_server::EngineRouter,
    device: Option<String>,
    workspace: Option<String>,
    copies: &RemoteCopies,
    entry: Target,
    action: &Action,
) -> Result<ResolvedEntry, EngineError> {
    if !router.is_local() {
        let wanted = Wanted {
            device: device.ok_or_else(|| failed("The window has no engine.".to_owned()))?,
            workspace: workspace.unwrap_or_default(),
            source: copy_source(entry),
        };
        return remote_copy(copies, router, &wanted, action).await;
    }
    let request = match entry {
        Target::Entry(entry) => Request::ResolveEntry(entry),
        Target::Loose(loose) => Request::ResolveLoose(loose),
    };
    let value = router.request(request).await?;
    let resolved: ResolvedEntry = serde_json::from_value(value).map_err(|err| {
        failed(format!(
            "The engine did not return a file or folder: {err}."
        ))
    })?;
    Ok(resolved)
}

#[tauri::command]
pub(crate) async fn external_entry_apps(
    window: tauri::Window,
    views: State<'_, Workbenches>,
    copies: State<'_, RemoteCopies>,
    entry: Target,
) -> Result<Vec<App>, EngineError> {
    let (router, device) = views.route(window.label())?;
    // The remote submenu reads only the probe. The actual launch checks
    // the selected handler against the full, marked copy in macos::listed.
    #[cfg(target_os = "macos")]
    if !router.is_local() {
        let probe = copies.probe(&router, &copy_source(entry)).await?;
        return tauri::async_runtime::spawn_blocking(move || {
            let opener = SystemOpener { chosen: None };
            probe.with_empty_file(|path| opener.apps(Some(path)).map_err(failed))
        })
        .await
        .map_err(|err| failed(err.to_string()))?;
    }
    // Linux needs only the portal version until the user selects Open with.
    let resolved = if router.is_local() {
        Some(
            resolve(
                &router,
                device,
                views.workspace(window.label()),
                &copies,
                entry,
                &Action::OpenWith,
            )
            .await?,
        )
    } else {
        None
    };
    let opener = SystemOpener {
        #[cfg(not(target_os = "macos"))]
        window,
        #[cfg(target_os = "macos")]
        chosen: None,
    };
    tauri::async_runtime::spawn_blocking(move || list_apps(&opener, resolved.as_ref()))
        .await
        .map_err(|err| failed(err.to_string()))?
}

fn list_apps(opener: &impl Opener, entry: Option<&ResolvedEntry>) -> Result<Vec<App>, EngineError> {
    let path = entry.map(|entry| validate(entry, true)).transpose()?;
    let path = path.map(shell_path).transpose().map_err(failed)?;
    opener.apps(path.as_deref()).map_err(failed)
}

/// The reason for a `\\?\` path that the shell does not get.
#[cfg(windows)]
const NO_PLAIN_FORM: &str = "Windows apps cannot open this path: its plain form is longer than \
     259 characters, names another entry, or has a name that is reserved for a device or ends \
     with a dot or a space";

/// The path that the shell of the system gets for an entry: on Windows the
/// plain form of a `\\?\` path, because the shell does not read that form in
/// each call (the "Open with" chooser answers `E_INVALIDARG`); else the path
/// as it is. Refuses a `\\?\` path whose plain form would name another entry
/// or pass `MAX_PATH`, so that no call of the shell, which can simplify the
/// path again, gets it.
fn shell_path(path: &Path) -> Result<Cow<'_, Path>, String> {
    #[cfg(windows)]
    {
        let Some(text) = path.to_str() else {
            let verbatim = path.as_os_str().as_encoded_bytes().starts_with(br"\\?\");
            return if verbatim {
                Err(NO_PLAIN_FORM.to_owned())
            } else {
                Ok(Cow::Borrowed(path))
            };
        };
        if let Some(plain) = plain_windows_path(text) {
            return plain
                .map(|plain| Cow::Owned(plain.into()))
                .ok_or_else(|| NO_PLAIN_FORM.to_owned());
        }
    }
    Ok(Cow::Borrowed(path))
}

/// The plain form of a `\\?\` path of Windows, of a drive or of a share,
/// when it names the same entry: none inside for a path with no plain form,
/// and none at all for a path that is not in the `\\?\` form. The plain form
/// and its NUL fit in `MAX_PATH` (260 UTF-16 units), and each name keeps its
/// meaning: it is not empty, has no character that Windows refuses, does not
/// end with a dot or a space, and is not a device
/// (learn.microsoft.com, "Naming Files, Paths, and Namespaces").
#[cfg(any(windows, test))]
fn plain_windows_path(text: &str) -> Option<Option<String>> {
    let rest = text.strip_prefix(r"\\?\")?;
    let share = rest
        .get(..4)
        .filter(|prefix| prefix.eq_ignore_ascii_case(r"UNC\"))
        .map(|_| &rest[4..]);
    let (plain, names) = match (share, rest.as_bytes()) {
        (Some(share), _) => (format!(r"\\{share}"), share),
        (None, [drive, b':', b'\\', ..]) if drive.is_ascii_alphabetic() => {
            (rest.to_owned(), &rest[3..])
        }
        _ => return Some(None),
    };
    let names = names.strip_suffix('\\').unwrap_or(names);
    // A share path names a server and a share at least; a drive root none.
    let kept = match share {
        Some(_) => names.split('\\').count() >= 2 && names.split('\\').all(plain_name),
        None => names.is_empty() || names.split('\\').all(plain_name),
    };
    Some((kept && plain.encode_utf16().count() < 260).then_some(plain))
}

/// Whether a name means the same in a plain path of Windows as in a `\\?\`
/// path, where Windows takes each name as it is.
#[cfg(any(windows, test))]
fn plain_name(name: &str) -> bool {
    let refused = |c: char| (c as u32) < 32 || r#"<>:"/|?*"#.contains(c);
    if name.is_empty() || name.ends_with(['.', ' ']) || name.chars().any(refused) {
        return false;
    }
    // A device keeps its meaning with an extension, also with more than
    // one: `NUL.tar.gz` is `NUL`.
    let base = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end_matches(' ');
    let upper = base.to_uppercase();
    let mut chars = upper.chars();
    let head: String = chars.by_ref().take(3).collect();
    let numbered = matches!(head.as_str(), "COM" | "LPT")
        && matches!(
            (chars.next(), chars.next()),
            (Some('0'..='9' | '¹' | '²' | '³'), None)
        );
    !numbered
        && !matches!(
            upper.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        )
}

/// The class of a file of the remote engine of the window, by its name, its
/// first bytes and its execute bit, for the menu of a terminal link before a
/// download: a program does not open from another computer.
#[tauri::command]
pub(crate) async fn remote_file_class(
    window: tauri::Window,
    views: State<'_, Workbenches>,
    copies: State<'_, RemoteCopies>,
    entry: Target,
) -> Result<Class, EngineError> {
    let router = views.router(window.label())?;
    Ok(copies.probe(&router, &copy_source(entry)).await?.class)
}

fn copy_source(entry: Target) -> CopySource {
    match entry {
        Target::Entry(entry) => CopySource::Entry {
            worktree: entry.worktree,
            path: entry.path,
        },
        Target::Loose(loose) => CopySource::Loose { token: loose.token },
    }
}

/// The apps of the system that open a file or show it.
trait Opener {
    fn apps(&self, path: Option<&Path>) -> Result<Vec<App>, String>;
    fn open(&self, path: &Path) -> Result<(), String>;
    fn open_with(&self, path: &Path, app: Option<&str>) -> Result<(), String>;
    fn reveal(&self, path: &Path) -> Result<(), String>;
}

struct SystemOpener {
    #[cfg(not(target_os = "macos"))]
    window: tauri::Window,
    #[cfg(target_os = "macos")]
    chosen: Option<std::path::PathBuf>,
}

impl Opener for SystemOpener {
    fn apps(&self, _path: Option<&Path>) -> Result<Vec<App>, String> {
        #[cfg(target_os = "macos")]
        {
            macos::apps(_path.ok_or("Missing checked file.")?)
        }
        #[cfg(not(target_os = "macos"))]
        {
            #[cfg(target_os = "linux")]
            linux::available()?;
            Ok(Vec::new())
        }
    }

    fn open(&self, path: &Path) -> Result<(), String> {
        open_path(path, None::<&str>).map_err(|err| err.to_string())
    }

    fn open_with(&self, path: &Path, app: Option<&str>) -> Result<(), String> {
        #[cfg(target_os = "macos")]
        {
            macos::open_with(path, app, self.chosen.as_deref())
        }
        #[cfg(not(target_os = "macos"))]
        {
            if app.is_some() {
                return Err("Select an app in the system chooser.".into());
            }
            open_with(&self.window, path)
        }
    }

    fn reveal(&self, path: &Path) -> Result<(), String> {
        reveal_item_in_dir(path)
            .or_else(|err| match path.parent() {
                Some(parent) if path.exists() => open_path(parent, None::<&str>),
                _ => Err(err),
            })
            .map_err(|err| err.to_string())
    }
}

fn validate(entry: &ResolvedEntry, file_only: bool) -> Result<&Path, EngineError> {
    let path = Path::new(&entry.path);
    if !path.is_absolute() || (file_only && entry.kind != EntryKind::File) {
        return Err(EngineError {
            code: ErrorCode::InvalidArgument,
            message: format!(
                "Cannot open {} with this action.",
                vvorkflow_engine::paths::shown(&entry.path)
            ),
        });
    }
    Ok(path)
}

fn open(opener: &impl Opener, entry: ResolvedEntry, action: Action) -> Result<(), EngineError> {
    let path = validate(&entry, !matches!(action, Action::Reveal))?;
    // A path with no plain form shows as it is: the plain text would name
    // another entry.
    let path = shell_path(path)
        .map_err(|limit| failed(format!("Cannot open {}: {limit}.", entry.path)))?;
    match action {
        Action::Open => opener.open(&path),
        Action::OpenWith => opener.open_with(&path, None),
        Action::OpenWithApp { app } => opener.open_with(&path, Some(&app)),
        Action::Reveal => opener.reveal(&path),
    }
    .map_err(|err| {
        failed(format!(
            "The system could not open {}: {err}.",
            path.display()
        ))
    })
}

/// The "Open with" chooser of Windows (`SHOpenWithDialog`), which opens the
/// file with the app that the user picks (`OAIF_EXEC`). Windows 10 and later
/// ignore the flags that would change the default app, so the chooser never
/// changes it. The chooser runs on a thread of its own with COM in a single
/// thread apartment, over the window, and a cancel is no error.
#[cfg(windows)]
fn open_with(window: &tauri::Window, path: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{ERROR_CANCELLED, HWND};
    use windows_sys::Win32::System::Com::{
        COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize,
    };
    use windows_sys::Win32::UI::Shell::{OAIF_EXEC, OPENASINFO, SHOpenWithDialog};
    let parent = window.hwnd().map_err(|err| err.to_string())?.0 as usize;
    let file: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let result = std::thread::spawn(move || {
        // SAFETY: the thread starts COM once and ends it after the chooser,
        // and the strings live until the call returns.
        unsafe {
            let started = CoInitializeEx(
                std::ptr::null(),
                (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32,
            );
            if started < 0 {
                return started;
            }
            let info = OPENASINFO {
                pcszFile: file.as_ptr(),
                pcszClass: std::ptr::null(),
                oaifInFlags: OAIF_EXEC,
            };
            let result = SHOpenWithDialog(parent as HWND, &info);
            CoUninitialize();
            result
        }
    })
    .join()
    .map_err(|_| "The chooser stopped.".to_owned())?;
    // HRESULT_FROM_WIN32(ERROR_CANCELLED): the user closed the chooser.
    let cancelled = (0x8007_0000 | ERROR_CANCELLED) as i32;
    if result >= 0 || result == cancelled {
        Ok(())
    } else {
        Err(format!("the chooser failed with 0x{:08X}", result as u32))
    }
}

#[cfg(target_os = "linux")]
fn open_with(_window: &tauri::Window, path: &Path) -> Result<(), String> {
    linux::open(path)
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn open_with(_window: &tauri::Window, _path: &Path) -> Result<(), String> {
    Err("this system has no chooser in vvorkflow".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    /// The calls of the actions, in place of the apps of the system, with
    /// the path that each one gets.
    #[derive(Default)]
    struct Calls(RefCell<Vec<&'static str>>, RefCell<Vec<std::path::PathBuf>>);

    impl Calls {
        fn call(&self, name: &'static str, path: Option<&Path>) -> Result<(), String> {
            self.0.borrow_mut().push(name);
            self.1.borrow_mut().extend(path.map(Path::to_path_buf));
            Ok(())
        }
    }

    impl Opener for Calls {
        fn apps(&self, path: Option<&Path>) -> Result<Vec<App>, String> {
            self.call(if path.is_some() { "list" } else { "portal" }, path)?;
            Ok(Vec::new())
        }

        fn open(&self, path: &Path) -> Result<(), String> {
            self.call("open", Some(path))
        }

        fn open_with(&self, path: &Path, _app: Option<&str>) -> Result<(), String> {
            self.call("openWith", Some(path))
        }

        fn reveal(&self, path: &Path) -> Result<(), String> {
            self.call("reveal", Some(path))
        }
    }

    fn entry(path: String, kind: EntryKind) -> ResolvedEntry {
        ResolvedEntry { path, kind }
    }

    #[test]
    fn handlers_only_receive_checked_files_or_a_portal_probe() {
        let calls = Calls::default();
        let folder = std::env::temp_dir();
        assert!(
            list_apps(
                &calls,
                Some(&entry(folder.display().to_string(), EntryKind::Folder))
            )
            .is_err()
        );
        assert!(list_apps(&calls, Some(&entry("notes.txt".into(), EntryKind::File))).is_err());
        list_apps(
            &calls,
            Some(&entry(
                folder.join("notes.txt").display().to_string(),
                EntryKind::File,
            )),
        )
        .unwrap();
        list_apps(&calls, None).unwrap();
        assert_eq!(*calls.0.borrow(), ["list", "portal"]);
    }

    #[test]
    fn an_app_opens_only_an_absolute_file_path() {
        let calls = Calls::default();
        let folder = std::env::temp_dir().display().to_string();
        for action in [
            Action::Open,
            Action::OpenWith,
            Action::OpenWithApp { app: String::new() },
        ] {
            for refused in [
                entry("relative.txt".to_owned(), EntryKind::File),
                entry(folder.clone(), EntryKind::Folder),
            ] {
                assert_eq!(
                    open(&calls, refused, action.clone()).unwrap_err().code,
                    ErrorCode::InvalidArgument
                );
            }
        }
        assert!(calls.0.borrow().is_empty());
    }

    #[test]
    fn each_action_reaches_its_app() {
        let calls = Calls::default();
        let file = std::env::temp_dir().join("notes.md").display().to_string();
        for action in [Action::Open, Action::OpenWith, Action::Reveal] {
            open(&calls, entry(file.clone(), EntryKind::File), action).unwrap();
        }
        let folder = std::env::temp_dir().display().to_string();
        open(&calls, entry(folder, EntryKind::Folder), Action::Reveal).unwrap();
        assert_eq!(*calls.0.borrow(), ["open", "openWith", "reveal", "reveal"]);
    }

    /// The plain form of a `\\?\` path names the same entry, of a drive or
    /// of a share, and fits `MAX_PATH` with its NUL; else there is none.
    #[test]
    fn a_verbatim_path_has_a_plain_form_only_when_it_names_the_same_entry() {
        let plain = |text: &str| plain_windows_path(text);
        let kept =
            |text: &str, form: &str| assert_eq!(plain(text), Some(Some(form.into())), "{text}");
        let refused = |text: &str| assert_eq!(plain(text), Some(None), "{text}");
        kept(
            r"\\?\C:\Users\dev\AppData\Local\Temp\x.png",
            r"C:\Users\dev\AppData\Local\Temp\x.png",
        );
        kept(r"\\?\UNC\server\share\x.png", r"\\server\share\x.png");
        kept(r"\\?\unc\server\share\notes", r"\\server\share\notes");
        kept(r"\\?\C:\", r"C:\");
        kept(r"\\?\C:\a\console.txt", r"C:\a\console.txt");
        kept(r"\\?\C:\a\COM10.txt", r"C:\a\COM10.txt");
        kept(r"\\?\C:\a\LPT", r"C:\a\LPT");
        assert_eq!(plain(r"C:\Users\dev\x.png"), None);
        // 257 UTF-16 units, and the limit: 259 and a NUL.
        for (prefix, folder) in [
            (r"\\?\C:\", r"C:\"),
            (r"\\?\UNC\srv\share\", r"\\srv\share\"),
        ] {
            let name = "a".repeat(257 - folder.len() - 5);
            kept(
                &format!(r"{prefix}{name}\x.rs"),
                &format!(r"{folder}{name}\x.rs"),
            );
            let name = "a".repeat(259 - folder.len() - 5);
            kept(
                &format!(r"{prefix}{name}\x.rs"),
                &format!(r"{folder}{name}\x.rs"),
            );
            refused(&format!(r"{prefix}{name}a\x.rs"));
        }
        for device in [
            "NUL",
            "nul.txt",
            "NUL.tar.gz",
            "con.txt.bak",
            "Aux",
            "prn .txt",
            "COM1",
            "com0.log",
            "COM¹.txt",
            "LPT²",
            "lpt³.md",
            "LPT9.x",
            "CONIN$",
            "conout$.txt",
        ] {
            refused(&format!(r"\\?\C:\a\{device}"));
            refused(&format!(r"\\?\UNC\server\share\{device}"));
        }
        for other in [
            r"\\?\C:\a\draft.",
            r"\\?\C:\a\draft ",
            r"\\?\C:\a\..\b",
            r"\\?\C:\a\\b",
            r"\\?\C:\a\b:stream",
            r"\\?\UNC\server",
            r"\\?\UNC\",
            r"\\?\Volume{0b0f}\a.txt",
            r"\\?\GLOBALROOT\Device\x",
        ] {
            refused(other);
        }
    }

    /// Each call of the shell gets the plain form of a `\\?\` path, and a
    /// path with no plain form reaches no app.
    #[cfg(windows)]
    #[test]
    fn each_shell_call_gets_the_plain_form_of_a_verbatim_path() {
        for (given, plain) in [
            (
                r"\\?\C:\Users\dev\AppData\Local\Temp\run\x.png",
                r"C:\Users\dev\AppData\Local\Temp\run\x.png",
            ),
            (r"\\?\UNC\server\share\x.png", r"\\server\share\x.png"),
            (r"C:\Users\dev\x.png", r"C:\Users\dev\x.png"),
        ] {
            let calls = Calls::default();
            for action in [Action::Open, Action::OpenWith, Action::Reveal] {
                open(&calls, entry(given.into(), EntryKind::File), action).unwrap();
            }
            list_apps(&calls, Some(&entry(given.into(), EntryKind::File))).unwrap();
            assert_eq!(*calls.0.borrow(), ["open", "openWith", "reveal", "list"]);
            assert_eq!(*calls.1.borrow(), [Path::new(plain); 4]);
        }
        let calls = Calls::default();
        let long = format!(r"\\?\C:\{}\x.png", "a".repeat(255));
        for refused in [
            long.as_str(),
            r"\\?\C:\a\NUL.tar.gz",
            r"\\?\UNC\server\share\COM¹.txt",
        ] {
            for action in [Action::Open, Action::OpenWith, Action::Reveal] {
                let reason = open(&calls, entry(refused.into(), EntryKind::File), action)
                    .unwrap_err()
                    .message;
                assert!(
                    reason.contains("Windows apps cannot open this path"),
                    "{reason}"
                );
            }
            assert!(list_apps(&calls, Some(&entry(refused.into(), EntryKind::File))).is_err());
        }
        assert!(calls.0.borrow().is_empty());
    }

    #[test]
    fn a_target_is_an_entry_or_the_token_of_a_loose_file() {
        let entry: Target =
            serde_json::from_value(serde_json::json!({"worktree": "/w", "path": "a.md"})).unwrap();
        assert!(matches!(entry, Target::Entry(_)));
        let loose: Target = serde_json::from_value(serde_json::json!({"token": "t1"})).unwrap();
        assert!(matches!(loose, Target::Loose(_)));
    }
}
