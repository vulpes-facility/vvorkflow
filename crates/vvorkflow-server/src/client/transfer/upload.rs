//! Only the native transfer client can send these requests. Check the wire
//! budget again after disk work and after each answer, including in batches.

use base64::{Engine as _, engine::general_purpose::STANDARD};
use tokio::time::Instant;
use vvorkflow_protocol::{
    CreateDirectory, Done, EngineError, ErrorCode, MAX_RANGE, Request, SMALL_BATCH, SMALL_FILE,
    SmallPut, SmallWrite, TransferAbort, TransferBegin, TransferCommit, TransferPutSmall,
    TransferStarted, TransferWrite, TransferWritten,
};

use super::TransferClient;

/// A name probe can overlap a completed upload that awaits a decision.
/// Only this socket can abort either one. An unanswered begin or batch
/// leaves only the folder to report.
#[derive(Default)]
pub(super) struct Uploads {
    pending: Option<String>,
    open: Vec<(TransferAbort, String)>,
}

fn folder(worktree: &str, path: &str) -> String {
    match path.rsplit_once('/') {
        None => worktree.to_owned(),
        Some((parent, _)) => format!("{worktree}/{parent}"),
    }
}

impl TransferClient {
    /// Keep each name until the abort answers, including when the caller
    /// cancels a request during a probe or a small file sent in parts.
    pub async fn discard_uploads(&mut self) -> Vec<(String, String)> {
        let mut issues = Vec::new();
        while let Some((abort, location)) = self.uploads.open.last().cloned() {
            let result = self.issue::<Done>(Request::TransferAbort(abort)).await;
            self.uploads.open.pop();
            if let Err(error) = result {
                let message = if self.is_closed() || error.code == ErrorCode::Unavailable {
                    "The engine did not confirm removal of this incomplete upload.".into()
                } else {
                    error.message
                };
                issues.push((location, message));
            }
        }
        if let Some(folder) = self.uploads.pending.take() {
            issues.push((folder, "Check this folder for an incomplete upload.".into()));
        }
        issues
    }

    fn forget_upload(&mut self, worktree: &str, upload: &str) {
        self.uploads
            .open
            .retain(|(entry, _)| entry.worktree != worktree || entry.upload != upload);
    }

    pub async fn mkdir(&mut self, dir: CreateDirectory) -> Result<Done, EngineError> {
        self.issue(Request::TransferMkdir(dir)).await
    }

    pub async fn begin(&mut self, begin: TransferBegin) -> Result<TransferStarted, EngineError> {
        self.uploads.pending = Some(folder(&begin.worktree, &begin.path));
        let worktree = begin.worktree.clone();
        let result = self
            .issue::<TransferStarted>(Request::TransferBegin(begin))
            .await;
        if result.is_err() && self.is_closed() {
            return result;
        }
        let mut location = self.uploads.pending.take().expect("pending upload");
        let started = result?;
        if let Some(name) = &started.part
            && !matches!(name.as_str(), "" | "." | "..")
            && !name.contains(['/', '\0'])
        {
            location.push('/');
            location.push_str(name);
        }
        self.uploads.open.push((
            TransferAbort {
                worktree,
                upload: started.upload.clone(),
            },
            location,
        ));
        Ok(started)
    }

    pub async fn write(
        &mut self,
        worktree: &str,
        upload: &str,
        mut offset: u64,
        mut bytes: &[u8],
    ) -> Result<(), EngineError> {
        if bytes.is_empty()
            || bytes.len() > MAX_RANGE as usize
            || offset.checked_add(bytes.len() as u64).is_none()
        {
            return Err(EngineError::invalid("Invalid transfer part."));
        }
        while !bytes.is_empty() {
            self.calibrate().await?;
            let (part, rest) = bytes.split_at(bytes.len().min(self.budget() as usize));
            let data = STANDARD.encode(part);
            let encoded = data.len();
            let start = Instant::now();
            self.issue::<Done>(Request::TransferWrite(TransferWrite {
                worktree: worktree.into(),
                upload: upload.into(),
                offset: offset.to_string(),
                data,
            }))
            .await?;
            self.pace.measure(encoded, start.elapsed());
            offset += part.len() as u64;
            bytes = rest;
        }
        Ok(())
    }

