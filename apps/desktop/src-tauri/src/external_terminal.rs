//! The terminal apps of this computer, which open a folder of the local
//! engine outside the app (`docs/architecture.md`, "Tools", "External
//! terminal"). The apps and the default app come from the operating system.

use std::path::{Path, PathBuf};

#[cfg_attr(windows, path = "external_terminal/windows.rs")]
#[cfg_attr(target_os = "macos", path = "external_terminal/macos.rs")]
#[cfg_attr(
    all(unix, not(target_os = "macos")),
    path = "external_terminal/linux.rs"
)]
mod platform;
use platform::{Launch, found};

use serde::{Deserialize, Serialize};
use vvorkflow_protocol::{
    EngineError, EntryKind, ErrorCode, Hello, PROTOCOL_VERSION, Request, ResolveEntry,
    ResolvedEntry, Welcome,
};

/// The web UI can name an entry of an open worktree or ask for the projects
/// root. Only the local engine supplies a path to the terminal app.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Folder {
    ProjectsRoot,
    Entry(ResolveEntry),
}

impl Folder {
    pub async fn resolve<F: Future<Output = Result<serde_json::Value, EngineError>>>(
        self,
        send: impl FnOnce(Request) -> F,
    ) -> Result<PathBuf, EngineError> {
        let invalid = |err| EngineError {
            code: ErrorCode::FailedPrecondition,
            message: format!("The engine did not return a folder: {err}."),
        };
        match self {
            Self::ProjectsRoot => {
                let value = send(Request::Hello(Hello {
                    protocol: PROTOCOL_VERSION,
                }))
                .await?;
                let welcome: Welcome = serde_json::from_value(value).map_err(invalid)?;
                Ok(welcome.root.into())
            }
            Self::Entry(entry) => {
                let value = send(Request::ResolveEntry(entry)).await?;
                let target: ResolvedEntry = serde_json::from_value(value).map_err(invalid)?;
                if target.kind != EntryKind::Folder {
                    return Err(not_folder(Path::new(&target.path)));
                }
                Ok(target.path.into())
            }
        }
    }
}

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

fn not_folder(folder: &Path) -> EngineError {
    EngineError {
        code: ErrorCode::InvalidArgument,
        message: format!(
            "{} is not a folder.",
            vvorkflow_engine::paths::external(folder).display()
        ),
    }
}

/// Opens `folder` in the app with the id `wanted`, or in the default app of
/// the operating system when the computer does not have that app or
/// `wanted` is none.
///
/// Refuses a path that is not a folder (`invalidArgument`), and fails when
/// no app is there to open it, or the app does not start
/// (`failedPrecondition`).
pub fn open(wanted: Option<&str>, folder: &Path) -> Result<(), EngineError> {
    if !folder.is_absolute() {
        return Err(not_folder(folder));
    }
    let folder = vvorkflow_engine::RealPath::resolve(folder)
        .ok()
        .filter(|real| real.as_path().is_dir())
        .ok_or_else(|| not_folder(folder))?;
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

    #[tokio::test]
    async fn only_the_projects_root_or_a_folder_of_an_open_worktree_reaches_the_launcher() {
        use serde_json::json;
        use vvorkflow_engine::{Engine, RealPath};
        use vvorkflow_protocol::OpenFolder;

        let projects = tempfile::tempdir().unwrap();
        let opened = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let child = opened.path().join("a folder");
        std::fs::create_dir(&child).unwrap();
        std::fs::write(opened.path().join("file"), "text").unwrap();
        let engine = Engine::new(projects.path()).unwrap();
        let repository = engine
            .open_folder(OpenFolder {
                path: opened.path().to_str().unwrap().into(),
                ..Default::default()
            })
            .unwrap();
        let tree = &repository.worktrees[0].path;
        let send = |request| {
            std::future::ready(
                engine
                    .handle(request)
                    .map(|answer| serde_json::to_value(answer).unwrap()),
            )
        };
        let entry = |worktree: &str, path: &str| {
            serde_json::from_value::<Folder>(json!({"entry": {"worktree": worktree, "path": path}}))
                .unwrap()
        };
        let root: Folder = serde_json::from_value(json!("projectsRoot")).unwrap();
        assert_eq!(root.resolve(send).await.unwrap(), projects.path());
        assert_eq!(
            entry(tree, "").resolve(send).await.unwrap(),
            Path::new(tree)
        );
        assert_eq!(
            entry(tree, "a folder").resolve(send).await.unwrap(),
            RealPath::resolve(child).unwrap().as_path()
        );
        let outside = RealPath::resolve(other.path()).unwrap();
        assert!(serde_json::from_value::<Folder>(json!(outside.as_str())).is_err());
        for refused in [
            entry(outside.as_str(), ""),
            entry(tree, outside.as_str()),
            entry(tree, ".."),
            entry(tree, ".git"),
            entry(tree, "file"),
        ] {
            assert!(refused.resolve(send).await.is_err());
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(other.path(), opened.path().join("link")).unwrap();
            assert!(entry(tree, "link").resolve(send).await.is_err());
        }
    }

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
