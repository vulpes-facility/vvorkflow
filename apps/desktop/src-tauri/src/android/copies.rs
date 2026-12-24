//! Only a PC entry goes into the copy cache. The WebView never selects an
//! Android path, MIME type, viewer or permission.
use crate::pc_transfers::Transfers;
use crate::remote_copies::{RemoteCopies, Wanted};
use std::sync::Arc;
use tauri::State;
use vvorkflow_protocol::CopySource;

use super::{Computers, Network};

#[derive(serde::Deserialize)]
pub(super) struct Target {
    id: String,
    workspace: String,
    worktree: String,
    path: String,
}

impl Target {
    fn wanted(self) -> Wanted {
        Wanted {
            device: self.id,
            workspace: self.workspace,
            source: CopySource::Entry {
                worktree: self.worktree,
                path: self.path,
            },
        }
    }
}

#[tauri::command]
pub(super) fn pc_cancel_copy(transfers: State<'_, Transfers>, attempt: String) {
    transfers.stop(&attempt);
}

#[tauri::command]
pub(super) async fn pc_check_copy(
    copies: State<'_, RemoteCopies>,
    pcs: State<'_, Computers>,
    target: Target,
) -> Result<(), String> {
    let client = pcs.copy_client(&target.id)?;
    let probe = copies
        .probe(&client, &target.wanted().source)
        .await
        .map_err(|e| e.message)?;
    if let Some(error) = probe.refusal {
        return Err(error.message);
    }
    Ok(())
}

#[tauri::command]
pub(super) async fn pc_open_copy(
    copies: State<'_, RemoteCopies>,
    pcs: State<'_, Computers>,
    network: State<'_, Network>,
    transfers: State<'_, Transfers>,
    target: Target,
    attempt: String,
) -> Result<(), String> {
    let client = pcs.copy_client(&target.id)?;
    let wanted = target.wanted();
    let copy = transfers
        .run(attempt, async {
            copies.copy(&client, &wanted).await.map_err(|e| e.message)
        })
        .await?;
    if !Arc::ptr_eq(&client, &pcs.copy_client(&wanted.device)?) {
        return Err("The PC connection changed.".into());
    }
    network
        .0
        .run_mobile_plugin_async::<()>(
            "openCopy",
            serde_json::json!({ "path":copy.path, "mime":copy.mime }),
        )
        .await
        .map_err(|e| e.to_string())
}
