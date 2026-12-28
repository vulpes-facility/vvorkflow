//! Where the engine process listens: a Unix socket in a folder that only the
//! user can open, or a named pipe on Windows, with a lock file and a log file
//! in the same folder. The names of these files carry the version of the
//! engine, so that the engines of two versions listen in the same folder at
//! the same time (`docs/architecture.md`, "Engine versions"). Both sides check
//! that the other side runs as the same user before a request goes over the
//! connection.

use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};

/// The start of the message of an engine that stops because another engine
/// listens on its endpoint.
pub(crate) const BUSY: &str = "Another engine already listens in";

/// The start of the names of the files of an engine from before the names
/// with a version.
const UNVERSIONED: &str = "engine";

/// The local endpoint of one engine process.
#[derive(Clone, Debug)]
pub struct Endpoint {
    folder: PathBuf,
    /// The start of the names of the files of the engine: `engine-<version>`,
    /// or `engine` for an engine from before the names with a version.
    name: String,
}

/// The stream of one connection that the engine accepts.
#[cfg(unix)]
pub type ServerStream = tokio::net::UnixStream;
#[cfg(windows)]
pub type ServerStream = tokio::net::windows::named_pipe::NamedPipeServer;

/// The stream of one connection to the engine.
#[cfg(unix)]
pub type ClientStream = tokio::net::UnixStream;
#[cfg(windows)]
pub type ClientStream = tokio::net::windows::named_pipe::NamedPipeClient;

// A debug build can already use a new protocol while the installed app
// still has the same release number. Keep its sessions on its own endpoint.
fn engine_name() -> String {
    let release = crate::ENGINE_VERSION;
    if cfg!(debug_assertions) {
        format!("engine-{release}-d{}", vvorkflow_protocol::PROTOCOL_VERSION)
    } else {
        format!("engine-{release}")
    }
}

#[test]
fn development_builds_still_yield_to_the_next_patch_release() {
    let current = Endpoint::in_folder(std::path::PathBuf::new());
    let mut patch = semver::Version::parse(crate::ENGINE_VERSION).unwrap();
    patch.patch += 1;
    assert!(current.earlier_than(&current.of_version(&patch.to_string())));
}

/// A lock of a file of the endpoint folder that this process holds. Its drop
/// unlocks before it closes the file: a child between fork and exec has a
/// copy of each descriptor, which shares the lock of the file, so a close
/// alone would leave the lock held until the exec of that child.
pub(crate) struct HeldLock(File);

impl HeldLock {
    pub(crate) fn new(file: File) -> Self {
        Self(file)
    }

    /// The locked file.
    #[cfg(test)]
    pub(crate) fn file(&self) -> &File {
        &self.0
    }
}

impl Drop for HeldLock {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}

