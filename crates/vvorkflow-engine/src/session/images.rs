//! One explicit paste into one attached terminal. Stage parts on a worker,
//! and require a second, single-use request before queuing any input.

mod cache;
#[cfg(test)]
mod tests;

use std::io::{BufRead, BufReader, Seek, Write};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tempfile::{NamedTempFile, TempPath};
use vvorkflow_protocol::{
    EngineError, FinishImage, ImagePlatform, ImageStage, MAX_RANGE, StageImage, locks,
};

use super::{ClientId, Sessions, State, Subscription};
use crate::transfer::{IDLE, Publication, decode, token};
pub(super) use cache::Cache;
use cache::storage;

const MAX_IMAGE: u32 = 16 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(180);

impl Sessions {
    /// The host checks the private directory before it starts serving.
    pub fn set_image_cache(&self, folder: PathBuf) -> std::io::Result<()> {
        let _ = self.image_cache.set(Cache::open(folder)?);
        Ok(())
    }
}

/// Separate from the mailbox key and the public terminal ID.
pub(super) struct Pasted {
    prefix: String,
    kept: Mutex<Vec<TempPath>>,
}

impl Default for Pasted {
    fn default() -> Self {
        Self {
            prefix: token(),
            kept: Mutex::default(),
        }
    }
}

impl Pasted {
    pub(super) fn clear(&self) {
        let files = std::mem::take(&mut *locks::lock(&self.kept));
        drop(files);
    }
}

fn changed() -> EngineError {
    EngineError::failed("The terminal or its paste mode changed. Paste the image again.")
}

impl State {
    fn paste_target(&self, client: ClientId) -> Result<(u64, u64), EngineError> {
        if self.ended {
            return Err(changed());
        }
        let queue = self
            .clients
            .iter()
            .find(|q| q.client == client && !q.hidden && q.subscription != Subscription::EndOnly)
            .ok_or_else(changed)?;
        let epoch = self.terminal.paste_epoch().ok_or_else(changed)?;
        Ok((queue.attached_at, epoch))
    }
}

struct Upload {
    session: String,
    target: (u64, u64),
    id: String,
    file: NamedTempFile,
    received: u32,
    total: u32,
    expires: Instant,
    deadline: Instant,
}

fn expired() -> EngineError {
    EngineError::failed("The image paste expired or ended. Paste again.")
}

/// At most two unfinished images per connection. Connection loss drops
/// them. A pasted file moves to the terminal, where reconnects keep it.
#[derive(Default)]
pub struct Uploads(Vec<Upload>);

impl Uploads {
    pub fn deadline(&self) -> Option<Instant> {
        self.0.iter().map(|upload| upload.expires).min()
    }

    pub fn expire(&mut self, now: Instant) {
        self.0.retain(|upload| upload.expires > now);
    }

    pub fn end_session(&mut self, session: &str) {
        self.0.retain(|upload| upload.session != session);
    }

    fn take(&mut self, session: &str, id: &str) -> Result<Upload, EngineError> {
        let index = self
            .0
            .iter()
            .position(|u| u.session == session && u.id == id)
            .ok_or_else(expired)?;
        Ok(self.0.swap_remove(index))
    }

