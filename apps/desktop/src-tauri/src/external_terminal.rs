//! The terminal apps of this computer, which open a folder of the local
//! engine outside the app (`docs/architecture.md`, "Tools", "External
//! terminal"). The apps and the default app come from the operating system.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;
use vvorkflow_protocol::{EngineError, ErrorCode};

/// A terminal app of this computer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalTerminal {
    /// The id that the operating system gives the app, which the setting
    /// keeps: a bundle id on macOS, and a desktop file on Linux.
    pub id: String,
    /// The name that the Settings tab shows.
    pub name: String,
    /// Whether the operating system names this app as its terminal. At most
    /// one app is the default.
    pub default: bool,
}

/// An app, and the way to start it with a folder.
struct Found {
    terminal: ExternalTerminal,
    launch: Launch,
}

enum Launch {
    /// `open -b <bundle id> <folder>`: macOS gives the folder to the app.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    Bundle(String),
    /// A program that starts in the folder, as its working folder.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    Program {
        program: PathBuf,
        arguments: Vec<String>,
        /// Whether the program needs a console of its own, which Windows
        /// shows in its default terminal app.
        console: bool,
    },
}

/// The terminal apps of this computer, read now.
pub fn installed() -> Vec<ExternalTerminal> {
    found().into_iter().map(|found| found.terminal).collect()
}

