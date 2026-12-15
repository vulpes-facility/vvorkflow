//! Local Explorer actions. Only the engine resolves a worktree entry.

use std::path::Path;

use tauri::State;
use tauri_plugin_opener::{open_path, reveal_item_in_dir};
use vvorkflow_protocol::{EngineError, EntryKind, ErrorCode, Request, ResolveEntry, ResolvedEntry};

use super::Workbenches;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Action {
    Open,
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
    entry: ResolveEntry,
    action: Action,
) -> Result<(), EngineError> {
    let router = views.router(window.label())?;
    // Never interpret an answer from another computer as a local path.
    if !router.is_local() {
        return Err(EngineError {
            code: ErrorCode::PermissionDenied,
            message: "Only local files and folders can open on this computer.".to_owned(),
        });
    }
    let value = router.request(Request::ResolveEntry(entry)).await?;
    let resolved: ResolvedEntry = serde_json::from_value(value).map_err(|err| {
        failed(format!(
            "The engine did not return a file or folder: {err}."
        ))
    })?;
    tauri::async_runtime::spawn_blocking(move || open(resolved, action))
        .await
        .map_err(|err| failed(err.to_string()))?
}

fn open(entry: ResolvedEntry, action: Action) -> Result<(), EngineError> {
    let path = Path::new(&entry.path);
    if !path.is_absolute() || (matches!(action, Action::Open) && entry.kind != EntryKind::File) {
        return Err(EngineError {
            code: ErrorCode::InvalidArgument,
            message: format!("Cannot open {} with this action.", entry.path),
        });
    }
    match action {
        Action::Open => open_path(path, None::<&str>),
        Action::Reveal => reveal_item_in_dir(path).or_else(|err| match path.parent() {
            Some(parent) if path.exists() => open_path(parent, None::<&str>),
            _ => Err(err),
        }),
    }
    .map_err(|err| failed(format!("The system could not open {}: {err}.", entry.path)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_default_app_requires_an_absolute_file_path() {
        for entry in [
            ResolvedEntry {
                path: "relative.txt".to_owned(),
                kind: EntryKind::File,
            },
            ResolvedEntry {
                path: std::env::temp_dir().display().to_string(),
                kind: EntryKind::Folder,
            },
        ] {
            assert_eq!(
                open(entry, Action::Open).unwrap_err().code,
                ErrorCode::InvalidArgument
            );
        }
    }
}
