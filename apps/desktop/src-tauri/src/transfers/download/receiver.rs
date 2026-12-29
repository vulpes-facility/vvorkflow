//! Private download stages. File sync, system origin marks, renames and
//! abandoned-stage cleanup never run on the webview or an async worker.

use super::super::{Result, disk, job::Check, stopped};
use crate::remote_copies::provenance::Provenance;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use vvorkflow_engine::transfer::{Destination, Replacement, StagedFile, Staging};
use vvorkflow_protocol::{EngineError, locks};

type Shared = Arc<Mutex<Staging>>;

pub(super) struct Receiver {
    stages: Option<Shared>,
    mark: Arc<dyn Provenance>,
    check: Check,
}

impl Receiver {
    pub async fn new(private: PathBuf, mark: Arc<dyn Provenance>, check: Check) -> Result<Self> {
        let storage = disk(move || {
            std::fs::create_dir_all(&private)
                .map_err(|_| EngineError::failed("Cannot create the private download folder."))?;
            Staging::local(&private)
        })
        .await?;
        Ok(Self {
            stages: Some(Arc::new(Mutex::new(storage))),
            mark,
            check,
        })
    }

    fn stages(&self) -> Shared {
        self.stages.as_ref().expect("live receiver").clone()
    }

    /// The initial identity rename uses the no-replace primitive. Check
    /// access, including the read-back of the Windows DACL, before a read.
    pub async fn begin(&self, parent: Arc<Destination>, size: u64) -> Result<Part> {
        let stages = self.stages();
        let check = self.check.clone();
        disk(move || {
            check.check()?;
            let stage = locks::lock(&stages).begin(&parent, size, 0)?;
            Ok(Part(Some(stage)))
        })
        .await
    }

    pub async fn mkdir(&self, parent: Arc<Destination>, name: String) -> Result<Arc<Destination>> {
        let check = self.check.clone();
        let stages = self.stages();
        disk(move || {
            parent.check_download(&name)?;
            check.check()?;
            let folder = parent.mkdir(&name)?;
            locks::lock(&stages).published(&parent);
            Ok(Arc::new(folder))
        })
        .await
    }

    pub async fn seal(&self, mut part: Part) -> Result<Part> {
        let check = self.check.clone();
        let mark = self.mark.clone();
        disk(move || {
            check.check()?;
            let file = part.0.as_mut().ok_or_else(stopped)?;
            file.seal()?;
            check.check()?;
            file.mark(|path| {
                mark.mark(path).map_err(|reason| {
                    EngineError::failed(format!(
                        "Cannot mark the download as a remote file. {reason}"
                    ))
                })
            })?;
            Ok(part)
        })
        .await
    }

    pub async fn publish(
        &self,
        mut part: Part,
        parent: Arc<Destination>,
        name: String,
        saved: Option<Replacement>,
    ) -> Result<(Part, Result<()>)> {
        let check = self.check.clone();
        let stages = self.stages();
        disk(move || {
            let file = part.0.as_mut().ok_or_else(stopped)?;
            check.check()?;
            let result = match saved.as_ref() {
                Some(approved) => file.replace(&parent, &name, approved),
                None => parent
                    .check_download(&name)
                    .and_then(|()| file.publish(&parent, &name)),
            };
            if result.is_ok() {
                locks::lock(&stages).published(&parent);
            }
            Ok((part, result))
        })
        .await
    }
}

impl Drop for Receiver {
    fn drop(&mut self) {
        if let Some(stages) = self.stages.take() {
            tauri::async_runtime::spawn_blocking(move || drop(stages));
        }
    }
}

pub(super) struct Part(Option<StagedFile>);

impl Part {
    pub async fn write(mut self, offset: u64, bytes: Vec<u8>) -> Result<Self> {
        if bytes.is_empty() {
            return Ok(self);
        }
        disk(move || {
            self.0.as_mut().ok_or_else(stopped)?.write(offset, &bytes)?;
            Ok(self)
        })
        .await
    }
}

impl Drop for Part {
    fn drop(&mut self) {
        if let Some(stage) = self.0.take() {
            tauri::async_runtime::spawn_blocking(move || drop(stage));
        }
    }
}