/// Opens `folder` in the app with the id `wanted`, or in the default app of
/// the operating system when the computer does not have that app or
/// `wanted` is none.
///
/// Refuses a path that is not a folder (`invalidArgument`), and fails when
/// no app is there to open it, or the app does not start
/// (`failedPrecondition`).
pub fn open(wanted: Option<&str>, folder: &Path) -> Result<(), EngineError> {
    if !folder.is_absolute() || !folder.is_dir() {
        return Err(EngineError {
            code: ErrorCode::InvalidArgument,
            message: format!("{} is not a folder.", folder.display()),
        });
    }
    let mut apps = found();
    let at = wanted
        .and_then(|id| apps.iter().position(|found| found.terminal.id == id))
        .or_else(|| apps.iter().position(|found| found.terminal.default))
        .ok_or_else(|| EngineError {
            code: ErrorCode::FailedPrecondition,
            message: "The operating system names no terminal app: pick one in the settings."
                .to_owned(),
        })?;
    let app = apps.swap_remove(at);
    let failed = |error: std::io::Error| EngineError {
        code: ErrorCode::FailedPrecondition,
        message: format!("{} does not start: {error}.", app.terminal.name),
    };
    let mut command = match &app.launch {
        Launch::Bundle(id) => {
            let mut command = Command::new("/usr/bin/open");
            command.arg("-b").arg(id).arg(folder);
            command
        }
        Launch::Program {
            program,
            arguments,
            console,
        } => {
            let mut command = Command::new(program);
            command.args(arguments).current_dir(folder);
            new_console(&mut command, *console);
            command
        }
    };
    let mut child = command.spawn().map_err(failed)?;
    // The app runs on its own; this thread only collects its exit.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(windows)]
fn new_console(command: &mut Command, console: bool) {
    use std::os::windows::process::CommandExt;
    /// `CREATE_NEW_CONSOLE` of the Windows API.
    const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
    if console {
        command.creation_flags(CREATE_NEW_CONSOLE);
    }
}

#[cfg(not(windows))]
fn new_console(_command: &mut Command, _console: bool) {}

/// macOS: the apps that Launch Services names to run a program
/// (`public.unix-executable` in the shell role), and its default one, which
/// the user picks, for example with the default terminal setting of iTerm2.
#[cfg(target_os = "macos")]
fn found() -> Vec<Found> {
    let (ids, default) = launch_services::shell_handlers();
    ids.into_iter()
        .filter_map(|id| {
            let path = launch_services::application(&id)?;
            let name = path.file_stem()?.to_string_lossy().into_owned();
            Some(Found {
                terminal: ExternalTerminal {
                    default: default.as_deref() == Some(id.as_str()),
                    id: id.clone(),
                    name,
                },
                launch: Launch::Bundle(id),
            })
        })
        .collect()
}

#[cfg(target_os = "macos")]
mod launch_services {
    use std::path::PathBuf;

    use core_foundation::array::{CFArray, CFArrayRef};
    use core_foundation::base::TCFType;
    use core_foundation::error::CFErrorRef;
    use core_foundation::string::{CFString, CFStringRef};
    use core_foundation::url::CFURL;

    /// `kLSRolesShell`: the role of an app that runs a program in a
    /// terminal.
    const ROLE_SHELL: u32 = 0x0000_0008;

    #[link(name = "CoreServices", kind = "framework")]
    unsafe extern "C" {
        fn LSCopyAllRoleHandlersForContentType(content: CFStringRef, role: u32) -> CFArrayRef;
        fn LSCopyDefaultRoleHandlerForContentType(content: CFStringRef, role: u32) -> CFStringRef;
        fn LSCopyApplicationURLsForBundleIdentifier(
            bundle: CFStringRef,
            error: *mut CFErrorRef,
        ) -> CFArrayRef;
    }

    /// The bundle ids of the apps that run a program, and the id of the
    /// default one.
    pub fn shell_handlers() -> (Vec<String>, Option<String>) {
        let content = CFString::new("public.unix-executable");
        // SAFETY: `content` is a live string; each function returns an
        // object that the caller owns, or null.
        let all = unsafe {
            LSCopyAllRoleHandlersForContentType(content.as_concrete_TypeRef(), ROLE_SHELL)
        };
        let ids = if all.is_null() {
            Vec::new()
        } else {
            // SAFETY: `all` is an owned array of strings.
            let all: CFArray<CFString> = unsafe { CFArray::wrap_under_create_rule(all) };
            all.iter().map(|id| id.to_string()).collect()
        };
        // SAFETY: as above.
        let default = unsafe {
            LSCopyDefaultRoleHandlerForContentType(content.as_concrete_TypeRef(), ROLE_SHELL)
        };
        // SAFETY: `default` is an owned string.
        let default = (!default.is_null())
            .then(|| unsafe { CFString::wrap_under_create_rule(default) }.to_string());
        (ids, default)
    }

    /// The path of the app with this bundle id, as Launch Services knows it.
    pub fn application(id: &str) -> Option<PathBuf> {
        let id = CFString::new(id);
        // SAFETY: `id` is a live string, and a null error pointer asks for
        // no error object. The array is owned, or null.
        let urls = unsafe {
            LSCopyApplicationURLsForBundleIdentifier(id.as_concrete_TypeRef(), std::ptr::null_mut())
        };
        if urls.is_null() {
            return None;
        }
        // SAFETY: `urls` is an owned array of URLs.
        let urls: CFArray<CFURL> = unsafe { CFArray::wrap_under_create_rule(urls) };
        urls.iter().next().and_then(|url| url.to_path())
    }
}

/// Windows: a new console, which Windows shows in its default terminal app,
/// with the command interpreter that `%COMSPEC%` names.
#[cfg(windows)]
fn found() -> Vec<Found> {
    std::env::var_os("COMSPEC")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .filter(|program| program.is_file())
        .map(|program| Found {
            terminal: ExternalTerminal {
                id: "windows".to_owned(),
                name: "Default terminal of Windows".to_owned(),
                default: true,
            },
            launch: Launch::Program {
                program,
                arguments: Vec::new(),
                console: true,
            },
        })
        .into_iter()
        .collect()
}

/// Linux: the desktop files of the terminal emulators (category
/// `TerminalEmulator`) in the data folders of the XDG Base Directory
/// Specification. The default app is the one that `x-terminal-emulator`
/// leads to, where the system has that alternative.
#[cfg(all(unix, not(target_os = "macos")))]
fn found() -> Vec<Found> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let data_home = std::env::var_os("XDG_DATA_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| home.map(|home| home.join(".local/share")));
    let data_dirs = std::env::var("XDG_DATA_DIRS")
        .ok()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "/usr/local/share:/usr/share".to_owned());
    let folders = data_home
        .into_iter()
        .chain(data_dirs.split(':').map(PathBuf::from))
        .map(|folder| folder.join("applications"));
    let default = in_path("x-terminal-emulator").and_then(|path| std::fs::canonicalize(path).ok());
    let mut seen: Vec<String> = Vec::new();
    let mut found = Vec::new();
    for folder in folders {
        let Ok(entries) = std::fs::read_dir(&folder) else {
            continue;
        };
        let mut files: Vec<PathBuf> = entries.flatten().map(|entry| entry.path()).collect();
        files.sort();
        for file in files {
            let Some(id) = file
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
            else {
                continue;
            };
            // A file of an earlier folder hides the file of the same name.
            if !id.ends_with(".desktop") || seen.contains(&id) {
                continue;
            }
            seen.push(id.clone());
            let Some(entry) = std::fs::read_to_string(&file)
                .ok()
                .and_then(|text| desktop_entry(&text))
            else {
                continue;
            };
            let Some(program) = in_path(&entry.program).or_else(|| {
                Some(PathBuf::from(&entry.program))
                    .filter(|path| path.is_absolute() && path.is_file())
            }) else {
                continue;
            };
            let is_default = default.is_some() && std::fs::canonicalize(&program).ok() == default;
            found.push(Found {
                terminal: ExternalTerminal {
                    id,
                    name: entry.name,
                    default: is_default,
                },
                launch: Launch::Program {
                    program,
                    arguments: entry.arguments,
                    console: false,
                },
            });
        }
    }
    found
}