impl Endpoint {
    /// The endpoint of the user that runs this process.
    ///
    /// On Unix the folder is `$XDG_RUNTIME_DIR/vvorkflow`, else
    /// `vvorkflow-<uid>` in the temporary folder, else `/tmp/vvorkflow-<uid>`:
    /// the first one where the path of the socket is short enough. On Windows
    /// the folder is `%LOCALAPPDATA%\vvorkflow`. Refuses a Windows machine
    /// without that folder.
    pub fn of_user() -> Result<Endpoint, String> {
        #[cfg(unix)]
        {
            let runtime = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from);
            let socket = format!("{}.sock", engine_name());
            Ok(Endpoint::in_folder(unix_folder(
                runtime,
                std::env::temp_dir(),
                effective_user(),
                &socket,
            )))
        }
        #[cfg(windows)]
        {
            std::env::var_os("LOCALAPPDATA")
                .map(PathBuf::from)
                .filter(|path| path.is_absolute())
                .map(|local| Endpoint::in_folder(local.join(crate::PROFILE_DIR)))
                .ok_or_else(|| "The engine cannot find %LOCALAPPDATA%.".to_owned())
        }
    }

    /// The endpoint of the engine of this version in a folder that the caller
    /// picks, for example for a test.
    pub fn in_folder(folder: PathBuf) -> Endpoint {
        Endpoint {
            folder,
            name: engine_name(),
        }
    }

    /// The endpoint of the engine of `version` in the same folder.
    #[must_use]
    pub fn of_version(&self, version: &str) -> Endpoint {
        Endpoint {
            folder: self.folder.clone(),
            name: format!("engine-{version}"),
        }
    }

    /// The endpoint of the desktop apps of `key` in the same folder, which
    /// keeps one app process for each settings folder of the app. Its names
    /// start with `app-`, so [`Endpoint::others`] never lists it.
    #[must_use]
    pub fn app(&self, key: &str) -> Endpoint {
        Endpoint {
            folder: self.folder.clone(),
            name: format!("app-{key}"),
        }
    }

    /// The endpoint of an engine from before the names with a version, in the
    /// same folder: `engine.lock`, `engine.sock`, and `engine.pipe`.
    #[must_use]
    pub fn unversioned(&self) -> Endpoint {
        Endpoint {
            folder: self.folder.clone(),
            name: UNVERSIONED.to_owned(),
        }
    }

    /// The folder of the endpoint.
    pub fn folder(&self) -> &Path {
        &self.folder
    }

    /// Whether the endpoint is in the folder of [`Endpoint::of_user`], which
    /// the engines of all versions of the user share. A test or an isolated
    /// engine has a folder of its own, and never changes the files of the
    /// user's profile.
    pub(crate) fn is_of_user(&self) -> bool {
        Endpoint::of_user().is_ok_and(|user| user.folder() == self.folder())
    }

    /// The start of the names of the files of the engine, which tells the
    /// engines of a folder apart.
    pub fn name(&self) -> &str {
        &self.name
    }

    pub(crate) fn version(&self) -> Option<semver::Version> {
        semver::Version::parse(self.name.strip_prefix("engine-")?).ok()
    }

    pub(crate) fn earlier_than(&self, other: &Endpoint) -> bool {
        self.name == UNVERSIONED
            || matches!((self.version(), other.version()),
            (Some(a), Some(b)) if a.cmp_precedence(&b).is_lt())
    }

    /// The endpoints of the engines of the other versions in the folder: each
    /// one with a socket on Unix, or a pipe file on Windows, in name order.
    /// An engine that stopped can leave its socket, so a caller connects to
    /// know which ones listen.
    ///
    /// Returns no endpoint when the folder does not exist, and fails when
    /// [`Endpoint::check`] refuses it.
    pub fn others(&self) -> io::Result<Vec<Endpoint>> {
        let folder = match self.check() {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            other => other?,
        };
        let extension = if cfg!(windows) { ".pipe" } else { ".sock" };
        let mut found = Vec::new();
        for entry in std::fs::read_dir(folder)? {
            let file = entry?.file_name();
            let Some(name) = file.to_str().and_then(|name| name.strip_suffix(extension)) else {
                continue;
            };
            let versioned = name
                .strip_prefix("engine-")
                .is_some_and(|version| !version.is_empty() && version.chars().all(plain));
            if name != self.name && (versioned || name == UNVERSIONED) {
                found.push(Endpoint {
                    folder: self.folder.clone(),
                    name: name.to_owned(),
                });
            }
        }
        found.sort_by(|left, right| left.name.cmp(&right.name));
        Ok(found)
    }

    /// The path of a file of this engine, such as its log or its lock, in the
    /// folder that [`Endpoint::check`] gives.
    fn file(&self, extension: &str) -> io::Result<PathBuf> {
        Ok(self.check()?.join(format!("{}.{extension}", self.name)))
    }

    /// The log of the engine process, which the app reads when the process
    /// stops at start, in the folder that [`Endpoint::check`] gives.
    pub fn log(&self) -> io::Result<PathBuf> {
        self.file("log")
    }

    /// The status file of the engine ([`crate::EngineStatus`]), in the
    /// folder that [`Endpoint::check`] gives.
    pub(crate) fn status(&self) -> io::Result<PathBuf> {
        self.file("status")
    }

    /// The status that the engine wrote, or none when it wrote none, or
    /// when the file is not a status.
    pub(crate) fn read_status(&self) -> Option<crate::EngineStatus> {
        serde_json::from_slice(&std::fs::read(self.status().ok()?).ok()?).ok()
    }

    /// Whether an engine holds the lock of the endpoint, with no connection
    /// to it: the probe takes a shared lock of the file, and gives it back at
    /// once. An engine that starts in that moment does not get its lock and
    /// stops, and the app that starts it tries again ([`EngineClient`]
    /// waits for a lock that an engine at the end of its idle time holds).
    ///
    /// Fails with `NotFound` when the folder does not exist, and when
    /// [`Endpoint::check`] refuses it.
    ///
    /// [`EngineClient`]: crate::EngineClient
    pub fn is_running(&self) -> io::Result<bool> {
        let file = match File::open(self.file("lock")?) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
            Err(error) => return Err(error),
        };
        match file.try_lock_shared() {
            Ok(()) => Ok(false),
            Err(std::fs::TryLockError::WouldBlock) => Ok(true),
            Err(std::fs::TryLockError::Error(error)) => Err(error),
        }
    }

    /// Makes the folder when it does not exist, then checks it.
    ///
    /// Refuses a folder that [`Endpoint::check`] refuses.
    pub fn prepare(&self) -> Result<(), String> {
        let folder = &self.folder;
        #[cfg(unix)]
        let made = {
            use std::os::unix::fs::DirBuilderExt;
            std::fs::DirBuilder::new().mode(0o700).create(folder)
        };
        #[cfg(windows)]
        let made = std::fs::create_dir_all(folder);
        match made {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => {
                return Err(format!(
                    "The engine cannot make {}: {error}.",
                    folder.display()
                ));
            }
        }
        self.check().map(|_| ()).map_err(|error| error.to_string())
    }

    /// Checks that no other user can open or replace the folder. Each other
    /// method of the endpoint does this check first, and then uses only the
    /// path that it gives.
    ///
    /// Returns the canonical path of the folder: a path without symbolic
    /// links, through folders that no other user can change. On Unix, refuses
    /// (`PermissionDenied`) a folder that is a symbolic link, that another
    /// user owns, or that other users can open, and a folder above it that a
    /// user other than this one and root owns, or that other users can write
    /// without the sticky bit. On Windows, the folder is in the profile of the
    /// user, which other users cannot open. Fails with `NotFound` when the
    /// folder does not exist.
    pub fn check(&self) -> io::Result<PathBuf> {
        #[cfg(unix)]
        {
            let canonical = resolved(&self.folder)?;
            walk(&canonical, effective_user(), Others::Nothing).map_err(|error| {
                if error.kind() != io::ErrorKind::PermissionDenied {
                    return error;
                }
                const HELP: &str = r#"Use a short, private runtime directory owned by this user. For example, run `mkdir -m 700 "$HOME/.vvorkflow-run" && export XDG_RUNTIME_DIR="$HOME/.vvorkflow-run"` and start vvorkflow from that shell."#;
                io::Error::new(error.kind(), format!("{error} {HELP}"))
            })?;
            Ok(canonical)
        }
        #[cfg(windows)]
        {
            std::fs::metadata(&self.folder)?;
            Ok(self.folder.clone())
        }
    }

    /// Takes the lock of the endpoint, so that only one engine of this
    /// version listens in the folder.
    ///
    /// Returns the lock, which the process keeps until it stops. Refuses when
    /// another engine holds it.
    pub fn lock(&self) -> Result<File, String> {
        self.try_take()?
            .ok_or_else(|| format!("{BUSY} {}.", self.folder.display()))
    }

    /// Takes the lock of the endpoint, as [`Endpoint::lock`] does.
    ///
    /// Returns `None` while another process holds it.
    pub fn try_take(&self) -> Result<Option<File>, String> {
        self.try_lock(&format!("{}.lock", self.name))
    }

    /// Takes the turn of the folder, which the apps of all versions share, so
    /// that only one app at a time starts an engine.
    ///
    /// Returns the turn, which ends when the caller drops it, or `None` while
    /// another app holds it.
    pub fn turn(&self) -> Result<Option<File>, String> {
        self.try_lock("engine.turn")
    }

    /// Opens the file `name` in the folder, and holds its lock as a
    /// [`HeldLock`]. Returns `None` when another holder has the lock.
    pub(crate) fn try_hold(&self, name: &str) -> Result<Option<HeldLock>, String> {
        Ok(self.try_lock(name)?.map(HeldLock::new))
    }

    /// Opens the file `name` in the folder, and locks it. Returns `None` when
    /// another holder has the lock.
    pub(crate) fn try_lock(&self, name: &str) -> Result<Option<File>, String> {
        let path = self.check().map_err(|error| error.to_string())?.join(name);
        let file = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(&path)
            .map_err(|error| format!("The engine cannot open {}: {error}.", path.display()))?;
        match file.try_lock() {
            Ok(()) => Ok(Some(file)),
            Err(std::fs::TryLockError::WouldBlock) => Ok(None),
            Err(std::fs::TryLockError::Error(error)) => Err(format!(
                "The engine cannot lock {}: {error}.",
                path.display()
            )),
        }
    }

    /// Starts to listen. Call it with the lock held: on Unix it removes a
    /// socket that an engine left when it stopped; on Windows it makes a pipe
    /// with a new random name, and writes that name to the folder.
    pub fn bind(&self) -> io::Result<Listener> {
        #[cfg(unix)]
        {
            let socket = self.file("sock")?;
            match std::fs::remove_file(&socket) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
            Ok(Listener {
                listener: tokio::net::UnixListener::bind(&socket)?,
                socket,
            })
        }
        #[cfg(windows)]
        {
            let pipe = format!(r"\\.\pipe\vvorkflow-{}", pipe::random_name());
            let mut free = vec![pipe::instance(&pipe, true)?];
            for _ in 1..pipe::FREE {
                free.push(pipe::instance(&pipe, false)?);
            }
            // Only the user can read the folder, so no other user learns the
            // name of the pipe.
            let file = self.file("pipe")?;
            std::fs::write(&file, format!("{pipe}\n{}\n", std::process::id()))?;
            Ok(Listener { pipe, free, file })
        }
    }

    /// Connects to the engine of this endpoint, after a check that the engine
    /// runs as this user.
    ///
    /// Fails with `NotFound` or `ConnectionRefused` when no engine listens,
    /// and with `PermissionDenied` when the folder is not safe or another
    /// user runs the process on the other side.
    pub async fn connect(&self) -> io::Result<ClientStream> {
        #[cfg(unix)]
        {
            let socket = self.file("sock")?;
            let stream = tokio::net::UnixStream::connect(socket).await?;
            if stream.peer_cred()?.uid() != effective_user() {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "Another user runs the engine of this endpoint.",
                ));
            }
            Ok(stream)
        }
        #[cfg(windows)]
        {
            let text = std::fs::read_to_string(self.file("pipe")?)?;
            let mut lines = text.lines();
            let (Some(name), Some(Ok(engine))) =
                (lines.next(), lines.next().map(str::parse::<u32>))
            else {
                return Err(io::Error::new(
                    io::ErrorKind::NotFound,
                    "The pipe file is not complete.",
                ));
            };
            let stream = pipe::open(name).await?;
            let server = pipe::server_process(&stream)?;
            // The process id alone can come back for another process after
            // the engine stops, so the user of the process must match too.
            if server != engine || !pipe::runs_as_this_user(server)? {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "Another process holds the pipe of this endpoint.",
                ));
            }
            Ok(stream)
        }
    }
}

