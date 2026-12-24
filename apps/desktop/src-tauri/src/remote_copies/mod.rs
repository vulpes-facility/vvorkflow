//! Copies of the files of an engine on another computer, which an app of
//! this computer opens (`docs/architecture/files.md`, "Copies of remote
//! files"). The app reads a copy only through the engine, by parts of
//! `file.readRange` or `file.readLoose`, so it learns no path that the
//! engine did not give it. Each launch, also of a copy that the app has,
//! checks the remote file, the copy and its class again.

pub(crate) mod classify;
pub(crate) mod names;
pub(crate) mod provenance;

use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use base64::Engine as _;
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;
use vvorkflow_protocol::{EngineError, ErrorCode, FileRange, MAX_RANGE};

use self::classify::{Class, PROGRAMS, classify, classify_name};
use self::provenance::Provenance;

/// Reads the parts of one remote file.
pub(crate) trait RangeReader: Sync {
    /// At most `length` bytes from `offset`, with the size and the revision
    /// of the file. A file that is not at `revision` gives `conflict`.
    fn read(
        &self,
        offset: u64,
        length: u32,
        revision: Option<String>,
    ) -> impl Future<Output = Result<FileRange, EngineError>> + Send;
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

/// Where the engine finds a remote file: an entry of an open worktree, or
/// the loose file of a token that `entry.locate` gave the connection.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Source {
    Entry { worktree: String, path: String },
    Loose { token: String },
}

/// The remote file that a window opens.
pub(crate) struct Wanted {
    /// The id of the engine.
    pub(crate) device: String,
    /// The key of the workspace of the window.
    pub(crate) workspace: String,
    /// The name of the engine, for the mark of origin.
    pub(crate) engine: String,
    pub(crate) source: Source,
}

/// One state of one remote file. A token of a loose file holds only on its
/// connection, so a loose file is its name, and its revision, which tells
/// the file of the engine computer and its time of change.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Identity {
    device: String,
    workspace: String,
    place: Place,
    revision: String,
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
    /// The time of change of the copy after its download.
    modified: SystemTime,
    class: Class,
    /// The generation of the engine at the start of the download.
    generation: u64,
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
    /// The generation of each engine, which a removal of the engine changes.
    generations: HashMap<String, u64>,
}

