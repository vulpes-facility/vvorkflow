//! The files of the mail history: one encrypted shard for each agent ledger
//! and each room log, a key that never leaves this OS profile, and a lock that
//! orders the changes of all engines of the profile, also during a handover.
use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use ring::{
    aead, hmac,
    rand::{SecureRandom, SystemRandom},
};
use serde::de::DeserializeOwned;
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    time::SystemTime,
};

const VERSION: u8 = 1;
const NONCE: usize = 12;

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Kind {
    Agent,
    Room,
}

impl Kind {
    fn prefix(self) -> &'static str {
        match self {
            Kind::Agent => "agent-",
            Kind::Room => "room-",
        }
    }
}

/// A shard expires what is older than a day and keeps its own limits.
pub(super) trait Shard: Serialize + DeserializeOwned + Default {
    fn prune(&mut self, now: u64);
    fn is_empty(&self) -> bool;
}

pub(in super::super) struct Store {
    folder: PathBuf,
    key: aead::LessSafeKey,
    names: hmac::Key,
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn lock(folder: &Path, shared: bool) -> io::Result<fs::File> {
    let file = fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(folder.join("history.lock"))?;
    if shared {
        file.lock_shared()?;
    } else {
        file.lock()?;
    }
    Ok(file)
}

fn private_folder(folder: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(folder)
    }
    #[cfg(not(unix))]
    fs::create_dir_all(folder)
}

impl Store {
    pub(super) fn open(folder: PathBuf, secret: &[u8; 32]) -> io::Result<Self> {
        private_folder(&folder)?;
        let derive = |label: &[u8]| hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, secret), label);
        let key = aead::UnboundKey::new(
            &aead::CHACHA20_POLY1305,
            derive(b"vvorkflow/history/key/v1").as_ref(),
        )
        .map_err(|_| io::Error::other("Invalid mail history key."))?;
        Ok(Self {
            key: aead::LessSafeKey::new(key),
            names: hmac::Key::new(
                hmac::HMAC_SHA256,
                derive(b"vvorkflow/history/names/v1").as_ref(),
            ),
            folder,
        })
    }

    /// The name of a shard reveals neither the address nor the room.
    pub(super) fn path(&self, kind: Kind, id: &str) -> PathBuf {
        let tag = hmac::sign(&self.names, format!("{}\0{id}", kind.prefix()).as_bytes());
        self.folder
            .join(format!("{}{}", kind.prefix(), hex(&tag.as_ref()[..16])))
    }

    fn lock(&self, shared: bool) -> io::Result<fs::File> {
        lock(&self.folder, shared)
    }

    // The name is the associated data, so a shard cannot replace another.
    fn read<T: Shard>(&self, path: &Path) -> io::Result<Option<T>> {
        let mut data = match fs::read(path) {
            Ok(data) => data,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e),
        };
        let name = path.file_name().unwrap_or_default().as_encoded_bytes();
        if data.len() < 1 + NONCE + aead::CHACHA20_POLY1305.tag_len() || data[0] != VERSION {
            return Err(io::Error::other("Unknown mail history shard."));
        }
        let mut body = data.split_off(1 + NONCE);
        let nonce = aead::Nonce::try_assume_unique_for_key(&data[1..])
            .map_err(|_| io::Error::other("Invalid mail history nonce."))?;
        let plain = self
            .key
            .open_in_place(nonce, aead::Aad::from(name), &mut body)
            .map_err(|_| io::Error::other("A mail history shard cannot be read."))?;
        serde_json::from_slice(plain)
            .map(Some)
            .map_err(io::Error::other)
    }

    fn write<T: Shard>(&self, path: &Path, value: &T) -> io::Result<()> {
        if value.is_empty() {
            return match fs::remove_file(path) {
                Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
                _ => Ok(()),
            };
        }
        let mut nonce = [0u8; NONCE];
        SystemRandom::new()
            .fill(&mut nonce)
            .map_err(|_| io::Error::other("Cannot encrypt the mail history."))?;
        let mut body = serde_json::to_vec(value).map_err(io::Error::other)?;
        let name = path.file_name().unwrap_or_default().as_encoded_bytes();
        self.key
            .seal_in_place_append_tag(
                aead::Nonce::assume_unique_for_key(nonce),
                aead::Aad::from(name),
                &mut body,
            )
            .map_err(|_| io::Error::other("Cannot encrypt the mail history."))?;
        let mut file = tempfile::NamedTempFile::new_in(&self.folder)?;
        file.write_all(&[VERSION])?;
        file.write_all(&nonce)?;
        file.write_all(&body)?;
        file.as_file().sync_all()?;
        file.persist(path).map_err(|e| e.error)?;
        Ok(())
    }

    /// Reads a shard as it is now, without its expired part.
    #[cfg(test)]
    pub(super) fn get<T: Shard>(&self, kind: Kind, id: &str, now: u64) -> io::Result<T> {
        let _lock = self.lock(true)?;
        let mut value: T = self.read(&self.path(kind, id))?.unwrap_or_default();
        value.prune(now);
        Ok(value)
    }

    /// One change of a shard under the lock: read, expire, change, limit and
    /// write. A shard that cannot be read starts again empty.
    pub(super) fn update<T: Shard, R>(
        &self,
        kind: Kind,
        id: &str,
        now: u64,
        change: impl FnOnce(&mut T) -> R,
    ) -> io::Result<R> {
        let _lock = self.lock(false)?;
        let path = self.path(kind, id);
        let mut value: T = self.read(&path).ok().flatten().unwrap_or_default();
        value.prune(now);
        let result = change(&mut value);
        value.prune(now);
        self.write(&path, &value)?;
        if !value.is_empty() {
            self.limit(&path)?;
        }
        Ok(result)
    }

    fn shards(&self) -> io::Result<Vec<(Kind, PathBuf, u64, SystemTime)>> {
        let mut shards = Vec::new();
        for entry in fs::read_dir(&self.folder)? {
            let entry = entry?;
            let name = entry.file_name();
            let name = name.to_string_lossy();
            let Some(kind) = [Kind::Agent, Kind::Room]
                .into_iter()
                .find(|kind| name.starts_with(kind.prefix()))
            else {
                continue;
            };
            let meta = entry.metadata()?;
            shards.push((kind, entry.path(), meta.len(), meta.modified()?));
        }
        // The least recently changed first, and the room logs before the
        // agent ledgers, which keep the unacknowledged mail.
        shards.sort_by_key(|(kind, _, _, modified)| (*kind == Kind::Agent, *modified));
        Ok(shards)
    }

    // The number of rooms and the size of all shards have limits. Drop whole
    // shards, never the one that this change just wrote.
    fn limit(&self, current: &Path) -> io::Result<()> {
        let shards = self.shards()?;
        let mut rooms = shards.iter().filter(|s| s.0 == Kind::Room).count();
        let mut total: u64 = shards.iter().map(|s| s.2).sum();
        for (kind, path, size, _) in &shards {
            if path == current {
                continue;
            }
            let excess_room = *kind == Kind::Room && rooms > ROOMS;
            if !excess_room && total <= TOTAL_BYTES {
                continue;
            }
            fs::remove_file(path)?;
            total -= size;
            rooms -= usize::from(*kind == Kind::Room);
        }
        Ok(())
    }

    /// Expires each shard once when the engine starts to use the history.
    pub(super) fn sweep(&self, now: u64) -> io::Result<()> {
        let _lock = self.lock(false)?;
        for (kind, path, _, _) in self.shards()? {
            match kind {
                Kind::Agent => self.expire::<Ledger>(&path, now),
                Kind::Room => self.expire::<RoomLog>(&path, now),
            }?;
        }
        Ok(())
    }

    fn expire<T: Shard>(&self, path: &Path, now: u64) -> io::Result<()> {
        let mut value: T = self.read(path).ok().flatten().unwrap_or_default();
        value.prune(now);
        self.write(path, &value)
    }
}

