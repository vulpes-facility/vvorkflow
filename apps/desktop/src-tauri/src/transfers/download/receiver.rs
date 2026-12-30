//! Keep the part's name with the job while a worker writes or marks the
//! file. Cancellation can then discard it without waiting for a scanner.

use super::super::{Result, disk, job::Check, stopped};
use crate::remote_copies::provenance::Provenance;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc::UnboundedSender;
use vvorkflow_engine::transfer::{Destination, DownloadPart, Replacement, StagedFile, Staging};
use vvorkflow_protocol::{EngineError, locks};

type Shared = Arc<Mutex<Staging>>;

pub(super) struct Receiver {
    stages: Option<Shared>,
    mark: Arc<dyn Provenance>,
    check: Check,
    left: UnboundedSender<PathBuf>,
}

impl Receiver {
    pub fn new(mark: Arc<dyn Provenance>, check: Check, left: UnboundedSender<PathBuf>) -> Self {
        Self {
            stages: Some(Shared::default()),
            mark,
            check,
            left,
        }
    }

    fn stages(&self) -> Shared {
        self.stages.as_ref().expect("live receiver").clone()
    }

    pub async fn begin(&self, parent: Arc<Destination>, name: String, size: u64) -> Result<Part> {
        let stages = self.stages();
        let check = self.check.clone();
        let left = self.left.clone();
        disk(move || {
            check.check()?;
            let mut file = locks::lock(&stages).begin(&parent, &name, size, 0)?;
            let cleanup = file.prepare_download()?;
            Ok(Part {
                file: Some(file),
                cleanup: Some(cleanup),
                left,
            })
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
        part.work(move |file| {
            check.check()?;
            file.seal()?;
            check.check()?;
            file.mark(|path| {
                mark.mark(path).map_err(|reason| {
                    EngineError::failed(format!(
                        "Cannot mark the download as a remote file. {reason}"
                    ))
                })
            })
        })
        .await?;
        Ok(part)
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
        let result = part
            .work(move |file| {
                check.check()?;
                match saved.as_ref() {
                    Some(approved) => file.replace(&parent, &name, approved)?,
                    None => {
                        parent.check_download(&name)?;
                        file.publish(&parent, &name)?;
                    }
                }
                locks::lock(&stages).published(&parent);
                Ok(())
            })
            .await;
        if result.is_ok() {
            part.cleanup = None;
        }
        Ok((part, result))
    }
}

impl Drop for Receiver {
    fn drop(&mut self) {
        if let Some(stages) = self.stages.take() {
            tauri::async_runtime::spawn_blocking(move || drop(stages));
        }
    }
}

pub(super) struct Part {
    file: Option<StagedFile>,
    cleanup: Option<DownloadPart>,
    left: UnboundedSender<PathBuf>,
}

impl Part {
    pub fn occupies(&self, name: &str) -> bool {
        self.file
            .as_ref()
            .is_some_and(|file| vvorkflow_engine::names::same(file.name().as_ref(), name.as_ref()))
    }

    async fn work(
        &mut self,
        run: impl FnOnce(&mut StagedFile) -> Result<()> + Send + 'static,
    ) -> Result<()> {
        let mut file = self.file.take().ok_or_else(stopped)?;
        let (file, result) = disk(move || {
            let result = run(&mut file);
            Ok((file, result))
        })
        .await?;
        self.file = Some(file);
        result
    }

    pub async fn write(mut self, offset: u64, bytes: Vec<u8>) -> Result<Self> {
        if !bytes.is_empty() {
            self.work(move |file| file.write(offset, &bytes)).await?;
        }
        Ok(self)
    }
}

impl Drop for Part {
    fn drop(&mut self) {
        if let Some(cleanup) = self.cleanup.take() {
            let left = self.left.clone();
            let file = self.file.take();
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(path) = cleanup.discard() {
                    let _ = left.send(path);
                }
                drop(file);
            });
        }
    }
}
