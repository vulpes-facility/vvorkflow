//! Copies of the files of an engine on another computer, which an app of
//! this computer opens (`docs/architecture/files.md`, "Copies of remote
//! files"): on the desktop from the menu of a terminal link, and on Android
//! from its sheet. The app reads a copy only through the engine, by the
//! parts of `file.readCopyRange`, so it learns no path that the engine did
//! not give it. Each launch, also of a copy that the app has, checks the
//! remote file, the copy and its class again. Only the mark of origin
//! (`provenance`) and the openers are of each system.

pub(crate) mod classify;
pub(crate) mod mime;
pub(crate) mod names;
pub(crate) mod provenance;

use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use base64::Engine as _;
use sha2::{Digest, Sha256};
use vvorkflow_protocol::{
    CopyRange, CopySource, EngineError, ErrorCode, MAX_RANGE, ReadCopyRange, Request,
};
use vvorkflow_server::EngineClient;

use self::classify::{Class, PROGRAMS, classify};
use self::provenance::Provenance;

/// The first bytes that a probe reads, which tell a program.
const HEAD: u32 = 64;

/// Reads the parts of one remote file.
pub(crate) trait RangeReader: Sync {
    /// At most `length` bytes from `offset`, with what a copy checks. A file
    /// that is not at `revision` gives `conflict`.
    fn read(
        &self,
        offset: u64,
        length: u32,
        revision: Option<String>,
    ) -> impl Future<Output = Result<CopyRange, EngineError>> + Send;
}

/// The parts of a remote file through a client of its engine.
struct EngineReader<'a> {
    client: &'a EngineClient,
    source: &'a CopySource,
}

impl RangeReader for EngineReader<'_> {
    async fn read(
        &self,
        offset: u64,
        length: u32,
        revision: Option<String>,
    ) -> Result<CopyRange, EngineError> {
        let request = Request::ReadCopyRange(ReadCopyRange {
            source: self.source.clone(),
            offset,
            length,
            revision,
        });
        let value = self.client.request(request).await?;
        serde_json::from_value(value).map_err(|error| {
            refused(
                ErrorCode::FailedPrecondition,
                format!("The engine answered no part of a file: {error}."),
            )
        })
    }
}

/// The time of the copies.
pub(crate) trait Clock: Send + Sync {
    fn now(&self) -> Instant;
}

pub(crate) struct SystemClock;

impl Clock for SystemClock {
    fn now(&self) -> Instant {
        Instant::now()
    }
}

/// The limits of the copies.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Limits {
    /// The largest remote file that gets a copy.
    pub(crate) file: u64,
    /// The largest sum of the copies and the downloads.
    pub(crate) total: u64,
    /// The time after its download that a copy opens again.
    pub(crate) expiry: Duration,
}

impl Limits {
    pub(crate) const DEFAULT: Limits = Limits {
        file: 256 << 20,
        total: 1 << 30,
        expiry: Duration::from_secs(24 * 60 * 60),
    };
}

/// The remote file that a window or the Android sheet opens.
pub(crate) struct Wanted {
    /// The id of the engine: a remote engine of the desktop, or a PC.
    pub(crate) device: String,
    /// The key of the workspace.
    pub(crate) workspace: String,
    pub(crate) source: CopySource,
}

/// What a probe of a remote file found, before a download.
#[derive(Clone, Debug)]
pub(crate) struct Probe {
    /// The original name of the file, as the engine found it.
    pub(crate) name: String,
    pub(crate) size: u64,
    pub(crate) class: Class,
    /// Why the file does not open here: a program, a name whose extension a
    /// copy cannot keep, or a file over the limit.
    pub(crate) refusal: Option<EngineError>,
    pub(crate) revision: String,
    /// The execute bit of Unix, or none on a system with no such bit.
    pub(crate) executable: Option<bool>,
    /// The generation of the connection to the engine.
    pub(crate) generation: String,
}

impl Probe {
    /// NSWorkspace can list handlers by the name alone. Keep an empty file
    /// with the name of the copy only for that lookup, outside the cache.
    #[cfg(target_os = "macos")]
    pub(crate) fn with_empty_file<T>(
        self,
        inspect: impl FnOnce(&Path) -> Result<T, EngineError>,
    ) -> Result<T, EngineError> {
        if let Some(error) = self.refusal {
            return Err(error);
        }
        let name = names::copy_name(&self.name)
            .map_err(|reason| refused(ErrorCode::InvalidArgument, reason))?;
        let failed =
            |error: std::io::Error| refused(ErrorCode::FailedPrecondition, error.to_string());
        let folder = private_folder(&std::env::temp_dir()).map_err(failed)?;
        let path = folder.path().join(name);
        new_file(&path).map_err(failed)?;
        inspect(&path)
    }

