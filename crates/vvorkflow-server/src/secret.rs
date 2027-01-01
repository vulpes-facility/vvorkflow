//! A secret of this OS user that never leaves its profile: in the system
//! credential store on Windows, and on macOS and Linux in a file that only
//! this user can read. The device identity and the mail history use it.
use std::{
    io::{self, Read},
    path::Path,
};

/// The contents of the secret file at `path`. The first caller creates it
/// with `create`, and nothing replaces a file that exists. The checks use the
/// open file: a link is refused, and the file MUST be a regular file of this
/// user that no other user can read.
#[cfg(any(unix, feature = "host"))]
pub(crate) fn file(
    path: &Path,
    create: impl FnOnce() -> io::Result<Vec<u8>>,
) -> io::Result<Vec<u8>> {
    if !path.try_exists()? {
        if path
            .parent()
            .is_none_or(|folder| folder.as_os_str().is_empty())
        {
            return Err(io::Error::other("A secret needs a folder."));
        }
        let staged = crate::atomic_file::Staged::new(path, &create()?)?;
        // Two processes can start at once. Both must read the one that wins.
        if let Err(e) = staged.create(path)
            && e.kind() != io::ErrorKind::AlreadyExists
        {
            return Err(e);
        }
    }
    let mut data = Vec::new();
    open(path)?.read_to_end(&mut data)?;
    Ok(data)
}

/// The contents of the private file at `path`, with the checks of [`file`],
/// or none when no file is there.
#[cfg(feature = "host")]
pub(crate) fn read_private(path: &Path, limit: u64) -> io::Result<Option<Vec<u8>>> {
    match open(path) {
        Ok(file) => {
            let mut data = Vec::new();
            file.take(limit.saturating_add(1)).read_to_end(&mut data)?;
            if data.len() as u64 > limit {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "Private file too large.",
                ));
            }
            Ok(Some(data))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn exposed() -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        "The secret must be private to this user.",
    )
}

#[cfg(unix)]
fn open(path: &Path) -> io::Result<std::fs::File> {
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let info = file.metadata()?;
    // SAFETY: geteuid has no preconditions and cannot fail.
    if !info.is_file() || info.mode() & 0o077 != 0 || info.uid() != unsafe { libc::geteuid() } {
        return Err(exposed());
    }
    Ok(file)
}

// The folder of the profile is private to the user. Open a link itself,
// which is not a regular file.
#[cfg(all(windows, feature = "host"))]
fn open(path: &Path) -> io::Result<std::fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    if !file.metadata()?.is_file() {
        return Err(exposed());
    }
    Ok(file)
}

/// The secret `name` in Windows Credential Manager. The lock lets one
/// process at a time read or create it.
#[cfg(all(windows, feature = "host"))]
pub(crate) fn system(
    lock: &Path,
    name: &str,
    create: impl FnOnce() -> io::Result<String>,
) -> io::Result<String> {
    let file = std::fs::File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(lock)?;
    file.lock()?;
    let entry = keyring::Entry::new(crate::PROFILE_DIR, name).map_err(io::Error::other)?;
    match entry.get_password() {
        Ok(data) => Ok(data),
        Err(keyring::Error::NoEntry) => {
            let data = create()?;
            entry.set_password(&data).map_err(io::Error::other)?;
            Ok(data)
        }
        Err(e) => Err(io::Error::other(e)),
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn a_secret_is_made_once_and_never_read_when_exposed_or_linked() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("secret");
        let first = file(&path, || Ok(b"first".to_vec())).unwrap();
        assert_eq!(first, b"first");
        assert_eq!(file(&path, || Ok(b"second".to_vec())).unwrap(), first);
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(file(&path, || Ok(b"second".to_vec())).is_err());
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
        // A link to a private file of the same user is refused too.
        let target = folder.path().join("target");
        std::fs::rename(&path, &target).unwrap();
        std::os::unix::fs::symlink(&target, &path).unwrap();
        assert!(file(&path, || Ok(b"second".to_vec())).is_err());
        assert_eq!(std::fs::read(&target).unwrap(), b"first");
    }
}