/// The parts of a desktop file of a terminal emulator that start it.
#[cfg_attr(any(windows, target_os = "macos"), allow(dead_code))]
#[derive(Debug, PartialEq, Eq)]
struct DesktopEntry {
    name: String,
    program: String,
    arguments: Vec<String>,
}

/// Reads the `[Desktop Entry]` group of a desktop file: an application in
/// the category `TerminalEmulator` that shows. The field codes of `Exec`,
/// such as `%U`, go away, because the app opens no file.
#[cfg_attr(any(windows, target_os = "macos"), allow(dead_code))]
fn desktop_entry(text: &str) -> Option<DesktopEntry> {
    let mut group = false;
    let mut name = None;
    let mut exec = None;
    let mut terminal = false;
    let mut application = false;
    let mut hidden = false;
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') {
            group = line == "[Desktop Entry]";
            continue;
        }
        if !group {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        match key.trim() {
            "Name" => name = Some(value.trim().to_owned()),
            "Exec" => exec = Some(value.trim().to_owned()),
            "Type" => application = value.trim() == "Application",
            "Categories" => {
                terminal = value
                    .split(';')
                    .any(|category| category == "TerminalEmulator")
            }
            "NoDisplay" | "Hidden" => hidden |= value.trim() == "true",
            _ => {}
        }
    }
    if !(application && terminal) || hidden {
        return None;
    }
    let mut words = exec?
        .split_whitespace()
        .filter(|word| !(word.len() == 2 && word.starts_with('%')))
        .map(|word| word.trim_matches('"').to_owned())
        .collect::<Vec<_>>()
        .into_iter();
    let program = words.next()?;
    Some(DesktopEntry {
        name: name?,
        program,
        arguments: words.collect(),
    })
}

/// The first file with this name in the folders of `PATH`.
#[cfg_attr(any(windows, target_os = "macos"), allow(dead_code))]
fn in_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|folder| folder.join(name))
        .find(|candidate| candidate.is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_that_is_not_a_folder_is_refused_before_any_app_starts() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("notes.txt");
        std::fs::write(&file, "x").unwrap();
        for path in [file.as_path(), Path::new("relative/folder")] {
            let refused = open(Some("no-such-app"), path).unwrap_err();
            assert_eq!(refused.code, ErrorCode::InvalidArgument);
        }
    }

    #[test]
    fn each_app_has_one_id_and_at_most_one_app_is_the_default() {
        let apps = installed();
        let mut ids: Vec<&str> = apps.iter().map(|app| app.id.as_str()).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), apps.len());
        assert!(apps.iter().filter(|app| app.default).count() <= 1);
    }

    #[test]
    fn a_desktop_file_of_a_terminal_emulator_gives_its_program_without_field_codes() {
        let text = "[Desktop Entry]\nType=Application\nName=Console\nExec=kgx --new-window %U\nCategories=GNOME;GTK;System;TerminalEmulator;\n\n[Desktop Action new-window]\nName=New Window\nExec=kgx --tab\n";
        assert_eq!(
            desktop_entry(text),
            Some(DesktopEntry {
                name: "Console".to_owned(),
                program: "kgx".to_owned(),
                arguments: vec!["--new-window".to_owned()],
            })
        );
        let editor = "[Desktop Entry]\nType=Application\nName=Text\nExec=gedit %U\nCategories=Utility;TextEditor;\n";
        assert_eq!(desktop_entry(editor), None);
        let hidden = "[Desktop Entry]\nType=Application\nName=X\nExec=x\nCategories=TerminalEmulator;\nNoDisplay=true\n";
        assert_eq!(desktop_entry(hidden), None);
    }
}
