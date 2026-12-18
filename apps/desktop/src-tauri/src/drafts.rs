//! A remote workbench keeps its own tabs and unsaved edits. It can close
//! offline or with read-only access without writing to the PC's workspace.
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{io::Write, path::PathBuf};
use vvorkflow_protocol::{EngineError, ErrorCode, Request, SaveWorkspaceState};

pub struct Drafts {
    folder: PathBuf,
    device: String,
}

fn failed(error: impl std::fmt::Display) -> EngineError {
    EngineError {
        code: ErrorCode::FailedPrecondition,
        message: format!("Cannot use the local workspace backup. {error}"),
    }
}

impl Drafts {
    pub fn new(folder: PathBuf, device: String) -> Self {
        Self { folder, device }
    }

    fn path(&self, key: &str) -> PathBuf {
        let digest = Sha256::new()
            .chain_update(self.device.as_bytes())
            .chain_update([0])
            .chain_update(key.as_bytes())
            .finalize();
        self.folder.join(format!("{digest:x}.json"))
    }

    fn save(&self, backup: SaveWorkspaceState) -> Result<Value, EngineError> {
        let bytes = serde_json::to_vec(&backup).map_err(failed)?;
        if bytes.len() > 16 * 1024 * 1024 {
            return Err(EngineError {
                code: ErrorCode::TooLarge,
                message: "Workspace backup exceeds 16 MiB.".into(),
            });
        }
        std::fs::create_dir_all(&self.folder).map_err(failed)?;
        let mut temp = tempfile::NamedTempFile::new_in(&self.folder).map_err(failed)?;
        temp.write_all(&bytes).map_err(failed)?;
        temp.as_file().sync_all().map_err(failed)?;
        temp.persist(self.path(&backup.key)).map_err(failed)?;
        Ok(serde_json::json!({}))
    }

    fn restore(&self, mut workspace: Value) -> Result<Value, EngineError> {
        let key = workspace["key"]
            .as_str()
            .ok_or_else(|| failed("Missing workspace key."))?;
        workspace["state"] = match std::fs::read(self.path(key)) {
            Ok(bytes) => {
                let saved: SaveWorkspaceState = serde_json::from_slice(&bytes).map_err(failed)?;
                if saved.key != key {
                    return Err(failed("The workspace key changed."));
                }
                saved.state
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Value::Null,
            Err(e) => return Err(failed(e)),
        };
        Ok(workspace)
    }

    pub async fn request<F: Future<Output = Result<Value, EngineError>>>(
        self,
        request: Request,
        send: impl FnOnce(Request) -> F,
    ) -> Result<Value, EngineError> {
        match request {
            Request::SaveWorkspaceState(save) => {
                tokio::task::spawn_blocking(move || self.save(save))
                    .await
                    .map_err(failed)?
            }
            Request::OpenWorkspace(ref open) if open.watch == Some(true) => send(request).await,
            Request::OpenWorkspace(_) | Request::WriteWorkspace(_) => {
                let workspace = send(request).await?;
                tokio::task::spawn_blocking(move || self.restore(workspace))
                    .await
                    .map_err(failed)?
            }
            _ => send(request).await,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[tokio::test]
    async fn offline_drafts_do_not_overwrite_the_host_or_another_device() {
        let temp = tempfile::tempdir().unwrap();
        let store = |device: &str| Drafts::new(temp.path().to_owned(), device.into());
        let key = "/remote/../project";
        let workspace = json!({"key":key,"state":"PC tabs"});
        let request = Request::SaveWorkspaceState(SaveWorkspaceState {
            key: key.into(),
            state: json!("draft"),
        });
        store("a")
            .request(request, |_| async { panic!("draft sent to host") })
            .await
            .unwrap();
        assert_eq!(
            store("a").restore(workspace.clone()).unwrap()["state"],
            "draft"
        );
        assert_eq!(
            store("b").restore(workspace.clone()).unwrap()["state"],
            Value::Null
        );
        assert_eq!(
            store("a").restore(json!({"key":"other"})).unwrap()["state"],
            Value::Null
        );
        std::fs::write(store("a").path(key), "damaged").unwrap();
        assert!(store("a").restore(workspace).is_err());
    }
}