    /// Whether `later` found the same remote file: its name, revision, size,
    /// execute bit and class, on the same connection.
    fn same(&self, later: &Probe) -> bool {
        self.name == later.name
            && self.revision == later.revision
            && self.size == later.size
            && self.executable == later.executable
            && self.class == later.class
            && self.generation == later.generation
    }
}

/// A checked copy, for an app of this computer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Copied {
    pub(crate) path: PathBuf,
    pub(crate) mime: &'static str,
}

/// One state of one remote file on one connection. A token of a loose file
/// holds only on its connection, so a loose file is its name, and its
/// revision, which tells the file of the engine computer and its time of
/// change. A new connection, as after a change of what the engine shares,
/// is a new generation.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Identity {
    device: String,
    workspace: String,
    place: Place,
    revision: String,
    generation: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum Place {
    Entry { worktree: String, path: String },
    Loose { name: String },
}

/// A copy that the app made.
struct Copy {
    identity: Identity,
    /// The original name of the remote file.
    name: String,
    file: PathBuf,
    /// The private folder of the copy, which only the copy is in.
    folder: PathBuf,
    size: u64,
    /// The time of change of the copy after its download and its mark.
    modified: SystemTime,
    class: Class,
    /// The removals of the engine at the start of the download.
    removals: u64,
    created: Instant,
    used: Instant,
    /// The app could not delete it, as when an app has it open on Windows:
    /// it never opens again, and the app tries again to delete it.
    stale: bool,
}

#[derive(Default)]
struct State {
    copies: Vec<Copy>,
    /// The bytes of the downloads that run.
    reserved: u64,
    /// The count of the removals of each engine.
    removals: HashMap<String, u64>,
}

impl State {
    fn used(&self) -> u64 {
        self.reserved + self.copies.iter().map(|copy| copy.size).sum::<u64>()
    }

    fn removals(&self, device: &str) -> u64 {
        self.removals.get(device).copied().unwrap_or(0)
    }

    /// Deletes the copies that `gone` selects. A copy that does not go stays
    /// stale, and still counts.
    fn remove(&mut self, gone: impl Fn(&Copy) -> bool) {
        self.copies.retain_mut(|copy| {
            if !gone(copy) {
                return true;
            }
            match std::fs::remove_dir_all(&copy.folder) {
                Ok(()) => false,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
                Err(_) => {
                    copy.stale = true;
                    true
                }
            }
        });
    }
}

fn refused(code: ErrorCode, message: impl Into<String>) -> EngineError {
    EngineError {
        code,
        message: message.into(),
    }
}

/// Why one attempt of a copy stopped.
enum Failure {
    /// The remote file changed: one more attempt reads it again.
    Changed,
    Refused(EngineError),
}

impl From<EngineError> for Failure {
    fn from(error: EngineError) -> Self {
        if error.code == ErrorCode::Conflict {
            Failure::Changed
        } else {
            Failure::Refused(error)
        }
    }
}

fn lock(state: &Mutex<State>) -> MutexGuard<'_, State> {
    state.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The bytes that a download holds of the total, until its copy counts in
/// their place, or it stops.
struct Reservation {
    state: Arc<Mutex<State>>,
    size: u64,
}

impl Reservation {
    /// The copy of the download counts in place of the reservation.
    fn counted(&mut self, state: &mut State) {
        state.reserved -= self.size;
        self.size = 0;
    }
}

impl Drop for Reservation {
    fn drop(&mut self) {
        if self.size > 0 {
            lock(&self.state).reserved -= self.size;
        }
    }
}