/// The id of the process at the other end of a client stream: the engine,
/// or the app of an app endpoint, which [`Endpoint::connect`] checked.
#[cfg(windows)]
pub fn server_process(stream: &ClientStream) -> io::Result<u32> {
    pipe::server_process(stream)
}

/// The listener of an endpoint.
pub struct Listener {
    #[cfg(unix)]
    listener: tokio::net::UnixListener,
    #[cfg(unix)]
    socket: PathBuf,
    #[cfg(windows)]
    pipe: String,
    /// The instances of the pipe that no client took yet ([`pipe::FREE`]).
    #[cfg(windows)]
    free: Vec<tokio::net::windows::named_pipe::NamedPipeServer>,
    #[cfg(windows)]
    file: PathBuf,
}

impl Listener {
    /// Waits for the next connection.
    pub async fn accept(&mut self) -> io::Result<ServerStream> {
        #[cfg(unix)]
        {
            // Only this user can reach the folder; the check of the peer
            // keeps that true also when the folder changes later.
            let stream = self.listener.accept().await?.0;
            if stream.peer_cred()?.uid() != effective_user() {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "Another user connected to the engine.",
                ));
            }
            Ok(stream)
        }
        #[cfg(windows)]
        {
            // A client can take each free instance, also one that the engine
            // does not wait on now, so the engine waits on all of them.
            let (connected, index) = {
                let connects = self.free.iter().map(|free| Box::pin(free.connect()));
                let (connected, index, _) = futures_util::future::select_all(connects).await;
                (connected, index)
            };
            // A client that leaves before the engine takes it spoils its pipe
            // instance: replace the instance, so that the next client finds a
            // good one.
            let next = pipe::instance(&self.pipe, false)?;
            let taken = std::mem::replace(&mut self.free[index], next);
            connected.map(|()| taken)
        }
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        #[cfg(unix)]
        let _ = std::fs::remove_file(&self.socket);
        #[cfg(windows)]
        let _ = std::fs::remove_file(&self.file);
    }
}

