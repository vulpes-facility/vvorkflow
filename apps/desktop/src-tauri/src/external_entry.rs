//! Actions on a file or a folder in another app: the Explorer menu and the
//! menu of a terminal link (`docs/architecture/files.md`, "External apps
//! and file managers"). Only the engine resolves an entry, and only a local
//! engine gives a path that this computer opens. A file of an engine on
//! another computer opens as a checked copy (`remote_copies`).

use std::path::Path;
use std::sync::Arc;

use tauri::State;
use tauri_plugin_opener::{open_path, reveal_item_in_dir};
use vvorkflow_protocol::{
    EngineError, EntryKind, ErrorCode, FileRange, ReadLoose, ReadRange, Request, ResolveEntry,
    ResolveLoose, ResolvedEntry,
};
use vvorkflow_server::EngineRouter;

use super::Workbenches;
use super::engines::Engines;
use super::remote_copies::{self, RangeReader, RemoteCopies, Source, Wanted};

/// What the action opens: an entry of an open worktree, or the loose file of
/// a token that `entry.locate` gave the connection of the window.
#[derive(serde::Deserialize)]
#[serde(untagged)]
pub(crate) enum Target {
    Entry(ResolveEntry),
    Loose(ResolveLoose),
}

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Action {
    /// The app that the system assigns to the type of the file.
    Open,
    /// The chooser of the system, which opens the file with the app that
    /// the user picks.
    OpenWith,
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
    engines: State<'_, Engines>,
    entry: Target,
    action: Action,
) -> Result<(), EngineError> {
    let (router, current) = views.route(window.label())?;
    let resolved = if router.is_local() {
        let request = match entry {
            Target::Entry(entry) => Request::ResolveEntry(entry),
            Target::Loose(loose) => Request::ResolveLoose(loose),
        };
        let value = router.request(request).await?;
        serde_json::from_value::<ResolvedEntry>(value).map_err(|err| {
            failed(format!(
                "The engine did not return a file or folder: {err}."
            ))
        })?
    } else {
        // Never interpret an answer from another computer as a local path:
        // only the copy that this app made opens.
        if matches!(action, Action::Reveal) {
            return Err(EngineError {
                code: ErrorCode::PermissionDenied,
                message: "Only local files and folders show in the file manager of this computer."
                    .to_owned(),
            });
        }
        let device = current.ok_or_else(|| failed("The window has no engine.".to_owned()))?;
        let engine = engines
            .find(&device)
            .map_or_else(|_| device.clone(), |found| found.name);
        let source = match entry {
            Target::Entry(entry) => Source::Entry {
                worktree: entry.worktree,
                path: entry.path,
            },
            Target::Loose(loose) => Source::Loose { token: loose.token },
        };
        let wanted = Wanted {
            device,
            workspace: views.workspace(window.label()).unwrap_or_default(),
            engine,
            source: source.clone(),
        };
        let copy = copies
            .prepare(&wanted, &EngineReader { router, source })
            .await?;
        let path = copy
            .to_str()
            .ok_or_else(|| failed("The folder of the copies is not UTF-8.".to_owned()))?;
        ResolvedEntry {
            path: path.to_owned(),
            kind: EntryKind::File,
        }
    };
    let opener = SystemOpener { window };
    tauri::async_runtime::spawn_blocking(move || open(&opener, resolved, action))
        .await
        .map_err(|err| failed(err.to_string()))?
}

/// The class of a remote file by its name, for the menu of a terminal link
/// before a read: a program does not open from another computer.
#[tauri::command]
pub(crate) fn remote_file_class(name: String) -> remote_copies::classify::Class {
    remote_copies::classify::classify_name(&name)
}

/// The parts of a remote file, through the engine of the window.
struct EngineReader {
    router: Arc<EngineRouter>,
    source: Source,
}

