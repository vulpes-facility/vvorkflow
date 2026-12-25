//! The terminal apps of this computer, which open a folder of the local
//! engine outside the app (`docs/architecture.md`, "Tools", "External
//! terminal"). The apps and the default app come from the operating system.

use std::path::Path;

#[cfg_attr(windows, path = "external_terminal/windows.rs")]
#[cfg_attr(target_os = "macos", path = "external_terminal/macos.rs")]
#[cfg_attr(
    all(unix, not(target_os = "macos")),
    path = "external_terminal/linux.rs"
)]
mod platform;
use platform::{Launch, found};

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
    let not_folder = || EngineError {
        code: ErrorCode::InvalidArgument,
        message: format!(
            "{} is not a folder.",
            vvorkflow_engine::paths::external(folder).display()
        ),
    };
    if !folder.is_absolute() {
        return Err(not_folder());
    }
    let folder = vvorkflow_engine::RealPath::resolve(folder)
        .ok()
        .filter(|real| real.as_path().is_dir())
        .ok_or_else(not_folder)?;
    // Another app gets the folder in the form of a shell, or none: a shell
    // that starts in a `\\?\` folder, such as `cmd.exe`, starts elsewhere.
    let shell =
        vvorkflow_engine::paths::for_shell(folder.as_path()).map_err(|limit| EngineError {
            code: ErrorCode::InvalidArgument,
            message: format!("Cannot open a terminal in {}: {limit}.", folder.as_str()),
        })?;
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
    let mut child = app.launch.command(&shell).spawn().map_err(failed)?;
    // The app runs on its own; this thread only collects its exit.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    // A folder whose plain form passes MAX_PATH: cmd.exe would start in the
    // Windows folder, so no app starts.
    #[cfg(windows)]
    #[test]
    fn a_folder_with_no_plain_form_is_refused_before_any_app_starts() {
        let base = tempfile::tempdir().unwrap();
        let folder = base.path().join("a".repeat(200)).join("b".repeat(60));
        std::fs::create_dir_all(&folder).unwrap();
        let error = open(None, &folder).unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidArgument);
        assert!(
            error.message.contains("Cannot open a terminal in"),
            "{}",
            error.message
        );
    }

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
}