    /// An unanswered commit can have succeeded. Never open a new connection
    /// or issue a second commit to resolve that uncertainty.
    pub async fn commit(&mut self, commit: TransferCommit) -> Result<Done, EngineError> {
        let result = self
            .issue::<Done>(Request::TransferCommit(commit.clone()))
            .await;
        if result.is_ok()
            || (!self.is_closed() && !matches!(&result, Err(e) if e.code == ErrorCode::Conflict))
        {
            self.forget_upload(&commit.worktree, &commit.upload);
        }
        result
    }

    pub async fn abort(&mut self, abort: TransferAbort) -> Result<Done, EngineError> {
        let result = self.issue(Request::TransferAbort(abort.clone())).await;
        if result.is_ok() || !self.is_closed() {
            self.forget_upload(&abort.worktree, &abort.upload);
        }
        result
    }

    /// Send one prefix that fits the current budget. The caller records
    /// these answers before asking for the next prefix, so cancellation
    /// or a disconnect cannot erase an earlier acknowledgement.
    pub async fn put_next(
        &mut self,
        worktree: &str,
        files: &[SmallPut],
        publishing: impl FnOnce(usize),
    ) -> Result<TransferWritten, EngineError> {
        if files.is_empty()
            || files.len() > SMALL_BATCH
            || files.iter().map(|v| v.path.len()).sum::<usize>() > 64 * 1024
        {
            return Err(EngineError::invalid(
                "A batch needs 1 to 64 paths of at most 64 KiB together.",
            ));
        }
        self.calibrate().await?;
        let budget = (self.budget() as usize).div_ceil(3) * 4;
        let mut encoded = 0;
        let count = files
            .iter()
            .take_while(|v| {
                // Include escaped names even for a batch of empty files.
                let name = serde_json::to_string(&v.path).expect("a string is valid JSON");
                let bytes = name.len() + v.data.len() + 40;
                if encoded + bytes > budget {
                    return false;
                }
                encoded += bytes;
                true
            })
            .count();
        if count == 0 {
            // A small file can exceed the current budget on a slow link.
            let write = match self.put_one(worktree, &files[0], publishing).await {
                Ok(()) => SmallWrite::Stored,
                Err(error) if self.is_closed() => return Err(error),
                Err(error) => SmallWrite::Failed { error },
            };
            return Ok(TransferWritten {
                writes: vec![write],
            });
        }
        let request = TransferPutSmall {
            worktree: worktree.into(),
            files: files[..count].to_vec(),
        };
        publishing(count);
        let start = Instant::now();
        self.uploads.pending = Some(folder(worktree, &files[0].path));
        let result = self
            .issue::<TransferWritten>(Request::TransferPutSmall(request))
            .await;
        if result.is_ok() || !self.is_closed() {
            self.uploads.pending = None;
        }
        let batch = result?;
        if batch.writes.len() != count {
            return Err(EngineError::failed(
                "The engine sent an incomplete transfer answer.",
            ));
        }
        self.pace.measure(encoded, start.elapsed());
        Ok(batch)
    }

    async fn put_one(
        &mut self,
        tree: &str,
        item: &SmallPut,
        publishing: impl FnOnce(usize),
    ) -> Result<(), EngineError> {
        if item.data.len() > (SMALL_FILE as usize).div_ceil(3) * 4 {
            return Err(EngineError::too_large("The file exceeds 16 KiB."));
        }
        let bytes = STANDARD
            .decode(&item.data)
            .map_err(|_| EngineError::invalid("Invalid Base64 data."))?;
        if bytes.len() > SMALL_FILE as usize {
            return Err(EngineError::too_large("The file exceeds 16 KiB."));
        }
        let TransferStarted { upload, .. } = self
            .begin(TransferBegin {
                worktree: tree.into(),
                path: item.path.clone(),
                size: bytes.len().to_string(),
                execute: item.execute,
            })
            .await?;
        let result = async {
            if !bytes.is_empty() {
                self.write(tree, &upload, 0, &bytes).await?;
            }
            publishing(1);
            self.commit(TransferCommit {
                worktree: tree.into(),
                upload: upload.clone(),
                name: None,
            })
            .await?;
            Ok(())
        }
        .await;
        // The caller keeps the bytes for a new name. A failed discard
        // must still name the part that the receiver could not remove.
        if result.is_err() && !self.is_closed() {
            self.abort(TransferAbort {
                worktree: tree.into(),
                upload,
            })
            .await?;
        }
        result
    }
}