/// The class of a remote file by what a probe read, with the reason that it
/// does not open here, if it does not.
fn judge(part: &CopyRange, head: &[u8], limits: &Limits) -> (Class, Option<EngineError>) {
    let class = classify(&part.name, head, part.executable, false);
    let refusal = if class == Class::Executable {
        Some(refused(ErrorCode::PermissionDenied, format!("{PROGRAMS}.")))
    } else if let Err(reason) = names::copy_name(&part.name) {
        Some(refused(ErrorCode::InvalidArgument, reason))
    } else if part.size > limits.file {
        Some(refused(
            ErrorCode::TooLarge,
            format!(
                "A file from another computer opens here only up to {} MiB.",
                limits.file >> 20
            ),
        ))
    } else {
        None
    };
    (class, refusal)
}

fn decode(part: &CopyRange) -> Result<Vec<u8>, EngineError> {
    base64::engine::general_purpose::STANDARD
        .decode(&part.data)
        .map_err(|_| {
            refused(
                ErrorCode::FailedPrecondition,
                "The engine answered a part that is not Base64.",
            )
        })
}

/// The copies of the remote files that the app opened.
pub(crate) struct RemoteCopies {
    folder: PathBuf,
    limits: Limits,
    clock: Arc<dyn Clock>,
    provenance: Arc<dyn Provenance>,
    state: Arc<Mutex<State>>,
}