/// Makes `folder` with mode 0700 when it does not exist, with the folders
/// above it, and returns its path through the canonical path of its parent.
///
/// Refuses (`PermissionDenied`) a folder that is a symbolic link, that
/// another user owns, or that other users can write, and a folder above it
/// that other users can replace, as [`Endpoint::check`] does. Other users can
/// read the folder, so it MUST hold no secret.
#[cfg(unix)]
pub(crate) fn owned_folder(folder: &Path) -> io::Result<PathBuf> {
    data_folder(folder, Others::Read)
}

/// Like `owned_folder`, but other users cannot open the last folder.
#[cfg(unix)]
pub(crate) fn private_folder(folder: &Path) -> io::Result<PathBuf> {
    data_folder(folder, Others::Nothing)
}

#[cfg(unix)]
fn data_folder(folder: &Path, others: Others) -> io::Result<PathBuf> {
    use std::os::unix::fs::DirBuilderExt;
    // A group-writable parent made under umask 002 would fail the walk.
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(folder)?;
    let canonical = resolved(folder)?;
    walk(&canonical, effective_user(), others)?;
    Ok(canonical)
}

/// Checks `folder` as [`owned_folder`] does, without making it, and returns
/// its path through the canonical path of its parent, or none when it does
/// not exist.
#[cfg(unix)]
pub(crate) fn existing_owned_folder(folder: &Path) -> io::Result<Option<PathBuf>> {
    let canonical = match resolved(folder) {
        Ok(canonical) => canonical,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    match std::fs::symlink_metadata(&canonical) {
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    }
    walk(&canonical, effective_user(), Others::Read)?;
    Ok(Some(canonical))
}

/// The path of `folder` through the canonical path of its parent. Its last
/// part stays as it is, so that [`walk`] sees a link there.
#[cfg(unix)]
fn resolved(folder: &Path) -> io::Result<PathBuf> {
    let refused = |message: String| io::Error::new(io::ErrorKind::PermissionDenied, message);
    let parent = folder
        .parent()
        .ok_or_else(|| refused(format!("{} has no parent folder.", folder.display())))?
        .canonicalize()?;
    let name = folder
        .file_name()
        .ok_or_else(|| refused(format!("{} has no name.", folder.display())))?;
    Ok(parent.join(name))
}

/// What other users can do in the last folder of a [`walk`].
#[cfg(unix)]
#[derive(Clone, Copy)]
enum Others {
    /// They cannot open it.
    Nothing,
    /// They can read it, but cannot change it.
    Read,
}

/// Checks each folder of a canonical path from `/` down, without following
/// a link: each one MUST be a real folder that this user or root owns, and
/// that other users cannot write without the sticky bit; the last one MUST be
/// a folder of this user in which `others` gives what other users can do.
///
/// A folder checked so cannot change under the next one, because no other
/// user can rename an entry in it. So a link that another user puts in the
/// path at any time makes the walk fail, and does not lead it elsewhere.
#[cfg(unix)]
fn walk(canonical: &Path, user: u32, others: Others) -> io::Result<()> {
    use std::os::unix::fs::MetadataExt;
    let refused = |message: String| io::Error::new(io::ErrorKind::PermissionDenied, message);
    let (closed, verb) = match others {
        Others::Nothing => (0o077, "open"),
        Others::Read => (0o022, "change"),
    };
    let mut path = PathBuf::new();
    let mut parts = canonical.components().peekable();
    while let Some(part) = parts.next() {
        path.push(part);
        let last = parts.peek().is_none();
        let metadata = std::fs::symlink_metadata(&path)?;
        let owner = metadata.uid() == 0 || metadata.uid() == user;
        let sticky = metadata.mode() & 0o1000 != 0;
        let shared = metadata.mode() & 0o022 != 0;
        let mut message = if !metadata.is_dir() || !owner || (shared && !sticky) {
            format!(
                "Other users can replace {}, because of {}.",
                canonical.display(),
                path.display()
            )
        } else if last && (metadata.uid() != user || metadata.mode() & closed != 0) {
            format!(
                "{} MUST be a folder of this user that other users cannot {verb}.",
                canonical.display()
            )
        } else {
            continue;
        };
        if metadata.is_dir()
            && metadata.uid() == user
            && let Some(name) = path.to_str().filter(|s| !s.chars().any(char::is_control))
        {
            let mode = if last && matches!(others, Others::Nothing) {
                "go-rwx"
            } else {
                "go-w"
            };
            message.push_str(&format!(
                " Run `chmod {mode} {}`.",
                shell_words::quote(name)
            ));
        }
        return Err(refused(message));
    }
    Ok(())
}

#[cfg(unix)]
fn effective_user() -> u32 {
    // SAFETY: geteuid has no preconditions and cannot fail.
    unsafe { libc::geteuid() }
}

/// The longest path of a Unix socket that each platform takes: the limit is
/// 108 bytes on Linux and 104 bytes on macOS, with the final zero.
#[cfg(unix)]
const MAX_SOCKET_PATH: usize = 100;

/// The folder of the endpoint of a user on Unix: the first candidate where
/// the path of the socket `socket` is short enough. The temporary folder of
/// macOS, for example, is long. The engines of the versions so far pick the
/// same folder there, because their socket names are short.
#[cfg(unix)]
fn unix_folder(runtime: Option<PathBuf>, temp: PathBuf, user: u32, socket: &str) -> PathBuf {
    let name = format!("{}-{user}", crate::PROFILE_DIR);
    let last = Path::new("/tmp").join(&name);
    runtime
        .filter(|path| path.is_absolute())
        .map(|path| path.join(crate::PROFILE_DIR))
        .into_iter()
        .chain([temp.join(&name)])
        .find(|folder| socket_fits(folder, socket))
        .unwrap_or(last)
}

/// Whether the socket of a folder has a short path, measured as the engine
/// uses it: with the canonical path of the parent, which can be longer than a
/// short link to it.
#[cfg(unix)]
fn socket_fits(folder: &Path, socket: &str) -> bool {
    let canonical = match (folder.parent(), folder.file_name()) {
        (Some(parent), Some(name)) => parent
            .canonicalize()
            .map_or_else(|_| folder.to_path_buf(), |parent| parent.join(name)),
        _ => folder.to_path_buf(),
    };
    canonical.join(socket).as_os_str().len() <= MAX_SOCKET_PATH
}

/// Whether a character can be part of a version in a file name.
fn plain(char: char) -> bool {
    char.is_ascii_alphanumeric() || matches!(char, '.' | '-' | '+')
}

/// Whether a connect that failed met an engine that listens but has no free
/// place for this client yet: a busy pipe on Windows, or a full queue of the
/// socket on Unix. Such an engine runs, on a busy computer.
pub fn busy(error: &io::Error) -> bool {
    #[cfg(windows)]
    return error.raw_os_error() == Some(pipe::PIPE_BUSY);
    #[cfg(unix)]
    return error.kind() == io::ErrorKind::WouldBlock;
}

/// The named pipe of Windows: a random name, a security descriptor that lets
/// only the owner and the system open it, and the process id of the server.
#[cfg(windows)]
mod pipe {
    /// ERROR_PIPE_BUSY: other clients took each free instance, and the
    /// engine makes the next one when it runs again, which takes longer on
    /// a busy computer.
    pub(super) const PIPE_BUSY: i32 = 231;

    use std::io;
    use std::os::windows::io::AsRawHandle;
    use std::time::Duration;

    use tokio::net::windows::named_pipe::{
        ClientOptions, NamedPipeClient, NamedPipeServer, ServerOptions,
    };
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::Security::Authorization::{
        ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
    };
    use windows_sys::Win32::Security::{
        GetLengthSid, GetTokenInformation, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY,
        TOKEN_USER, TokenUser,
    };
    use windows_sys::Win32::System::Pipes::GetNamedPipeServerProcessId;
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    /// A name that no other user can guess: the hash of the time and the
    /// process id, with the random keys of `RandomState`.
    pub(super) fn random_name() -> String {
        use std::hash::{BuildHasher, Hasher};
        let time = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |time| time.as_nanos());
        let mut parts = [0_u64; 2];
        for (index, part) in parts.iter_mut().enumerate() {
            let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
            hasher.write_u128(time);
            hasher.write_u32(std::process::id());
            hasher.write_usize(index);
            *part = hasher.finish();
        }
        format!("{:016x}{:016x}", parts[0], parts[1])
    }

    /// The free instances of the pipe that the engine keeps. A client takes
    /// one at once, also while the engine is busy and does not accept, and
    /// the engine replaces each one that a client takes.
    pub(super) const FREE: usize = 4;

    /// The time that a client waits for a free instance of the pipe of an
    /// engine that runs: as long as an engine has to answer `hello`.
    const BUSY_WAIT: Duration = Duration::from_secs(10);

    /// Makes one instance of the pipe, which only its owner and the system
    /// can open.
    pub(super) fn instance(name: &str, first: bool) -> io::Result<NamedPipeServer> {
        // A protected DACL: full access for the owner and for the system.
        let sddl: Vec<u16> = "D:P(A;;GA;;;OW)(A;;GA;;;SY)\0".encode_utf16().collect();
        let mut descriptor: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
        // SAFETY: the string ends with a zero, and the function writes a new
        // descriptor that this function frees with LocalFree.
        let made = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut descriptor,
                std::ptr::null_mut(),
            )
        };
        if made == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor,
            bInheritHandle: 0,
        };
        // SAFETY: the attributes and their descriptor stay valid during the
        // call, and the pipe keeps its own copy of the descriptor.
        let server = unsafe {
            ServerOptions::new()
                .first_pipe_instance(first)
                .reject_remote_clients(true)
                .create_with_security_attributes_raw(name, (&raw mut attributes).cast())
        };
        // SAFETY: the descriptor came from the conversion above.
        unsafe { LocalFree(descriptor) };
        server
    }

    /// Opens the pipe, and waits while each instance is busy, for at most
    /// [`BUSY_WAIT`].
    pub(super) async fn open(name: &str) -> io::Result<NamedPipeClient> {
        let deadline = tokio::time::Instant::now() + BUSY_WAIT;
        loop {
            match ClientOptions::new().open(name) {
                Err(error)
                    if error.raw_os_error() == Some(PIPE_BUSY)
                        && tokio::time::Instant::now() < deadline =>
                {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
                other => return other,
            }
        }
    }

    /// The process id of the server of a pipe.
    pub(super) fn server_process(client: &NamedPipeClient) -> io::Result<u32> {
        let mut process = 0_u32;
        // SAFETY: the handle is the open handle of the client.
        let found = unsafe { GetNamedPipeServerProcessId(client.as_raw_handle(), &mut process) };
        if found == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(process)
    }

    /// Whether a process runs as the user of this process.
    ///
    /// Fails when the process or its token cannot be read, for example
    /// because another user runs it, so that a failed check refuses the pipe.
    pub(super) fn runs_as_this_user(process: u32) -> io::Result<bool> {
        // SAFETY: OpenProcess takes any id, and returns null when it fails.
        let other = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, process) };
        if other.is_null() {
            return Err(io::Error::last_os_error());
        }
        let other = Owned(other);
        // SAFETY: GetCurrentProcess returns a handle that needs no closing.
        let this = unsafe { GetCurrentProcess() };
        Ok(user_of(other.0)? == user_of(this)?)
    }

    /// A handle that closes when it drops.
    struct Owned(HANDLE);

    impl Drop for Owned {
        fn drop(&mut self) {
            // SAFETY: the handle is open, and only this value closes it.
            unsafe { CloseHandle(self.0) };
        }
    }

    /// The bytes of the security identifier of the user of a process.
    fn user_of(process: HANDLE) -> io::Result<Vec<u8>> {
        let mut token: HANDLE = std::ptr::null_mut();
        // SAFETY: the process handle is open, and the call writes the token.
        if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let token = Owned(token);
        let mut size = 0_u32;
        // SAFETY: a first call with no buffer only writes the size it needs.
        unsafe { GetTokenInformation(token.0, TokenUser, std::ptr::null_mut(), 0, &mut size) };
        // A buffer of u64 keeps the pointers of TOKEN_USER aligned.
        let mut buffer = vec![0_u64; (size as usize).div_ceil(8)];
        // SAFETY: the buffer has `size` bytes at least.
        let read = unsafe {
            GetTokenInformation(
                token.0,
                TokenUser,
                buffer.as_mut_ptr().cast(),
                size,
                &mut size,
            )
        };
        if read == 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: the call wrote a TOKEN_USER at the start of the buffer, and
        // its SID points into the same buffer.
        let sid = unsafe { (*buffer.as_ptr().cast::<TOKEN_USER>()).User.Sid };
        // SAFETY: the SID is valid while the buffer lives.
        let length = unsafe { GetLengthSid(sid) } as usize;
        // SAFETY: the SID has `length` bytes.
        Ok(unsafe { std::slice::from_raw_parts(sid.cast::<u8>(), length) }.to_vec())
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::path::PathBuf;

    use super::unix_folder;
    use crate::PROFILE_DIR;

    #[test]
    fn the_folder_of_a_user_keeps_the_socket_path_short() {
        let long = PathBuf::from(format!("/{}", "a".repeat(100)));
        let run = Some(PathBuf::from("/run/user/1000"));
        let tmp = PathBuf::from("/var/tmp");
        let socket = "engine-0.3.0.sock";
        assert_eq!(
            unix_folder(run.clone(), tmp.clone(), 1000, socket),
            PathBuf::from("/run/user/1000").join(PROFILE_DIR)
        );
        assert_eq!(
            unix_folder(Some("relative".into()), tmp.clone(), 1000, socket),
            PathBuf::from("/var/tmp").join(format!("{PROFILE_DIR}-1000"))
        );
        assert_eq!(
            unix_folder(Some(long.clone()), tmp, 1000, socket),
            PathBuf::from("/var/tmp").join(format!("{PROFILE_DIR}-1000"))
        );
        assert_eq!(
            unix_folder(None, long, 1000, socket),
            PathBuf::from("/tmp").join(format!("{PROFILE_DIR}-1000"))
        );
    }

    #[test]
    fn mail_creates_private_parents_and_reports_the_first_writable_one() {
        use std::fs::{Permissions, set_permissions};
        use std::os::unix::fs::{MetadataExt, PermissionsExt};

        let base = tempfile::Builder::new()
            .permissions(Permissions::from_mode(0o700))
            .tempdir_in("/tmp")
            .unwrap();
        let local = base.path().canonicalize().unwrap().join("user's data");
        let share = local.join("share");
        let profile = share.join(PROFILE_DIR);
        let mail = profile.join("mail");
        assert_eq!(super::private_folder(&mail).unwrap(), mail);
        for folder in [&local, &share, &profile, &mail] {
            assert_eq!(folder.metadata().unwrap().mode() & 0o777, 0o700);
        }

        set_permissions(&local, Permissions::from_mode(0o775)).unwrap();
        let error = super::private_folder(&mail).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::PermissionDenied);
        let message = error.to_string();
        assert!(!message.contains("XDG_RUNTIME_DIR"), "{message}");
        let command = message.split('`').nth(1).unwrap();
        assert_eq!(
            shell_words::split(command).unwrap(),
            ["chmod", "go-w", local.to_str().unwrap()]
        );
        assert_eq!(local.metadata().unwrap().mode() & 0o777, 0o775);

        set_permissions(&local, Permissions::from_mode(0o755)).unwrap();
        set_permissions(&mail, Permissions::from_mode(0o755)).unwrap();
        let error = super::private_folder(&mail).unwrap_err();
        assert!(error.to_string().contains("chmod go-rwx"), "{error}");
    }

    #[test]
    fn the_walk_does_not_follow_a_link() {
        use std::os::unix::fs::PermissionsExt;
        let base = tempfile::tempdir().unwrap();
        let base = base.path().canonicalize().unwrap();
        let safe = base.join("safe");
        std::fs::create_dir(&safe).unwrap();
        std::fs::create_dir(safe.join("run")).unwrap();
        std::fs::set_permissions(safe.join("run"), std::fs::Permissions::from_mode(0o700)).unwrap();
        // SAFETY: geteuid has no preconditions and cannot fail.
        let user = unsafe { libc::geteuid() };
        super::walk(&safe.join("run"), user, super::Others::Nothing).unwrap();

        // A link in place of a folder, as another user could put it after the
        // path became canonical, makes the walk fail.
        std::os::unix::fs::symlink(&safe, base.join("link")).unwrap();
        let refused =
            super::walk(&base.join("link").join("run"), user, super::Others::Nothing).unwrap_err();
        assert_eq!(refused.kind(), std::io::ErrorKind::PermissionDenied);
        assert!(!refused.to_string().contains("chmod"));
    }

    #[test]
    fn a_short_link_to_a_long_folder_does_not_fit() {
        let base = tempfile::tempdir().unwrap();
        let long = base.path().join("a".repeat(100));
        std::fs::create_dir(&long).unwrap();
        let link = base.path().join("l");
        std::os::unix::fs::symlink(&long, &link).unwrap();
        let tmp = PathBuf::from("/var/tmp");
        assert_eq!(
            unix_folder(Some(link), tmp, 1000, "engine-0.3.0.sock"),
            PathBuf::from("/var/tmp").join(format!("{PROFILE_DIR}-1000"))
        );
    }
}

#[cfg(all(test, windows))]
mod pipe_tests {
    use std::time::Duration;

    use super::{Endpoint, pipe};

    /// The free instances let clients in while the engine accepts nothing,
    /// and a client that finds each instance taken waits for the next one
    /// longer than a busy engine needs to accept again.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_client_waits_for_a_free_instance_while_the_engine_is_busy() {
        let folder = tempfile::tempdir().unwrap();
        let endpoint = Endpoint::in_folder(folder.path().join("vvorkflow"));
        endpoint.prepare().unwrap();
        let mut listener = endpoint.bind().unwrap();

        let mut clients = Vec::new();
        for _ in 0..pipe::FREE {
            clients.push(endpoint.connect().await.unwrap());
        }
        let waiting = tokio::spawn({
            let endpoint = endpoint.clone();
            async move { endpoint.connect().await }
        });
        tokio::time::sleep(Duration::from_millis(1500)).await;
        assert!(
            !waiting.is_finished(),
            "the client did not wait for a free instance"
        );

        let _accepted = listener.accept().await.unwrap();
        let client = tokio::time::timeout(Duration::from_secs(5), waiting)
            .await
            .expect("the client got the next instance")
            .unwrap();
        client.unwrap();
    }
}