impl State {
    fn used(&self) -> u64 {
        self.reserved + self.copies.iter().map(|copy| copy.size).sum::<u64>()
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

fn programs() -> EngineError {
    refused(ErrorCode::PermissionDenied, format!("{PROGRAMS}."))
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

fn lock(state: &Mutex<State>) -> MutexGuard<'_, State> {
    state.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The copies of the remote files that the windows of the app opened.
pub(crate) struct RemoteCopies {
    folder: PathBuf,
    limits: Limits,
    clock: Arc<dyn Clock>,
    provenance: Arc<dyn Provenance>,
    state: Arc<Mutex<State>>,
}

impl RemoteCopies {
    /// The copies in `folder`, which this app process owns alone. The copies
    /// of an earlier run go first, as far as the system lets them: the app
    /// cannot check them again.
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

    fn generation(&self, device: &str) -> u64 {
        self.state().generations.get(device).copied().unwrap_or(0)
    }

    /// Ends the copies of an engine that the app removes: none opens again,
    /// and a download that runs keeps no copy.
    pub(crate) fn forget(&self, device: &str) {
        let mut state = self.state();
        *state.generations.entry(device.to_owned()).or_default() += 1;
        state.remove(|copy| copy.identity.device == device);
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

    /// The path of a checked copy of the remote file of `wanted`, for an app
    /// of this computer. A program, a file whose name a copy cannot keep, a
    /// file over the limit, and a copy that gets no mark of origin never
    /// open. A file that changes during the read is read once more.
    pub(crate) async fn prepare(
        &self,
        wanted: &Wanted,
        reader: &impl RangeReader,
    ) -> Result<PathBuf, EngineError> {
        for _ in 0..2 {
            match self.attempt(wanted, reader).await {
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
        reader: &impl RangeReader,
    ) -> Result<PathBuf, Failure> {
        let probe = reader.read(0, 0, None).await?;
        let name = match &wanted.source {
            Source::Entry { path, .. } => path.rsplit('/').next().unwrap_or(path).to_owned(),
            Source::Loose { .. } => probe.name.clone().ok_or_else(|| {
                refused(
                    ErrorCode::FailedPrecondition,
                    "The engine did not name the file.",
                )
            })?,
        };
        // The class of the original name, before a copy changes it.
        if classify_name(&name) == Class::Executable {
            return Err(programs().into());
        }
        let copy_name = names::copy_name(&name)
            .map_err(|reason| refused(ErrorCode::InvalidArgument, reason))?;
        let executable = probe.executable.ok_or_else(|| {
            refused(
                ErrorCode::FailedPrecondition,
                "The engine on the other computer is too old to give a copy of its files. Update it.",
            )
        })?;
        if executable {
            return Err(programs().into());
        }
        if probe.size > self.limits.file {
            return Err(refused(
                ErrorCode::TooLarge,
                format!(
                    "A file from another computer opens here only up to {} MiB.",
                    self.limits.file >> 20
                ),
            )
            .into());
        }
        let place = match &wanted.source {
            Source::Entry { worktree, path } => Place::Entry {
                worktree: worktree.clone(),
                path: path.clone(),
            },
            Source::Loose { .. } => Place::Loose { name: name.clone() },
        };
        let identity = Identity {
            device: wanted.device.clone(),
            workspace: wanted.workspace.clone(),
            place,
            revision: probe.revision.clone(),
        };
        let generation = self.generation(&wanted.device);
        if let Some(file) = self.checked(&identity, generation) {
            return Ok(file);
        }
        let download = Download {
            wanted,
            name: &name,
            copy_name: &copy_name,
            probe: &probe,
            identity: &identity,
            generation,
        };
        self.download(download, reader).await?;
        self.checked(&identity, generation).ok_or_else(|| {
            Failure::Refused(refused(
                ErrorCode::FailedPrecondition,
                "The copy changed before it opened.",
            ))
        })
    }

    /// The file of the copy of `identity`, after the checks of a launch: the
    /// engine keeps its generation, the copy is in its time, it has the size
    /// and the time of change of its download, and its first bytes give its
    /// class, which is not a program. The probe of the caller has checked the
    /// remote file and its revision under the current policy of the engine.
    /// A copy that fails a check goes.
    fn checked(&self, identity: &Identity, generation: u64) -> Option<PathBuf> {
        let now = self.clock.now();
        let expiry = self.limits.expiry;
        let mut state = self.state();
        state.remove(|copy| copy.stale || now.duration_since(copy.created) >= expiry);
        let index = state
            .copies
            .iter()
            .position(|copy| copy.identity == *identity)?;
        let copy = &state.copies[index];
        let holds = copy.generation == generation
            && std::fs::symlink_metadata(&copy.file).is_ok_and(|data| {
                data.is_file()
                    && data.len() == copy.size
                    && data.modified().is_ok_and(|time| time == copy.modified)
            })
            && head(&copy.file).is_some_and(|head| {
                let class = classify(&copy.name, &head, Some(false), false);
                class == copy.class && class != Class::Executable
            });
        if !holds {
            let folder = copy.folder.clone();
            state.remove(|copy| copy.folder == folder);
            return None;
        }
        let copy = &mut state.copies[index];
        copy.used = now;
        Some(copy.file.clone())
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

    /// Reads the remote file into a new private folder, marks the copy, and
    /// adds it to the copies. Each stop, a cancel too, deletes the folder
    /// and frees the reservation.
    async fn download(&self, job: Download<'_>, reader: &impl RangeReader) -> Result<(), Failure> {
        let size = job.probe.size;
        let mut reservation = self.reserve(size)?;
        let failed = |error: std::io::Error| {
            refused(
                ErrorCode::FailedPrecondition,
                format!("The app cannot keep a copy of the file: {error}"),
            )
        };
        let folder = private_folder(&self.folder_of(&job.wanted.device, &job.wanted.workspace))
            .map_err(failed)?;
        let path = folder.path().join(job.copy_name);
        let mut file = tokio::fs::File::from_std(new_file(&path).map_err(failed)?);
        let revision = Some(job.probe.revision.clone());
        let mut class = classify(job.name, b"", Some(false), false);
        let mut offset = 0;
        while offset < size {
            let part = reader.read(offset, MAX_RANGE, revision.clone()).await?;
            if part.revision != job.probe.revision || part.size != size {
                return Err(Failure::Changed);
            }
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(part.data)
                .ok()
                .filter(|bytes| !bytes.is_empty() && offset + bytes.len() as u64 <= size)
                .ok_or_else(|| {
                    refused(
                        ErrorCode::FailedPrecondition,
                        "The engine answered a part outside the file.",
                    )
                })?;
            if offset == 0 {
                class = classify(job.name, &bytes, Some(false), false);
                if class == Class::Executable {
                    return Err(programs().into());
                }
            }
            file.write_all(&bytes).await.map_err(failed)?;
            offset += bytes.len() as u64;
        }
        file.sync_all().await.map_err(failed)?;
        drop(file);
        let (provenance, marked, engine) = (
            Arc::clone(&self.provenance),
            path.clone(),
            job.wanted.engine.clone(),
        );
        tokio::task::spawn_blocking(move || provenance.mark(&marked, &engine))
            .await
            .map_err(|error| error.to_string())
            .and_then(|marked| marked)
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
        if state
            .generations
            .get(&job.wanted.device)
            .copied()
            .unwrap_or(0)
            != job.generation
        {
            return Err(refused(
                ErrorCode::FailedPrecondition,
                "The app removed this engine during the read.",
            )
            .into());
        }
        let now = self.clock.now();
        state.remove(|copy| copy.identity == *job.identity);
        state.copies.push(Copy {
            identity: job.identity.clone(),
            name: job.name.to_owned(),
            file: path,
            folder: folder.keep(),
            size,
            modified,
            class,
            generation: job.generation,
            created: now,
            used: now,
            stale: false,
        });
        reservation.counted(&mut state);
        Ok(())
    }
}

/// What a download reads, and the copy that it makes.
struct Download<'a> {
    wanted: &'a Wanted,
    name: &'a str,
    copy_name: &'a str,
    probe: &'a FileRange,
    identity: &'a Identity,
    generation: u64,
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
    let mut head = Vec::with_capacity(8);
    std::fs::File::open(file)
        .ok()?
        .take(8)
        .read_to_end(&mut head)
        .ok()?;
    Some(head)
}

#[cfg(test)]
mod tests;
