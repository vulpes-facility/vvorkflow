//! Read an immutable snapshot through the engine, including for remote worktrees.
use base64::Engine as _;
use tauri::{AppHandle, ipc::Response};
use vvorkflow_protocol::{MAX_RANGE, ReadRange};

const LIMIT: u64 = 64 * 1024 * 1024;

#[tauri::command]
pub(crate) async fn read_document(
    app: AppHandle,
    worktree: String,
    path: String,
) -> Result<Response, String> {
    let extension = path
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase())
        .unwrap_or_default();
    if extension != "pdf" {
        return Err("Unsupported document type.".into());
    }
    let mut read = ReadRange {
        worktree,
        path,
        offset: 0,
        length: MAX_RANGE,
        revision: None,
    };
    let mut data = Vec::new();
    loop {
        let part = crate::read_range(&app, read.clone())
            .await
            .map_err(|error| error.message)?;
        if part.size > LIMIT {
            return Err("Document previews are limited to 64 MiB.".into());
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(part.data)
            .map_err(|e| e.to_string())?;
        if bytes.is_empty()
            || bytes.len() > MAX_RANGE as usize
            || read.offset + bytes.len() as u64 > part.size
            || read.revision.as_ref().is_some_and(|r| r != &part.revision)
        {
            return Err("The document is empty or changed during the read.".into());
        }
        data.extend(bytes);
        read.offset = data.len() as u64;
        if read.offset == part.size {
            break;
        }
        read.revision = Some(part.revision);
    }
    Ok(Response::new(data))
}