    pub fn stage(
        &mut self,
        sessions: &Sessions,
        client: ClientId,
        part: StageImage,
        gate: &impl Publication,
    ) -> Result<ImageStage, EngineError> {
        let now = Instant::now();
        self.expire(now);
        let session = sessions.get(&part.session)?;
        let target = session.state.lock().paste_target(client)?;
        let mut upload = if let Some(id) = part.upload {
            self.take(&part.session, &id)?
        } else {
            if part.total > MAX_IMAGE || part.total == 0 {
                return Err(EngineError::too_large("Paste a PNG of 16 MiB or less."));
            }
            if part.offset != 0 {
                return Err(EngineError::invalid("Start an image at offset zero."));
            }
            if self.0.len() >= 2 {
                return Err(EngineError::failed(
                    "Two image pastes are in progress. Wait for one to finish.",
                ));
            }
            let cache = sessions.image_cache.get().ok_or_else(|| {
                EngineError::failed(
                    "The engine has no private image cache. Check disk space and permissions.",
                )
            })?;
            Upload {
                file: cache.reserve(&session.images.prefix, part.total)?,
                session: part.session,
                target,
                id: token(),
                received: 0,
                total: part.total,
                expires: now + IDLE,
                deadline: now + TIMEOUT,
            }
        };
        if upload.target != target {
            return Err(changed());
        }
        if upload.received != part.offset || upload.total != part.total || part.data.is_empty() {
            return Err(EngineError::invalid(
                "The image part is empty or out of order.",
            ));
        }
        let bytes = decode(&part.data, MAX_RANGE.min(upload.total - upload.received))?;
        upload.file.write_all(&bytes).map_err(storage)?;
        upload.received += bytes.len() as u32;
        let path = if upload.received == upload.total {
            upload.file.as_file().sync_data().map_err(storage)?;
            validate(&mut upload.file)?;
            Some(
                upload
                    .file
                    .path()
                    .to_str()
                    .ok_or_else(|| EngineError::failed("The image path is not valid Unicode."))?
                    .to_owned(),
            )
        } else {
            None
        };
        let platform = if cfg!(windows) {
            ImagePlatform::Windows
        } else if cfg!(target_os = "macos") {
            ImagePlatform::Macos
        } else {
            ImagePlatform::Linux
        };
        let result = ImageStage {
            upload: upload.id.clone(),
            received: upload.received,
            platform,
            path,
        };
        if !gate.active() || session.state.lock().paste_target(client)? != target {
            return Err(changed());
        }
        let now = Instant::now();
        if now >= upload.deadline {
            return Err(expired());
        }
        upload.expires = upload.deadline.min(now + IDLE);
        self.0.push(upload);
        Ok(result)
    }

    pub fn finish(
        &mut self,
        sessions: &Sessions,
        client: ClientId,
        finish: FinishImage,
        gate: &impl Publication,
    ) -> Result<(), EngineError> {
        self.expire(Instant::now());
        let upload = self.take(&finish.session, &finish.upload)?;
        let Some(text) = finish.text else {
            return Ok(());
        };
        if upload.total != upload.received
            || text.is_empty()
            || text.len() > 32 * 1024
            || text.chars().any(char::is_control)
        {
            return Err(EngineError::invalid(
                "Expected a complete image and a quoted path.",
            ));
        }
        let session = sessions.get(&finish.session)?;
        let path = upload.file.into_temp_path();
        let input = format!("\x1b[200~{text}\x1b[201~");
        // No I/O under the screen lock. A closed or reattached terminal,
        // or a shell that took the place of the program, gets nothing.
        gate.publish(|| {
            let mut state = session.state.lock();
            if state.paste_target(client)? != upload.target || Instant::now() >= upload.expires {
                return Err(changed());
            }
            session.enqueue(input.as_bytes())?;
            locks::lock(&session.images.kept).push(path);
            state.note_active(client);
            Ok(())
        })
    }
}

fn invalid(_: png::DecodingError) -> EngineError {
    EngineError::invalid("The clipboard image is not a valid PNG.")
}

/// Reject broken pixel data too. Read one row at a time, with no full
/// output buffer and no expansion of text chunks or color profiles.
fn validate(file: &mut NamedTempFile) -> Result<(), EngineError> {
    file.rewind().map_err(storage)?;
    let mut input = BufReader::new(file);
    let mut options = png::DecodeOptions::default();
    options.set_ignore_adler32(false);
    options.set_skip_ancillary_crc_failures(false);
    let mut decoder = png::Decoder::new_with_options(&mut input, options);
    decoder.set_limits(png::Limits {
        bytes: 8 * 1024 * 1024,
    });
    decoder.set_ignore_text_chunk(true);
    decoder.set_ignore_iccp_chunk(true);
    let info = decoder.read_header_info().map_err(invalid)?;
    if info.width > 8192 || info.height > 8192 || info.width * info.height > 16_777_216 {
        return Err(EngineError::too_large(
            "Paste an image of at most 8192 pixels per side and 16 megapixels.",
        ));
    }
    let mut reader = decoder.read_info().map_err(invalid)?;
    if reader.info().animation_control.is_some() {
        return Err(EngineError::invalid("Paste a still PNG image."));
    }
    while reader.next_row().map_err(invalid)?.is_some() {}
    reader.finish().map_err(invalid)?;
    if !input.fill_buf().map_err(storage)?.is_empty() {
        return Err(EngineError::invalid("Unexpected data after the PNG image."));
    }
    Ok(())
}