/// The key of the history follows the device identity: the system
/// credential store on Windows, and a private file on macOS and Linux, so
/// that a headless Linux engine also has it. An isolated endpoint keeps it in
/// its own folder.
pub(super) fn secret(endpoint: &crate::Endpoint, folder: &Path) -> io::Result<[u8; 32]> {
    private_folder(folder)?;
    // Two engines can start at once. Both must use the key that wins.
    let _lock = lock(folder, false)?;
    #[cfg(windows)]
    if crate::Endpoint::of_user().is_ok_and(|user| user.folder() == endpoint.folder()) {
        return system_secret();
    }
    let _ = endpoint;
    file_secret(&folder.join("history.key"))
}

fn generate() -> io::Result<[u8; 32]> {
    let mut bytes = [0u8; 32];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| io::Error::other("Cannot generate the mail history key."))?;
    Ok(bytes)
}

#[cfg(windows)]
fn system_secret() -> io::Result<[u8; 32]> {
    let entry =
        keyring::Entry::new(crate::PROFILE_DIR, "mail-history").map_err(io::Error::other)?;
    let text = match entry.get_password() {
        Ok(text) => text,
        Err(keyring::Error::NoEntry) => {
            let text = STANDARD.encode(generate()?);
            entry.set_password(&text).map_err(io::Error::other)?;
            text
        }
        Err(e) => return Err(io::Error::other(e)),
    };
    decode(&text)
}

fn decode(text: &str) -> io::Result<[u8; 32]> {
    STANDARD
        .decode(text)
        .ok()
        .and_then(|bytes| bytes.try_into().ok())
        .ok_or_else(|| io::Error::other("Invalid mail history key."))
}

// Never overwrite a key that exists: the shards need it.
fn file_secret(path: &Path) -> io::Result<[u8; 32]> {
    if !path.try_exists()? {
        let mut file = tempfile::NamedTempFile::new_in(path.parent().unwrap_or(Path::new(".")))?;
        file.write_all(STANDARD.encode(generate()?).as_bytes())?;
        file.as_file().sync_all()?;
        if let Err(err) = file.persist_noclobber(path)
            && err.error.kind() != io::ErrorKind::AlreadyExists
        {
            return Err(err.error);
        }
    }
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_file() {
        return Err(io::Error::other("Invalid mail history key file."));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o077 != 0 {
            return Err(io::Error::other("The mail history key must be private."));
        }
    }
    decode(fs::read_to_string(path)?.trim())
}