impl RemoteCopies {
    /// The copies in `folder`, a private cache folder that this app process
    /// owns alone. The copies of an earlier run go first, as far as the
    /// system lets them: the app cannot check them again.
    pub(crate) fn new(
        folder: PathBuf,
        limits: Limits,
        clock: Arc<dyn Clock>,
        provenance: Arc<dyn Provenance>,
    ) -> Self {
        let _ = std::fs::remove_dir_all(&folder);
        Self {
            folder,
            limits,
            clock,
            provenance,
            state: Arc::default(),
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        lock(&self.state)
    }

    /// Ends the copies of an engine that the app removes: none opens again,
    /// and a download that runs keeps no copy.
    pub(crate) fn forget(&self, device: &str) {
        let mut state = self.state();
        *state.removals.entry(device.to_owned()).or_default() += 1;
        state.remove(|copy| copy.identity.device == device);
    }

    /// What the remote file of `source` is, from its name, its first bytes
    /// and its execute bit, before a download: the Android sheet shows the
    /// reason that a file does not open before the user confirms.
    pub(crate) async fn probe(
        &self,
        client: &EngineClient,
        source: &CopySource,
    ) -> Result<Probe, EngineError> {
        self.probe_with(&EngineReader { client, source }).await
    }

    async fn probe_with(&self, reader: &impl RangeReader) -> Result<Probe, EngineError> {
        let part = reader.read(0, HEAD, None).await?;
        let head = decode(&part)?;
        let (class, refusal) = judge(&part, &head, &self.limits);
        Ok(Probe {
            name: part.name,
            size: part.size,
            class,
            refusal,
            revision: part.revision,
            executable: part.executable,
            generation: part.generation,
        })
    }

    /// The checked copy of the remote file of `wanted`, for an app of this
    /// computer. A program, a file whose name a copy cannot keep, a file over
    /// the limit, and a copy that gets no mark of origin never open. A file
    /// that changes during the read is read once more.
    pub(crate) async fn copy(
        &self,
        client: &EngineClient,
        wanted: &Wanted,
    ) -> Result<Copied, EngineError> {
        let reader = EngineReader {
            client,
            source: &wanted.source,
        };
        self.copy_with(wanted, &reader).await
    }

    async fn copy_with(
        &self,
        wanted: &Wanted,
        reader: &impl RangeReader,
    ) -> Result<Copied, EngineError> {
        // Before the first wait: a removal of the engine after it keeps no
        // copy and opens none.
        let removals = self.state().removals(&wanted.device);
        for _ in 0..2 {
            match self.attempt(wanted, removals, reader).await {
                Ok(file) => return Ok(file),
                Err(Failure::Refused(error)) => return Err(error),
                Err(Failure::Changed) => {}
            }
        }
        Err(refused(
            ErrorCode::Conflict,
            "The file changed while the app read it. Try again when it stays the same.",
        ))
    }

    async fn attempt(
        &self,
        wanted: &Wanted,
        removals: u64,
        reader: &impl RangeReader,
    ) -> Result<Copied, Failure> {
        let probe = self.probe_with(reader).await?;
        if let Some(refusal) = probe.refusal {
            return Err(Failure::Refused(refusal));
        }
        let place = match &wanted.source {
            CopySource::Entry { worktree, path } => Place::Entry {
                worktree: worktree.clone(),
                path: path.clone(),
            },
            CopySource::Loose { .. } => Place::Loose {
                name: probe.name.clone(),
            },
        };
        let identity = Identity {
            device: wanted.device.clone(),
            workspace: wanted.workspace.clone(),
            place,
            revision: probe.revision.clone(),
            generation: probe.generation.clone(),
        };
        if self.checked(&identity, removals).is_none() {
            self.download(wanted, &probe, &identity, removals, reader)
                .await?;
        }
        // The launch, also of a copy that the app had: the remote file is
        // still the file of the copy after its mark, and the copy is checked
        // last.
        let launch = self.probe_with(reader).await?;
        if let Some(refusal) = launch.refusal {
            return Err(Failure::Refused(refusal));
        }
        if !probe.same(&launch) {
            return Err(Failure::Changed);
        }
        self.checked(&identity, removals).ok_or_else(|| {
            Failure::Refused(refused(
                ErrorCode::FailedPrecondition,
                "The copy changed before it opened.",
            ))
        })
    }

    /// The copy of `identity`, after the checks of a launch: the engine was
    /// not removed, the copy is in its time, it has the size and the time of
    /// change of its download, and its first bytes give its class, which is
    /// not a program. The caller has probed the remote file again after the
    /// mark of the copy, under the current policy of the engine, on the same
    /// connection. A copy that fails a check goes.
    fn checked(&self, identity: &Identity, removals: u64) -> Option<Copied> {
        let now = self.clock.now();
        let expiry = self.limits.expiry;
        let mut state = self.state();
        state.remove(|copy| copy.stale || now.duration_since(copy.created) >= expiry);
        let index = state
            .copies
            .iter()
            .position(|copy| copy.identity == *identity)?;
        let copy = &state.copies[index];
        let holds = copy.removals == removals
            && state.removals(&identity.device) == removals
            && std::fs::symlink_metadata(&copy.file).is_ok_and(|data| {
                data.is_file()
                    && data.len() == copy.size
                    && data.modified().is_ok_and(|time| time == copy.modified)
            })
            && head(&copy.file).is_some_and(|head| {
                let class = classify(&copy.name, &head, None, false);
                class == copy.class && class != Class::Executable
            });
        if !holds {
            let folder = copy.folder.clone();
            state.remove(|copy| copy.folder == folder);
            return None;
        }
        let copy = &mut state.copies[index];
        copy.used = now;
        Some(Copied {
            path: copy.file.clone(),
            mime: mime::of(&copy.name),
        })
    }

    /// Holds `size` bytes of the total for a download. The copies that were
    /// used least recently go first, when the total needs their place.
    fn reserve(&self, size: u64) -> Result<Reservation, EngineError> {
        let mut state = self.state();
        while state.used() + size > self.limits.total {
            let oldest = state
                .copies
                .iter()
                .filter(|copy| !copy.stale)
                .min_by_key(|copy| copy.used)
                .map(|copy| copy.folder.clone());
            let Some(folder) = oldest else {
                return Err(refused(
                    ErrorCode::TooLarge,
                    format!(
                        "The copies of files from other computers would pass {} MiB. Close the apps that use them, and try again.",
                        self.limits.total >> 20
                    ),
                ));
            };
            state.remove(|copy| copy.folder == folder);
        }
        state.reserved += size;
        Ok(Reservation {
            state: Arc::clone(&self.state),
            size,
        })
    }

    /// The private folder of the copies of an engine and a workspace.
    fn folder_of(&self, device: &str, workspace: &str) -> PathBuf {
        let digest = Sha256::new()
            .chain_update(device.as_bytes())
            .chain_update([0])
            .chain_update(workspace.as_bytes())
            .finalize();
        self.folder.join(&format!("{digest:x}")[..32])
    }

    /// Reads the remote file into a new private folder, marks the copy, and
    /// adds it to the copies. Each stop, a cancel too, deletes the folder
    /// and frees the reservation.
    async fn download(
        &self,
        wanted: &Wanted,
        probe: &Probe,
        identity: &Identity,
        removals: u64,
        reader: &impl RangeReader,
    ) -> Result<(), Failure> {
        let size = probe.size;
        let mut reservation = self.reserve(size)?;
        let failed = |error: std::io::Error| {
            refused(
                ErrorCode::FailedPrecondition,
                format!("The app cannot keep a copy of the file: {error}"),
            )
        };
        // The probe refused each name that a copy cannot keep.
        let copy_name = names::copy_name(&probe.name)
            .map_err(|reason| refused(ErrorCode::InvalidArgument, reason))?;
        let folder =
            private_folder(&self.folder_of(&wanted.device, &wanted.workspace)).map_err(failed)?;
        let path = folder.path().join(copy_name);
        let mut file = Some(new_file(&path).map_err(failed)?);
        let revision = Some(probe.revision.clone());
        let mut class = probe.class;
        let mut offset = 0;
        while offset < size {
            let part = reader.read(offset, MAX_RANGE, revision.clone()).await?;
            if part.revision != probe.revision
                || part.size != size
                || part.name != probe.name
                || part.executable != probe.executable
                || part.generation != probe.generation
            {
                return Err(Failure::Changed);
            }
            let bytes = decode(&part)?;
            if bytes.is_empty() || offset + bytes.len() as u64 > size {
                return Err(refused(
                    ErrorCode::FailedPrecondition,
                    "The engine answered a part outside the file.",
                )
                .into());
            }
            if offset == 0 {
                class = classify(&probe.name, &bytes, part.executable, false);
                if class == Class::Executable {
                    return Err(refused(ErrorCode::PermissionDenied, format!("{PROGRAMS}.")).into());
                }
            }
            offset += bytes.len() as u64;
            file = Some(write(file.take(), bytes).await.map_err(failed)?);
        }
        let synced = file.take();
        blocking(move || synced.map_or(Ok(()), |file| file.sync_all()))
            .await
            .map_err(failed)?;
        let (provenance, marked) = (Arc::clone(&self.provenance), path.clone());
        blocking(move || provenance.mark(&marked).map_err(std::io::Error::other))
            .await
            .map_err(|error| {
                refused(
                    ErrorCode::FailedPrecondition,
                    format!(
                        "The copy did not get the mark of its origin, so it does not open. {error}"
                    ),
                )
            })?;
        // The mark can change the time of the copy, as a stream of NTFS does.
        let modified = std::fs::metadata(&path)
            .and_then(|data| data.modified())
            .map_err(failed)?;
        let mut state = self.state();
        if state.removals(&wanted.device) != removals {
            return Err(refused(
                ErrorCode::FailedPrecondition,
                "The app removed this engine during the read.",
            )
            .into());
        }
        let now = self.clock.now();
        state.remove(|copy| copy.identity == *identity);
        state.copies.push(Copy {
            identity: identity.clone(),
            name: probe.name.clone(),
            file: path,
            folder: folder.keep(),
            size,
            modified,
            class,
            removals,
            created: now,
            used: now,
            stale: false,
        });
        reservation.counted(&mut state);
        Ok(())
    }
}

/// Runs blocking file work off the async threads.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> std::io::Result<T> + Send + 'static,
) -> std::io::Result<T> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(std::io::Error::other)?
}