impl RangeReader for EngineReader {
    async fn read(
        &self,
        offset: u64,
        length: u32,
        revision: Option<String>,
    ) -> Result<FileRange, EngineError> {
        let request = match &self.source {
            Source::Entry { worktree, path } => Request::ReadRange(ReadRange {
                worktree: worktree.clone(),
                path: path.clone(),
                offset,
                length,
                revision,
            }),
            Source::Loose { token } => Request::ReadLoose(ReadLoose {
                token: token.clone(),
                offset,
                length,
                revision,
            }),
        };
        let value = self.router.request(request).await?;
        serde_json::from_value(value)
            .map_err(|err| failed(format!("The engine answered no part of a file: {err}.")))
    }
}

/// The apps of the system that open a file or show it.
trait Opener {
    fn open(&self, path: &Path) -> Result<(), String>;
    fn open_with(&self, path: &Path) -> Result<(), String>;
    fn reveal(&self, path: &Path) -> Result<(), String>;
}

struct SystemOpener {
    window: tauri::Window,
}

impl Opener for SystemOpener {
    fn open(&self, path: &Path) -> Result<(), String> {
        open_path(path, None::<&str>).map_err(|err| err.to_string())
    }

    fn open_with(&self, path: &Path) -> Result<(), String> {
        open_with(&self.window, path)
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

fn open(opener: &impl Opener, entry: ResolvedEntry, action: Action) -> Result<(), EngineError> {
    let path = Path::new(&entry.path);
    let file_only = matches!(action, Action::Open | Action::OpenWith);
    if !path.is_absolute() || (file_only && entry.kind != EntryKind::File) {
        return Err(EngineError {
            code: ErrorCode::InvalidArgument,
            message: format!("Cannot open {} with this action.", entry.path),
        });
    }
    match action {
        Action::Open => opener.open(path),
        Action::OpenWith => opener.open_with(path),
        Action::Reveal => opener.reveal(path),
    }
    .map_err(|err| failed(format!("The system could not open {}: {err}.", entry.path)))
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
            let info = OPENASINFO {
                pcszFile: file.as_ptr(),
                pcszClass: std::ptr::null(),
                oaifInFlags: OAIF_EXEC,
            };
            let result = SHOpenWithDialog(parent as HWND, &info);
            if started >= 0 {
                CoUninitialize();
            }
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

#[cfg(not(windows))]
fn open_with(_window: &tauri::Window, _path: &Path) -> Result<(), String> {
    Err("this system has no chooser in vvorkflow".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    /// The calls of the actions, in place of the apps of the system.
    #[derive(Default)]
    struct Calls(RefCell<Vec<&'static str>>);

    impl Opener for Calls {
        fn open(&self, _path: &Path) -> Result<(), String> {
            self.0.borrow_mut().push("open");
            Ok(())
        }

        fn open_with(&self, _path: &Path) -> Result<(), String> {
            self.0.borrow_mut().push("openWith");
            Ok(())
        }

        fn reveal(&self, _path: &Path) -> Result<(), String> {
            self.0.borrow_mut().push("reveal");
            Ok(())
        }
    }

    fn entry(path: String, kind: EntryKind) -> ResolvedEntry {
        ResolvedEntry { path, kind }
    }

    #[test]
    fn an_app_opens_only_an_absolute_file_path() {
        let calls = Calls::default();
        let folder = std::env::temp_dir().display().to_string();
        for action in [Action::Open, Action::OpenWith] {
            for refused in [
                entry("relative.txt".to_owned(), EntryKind::File),
                entry(folder.clone(), EntryKind::Folder),
            ] {
                assert_eq!(
                    open(&calls, refused, action).unwrap_err().code,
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

    #[test]
    fn a_target_is_an_entry_or_the_token_of_a_loose_file() {
        let entry: Target =
            serde_json::from_value(serde_json::json!({"worktree": "/w", "path": "a.md"})).unwrap();
        assert!(matches!(entry, Target::Entry(_)));
        let loose: Target = serde_json::from_value(serde_json::json!({"token": "t1"})).unwrap();
        assert!(matches!(loose, Target::Loose(_)));
    }
}