/// Writes a part to the copy, off the async threads, and gives the file back.
async fn write(file: Option<std::fs::File>, bytes: Vec<u8>) -> std::io::Result<std::fs::File> {
    use std::io::Write;
    let mut file = file.ok_or_else(|| std::io::Error::other("the copy is closed"))?;
    blocking(move || file.write_all(&bytes).map(|()| file)).await
}

/// A new folder with a unique name in `parent`, which only the user of the
/// app reads (0700 on Unix), and which goes when it drops before `keep`.
fn private_folder(parent: &Path) -> std::io::Result<tempfile::TempDir> {
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(parent)?;
    let mut folder = tempfile::Builder::new();
    folder.prefix("copy-");
    #[cfg(unix)]
    folder.permissions(std::os::unix::fs::PermissionsExt::from_mode(0o700));
    folder.tempdir_in(parent)
}

/// A new file that only the user of the app reads (0600 on Unix), which no
/// file was at before.
fn new_file(path: &Path) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)
}

/// The first bytes of a copy, which tell a program.
fn head(file: &Path) -> Option<Vec<u8>> {
    use std::io::Read;
    let mut head = Vec::with_capacity(HEAD as usize);
    std::fs::File::open(file)
        .ok()?
        .take(u64::from(HEAD))
        .read_to_end(&mut head)
        .ok()?;
    Some(head)
}

#[cfg(test)]
mod tests;
