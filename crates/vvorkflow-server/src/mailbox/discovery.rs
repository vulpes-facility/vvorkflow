//! The workspace supplies a profile, never a socket path. A detached hook
//! first looks up the profile that published its version of the CLI.
use crate::Endpoint;
use serde::{Deserialize, Serialize};
use std::{fs, io, path::Path};

#[derive(Serialize, Deserialize)]
struct Pointer {
    profile: String,
    version: String,
    debug: bool,
}

pub(super) struct Target {
    pub endpoint: Endpoint,
    pub profile: Option<String>,
}

fn standalone(ep: &Endpoint) -> String {
    format!("standalone-{}", ep.name())
}

fn valid(key: &str) -> bool {
    key.len() == 64 && key.bytes().all(|c| c.is_ascii_hexdigit())
}

fn write(folder: &Path, name: &str, pointer: &Pointer) -> io::Result<()> {
    let path = folder.join(name);
    let staged = crate::atomic_file::Staged::new(&path, &serde_json::to_vec(pointer)?)?;
    #[cfg(windows)]
    return replace_after_readers(&path, staged);
    #[cfg(not(windows))]
    staged.replace(&path)
}

/// A hook can still have the old pointer open when the primary changes.
/// Only retry the rename. Never remove the pointer or rewrite its bytes.
#[cfg(windows)]
fn replace_after_readers(path: &Path, mut staged: crate::atomic_file::Staged) -> io::Result<()> {
    use windows_sys::Win32::Foundation::{ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION};
    for delay in [2, 4, 8, 16, 32, 64, 128] {
        match staged.try_replace(path) {
            Ok(()) => return Ok(()),
            Err((error, file)) => {
                if !matches!(
                    error.raw_os_error().map(|code| code as u32),
                    Some(ERROR_ACCESS_DENIED | ERROR_SHARING_VIOLATION)
                ) {
                    return Err(error);
                }
                staged = file;
                std::thread::sleep(std::time::Duration::from_millis(delay));
            }
        }
    }
    staged.replace(path)
}

fn alias(ep: &Endpoint) -> String {
    format!("mail-profile-{}.json", ep.name())
}

pub(crate) fn publish(ep: &Endpoint, profile: Option<&str>) -> io::Result<String> {
    let folder = ep.check()?;
    let key = profile.map(str::to_owned).unwrap_or_else(|| standalone(ep));
    let pointer = Pointer {
        profile: key.clone(),
        version: ep
            .name()
            .strip_prefix("engine-")
            .ok_or(io::ErrorKind::InvalidInput)?
            .into(),
        debug: cfg!(debug_assertions),
    };
    write(&folder, &format!("primary-{key}.json"), &pointer)?;
    write(&folder, &alias(ep), &pointer)?;
    Ok(key)
}

fn read(path: &Path) -> io::Result<Option<Pointer>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

pub(super) fn resolve(ep: Endpoint, selected: Option<String>) -> io::Result<Target> {
    let fallback = || Target {
        endpoint: ep.clone(),
        profile: None,
    };
    let folder = match ep.check() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(fallback()),
        other => other?,
    };
    let key = match selected.filter(|s| !s.is_empty()) {
        Some(key) => key,
        None => match read(&folder.join(alias(&ep)))? {
            Some(alias) if alias.debug == cfg!(debug_assertions) => alias.profile,
            _ => return Ok(fallback()),
        },
    };
    let managed = valid(&key);
    if !managed && key != standalone(&ep) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let Some(pointer) = read(&folder.join(format!("primary-{key}.json")))? else {
        return Ok(fallback());
    };
    if pointer.profile != key
        || pointer.debug != cfg!(debug_assertions)
        || semver::Version::parse(&pointer.version).is_err()
        || (!managed && ep.of_version(&pointer.version).name() != ep.name())
    {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(Target {
        endpoint: ep.of_version(&pointer.version),
        profile: managed.then_some(key),
    })
}

pub(super) fn target() -> Result<Target, String> {
    let selected = std::env::var_os("VVORKFLOW_PROFILE")
        .map(|s| s.into_string().map_err(|_| "Invalid workspace profile."))
        .transpose()?;
    resolve(Endpoint::of_user()?, selected).map_err(|e| format!("Cannot find the mail engine: {e}"))
}

pub(super) fn endpoint() -> Result<Endpoint, String> {
    Ok(target()?.endpoint)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    fn reader(path: &Path) -> fs::File {
        use std::os::windows::fs::OpenOptionsExt;
        // Hold a read handle without delete sharing, even on a volume
        // where the default sharing mode permits a rename.
        fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(path)
            .unwrap()
    }

    #[cfg(windows)]
    #[test]
    fn both_mail_pointers_wait_for_a_reader_on_windows() {
        fn reading(path: &Path, publish: impl FnOnce()) {
            let open = reader(path);
            std::thread::scope(|scope| {
                scope.spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(40));
                    drop(open);
                });
                publish();
            });
        }
        let dir = tempfile::tempdir().unwrap();
        let old = Endpoint::in_folder(dir.path().join("run")).of_version("0.16.0");
        old.prepare().unwrap();
        let new = old.of_version("0.17.0");
        let key = "a".repeat(64);
        publish(&old, Some(&key)).unwrap();
        reading(&old.folder().join(format!("primary-{key}.json")), || {
            publish(&new, Some(&key)).unwrap();
        });
        assert_eq!(
            resolve(old.clone(), None).unwrap().endpoint.name(),
            new.name()
        );
        let other = "b".repeat(64);
        reading(&new.folder().join(alias(&new)), || {
            publish(&new, Some(&other)).unwrap();
        });
        assert_eq!(resolve(new.clone(), None).unwrap().profile, Some(other));
        assert_eq!(resolve(old, None).unwrap().profile, Some(key));
    }

    #[cfg(windows)]
    #[test]
    fn a_persistent_refusal_keeps_the_old_mail_pointer_and_returns_the_error() {
        let dir = tempfile::tempdir().unwrap();
        let old = Endpoint::in_folder(dir.path().join("run")).of_version("0.16.0");
        old.prepare().unwrap();
        let new = old.of_version("0.17.0");
        let key = "a".repeat(64);
        publish(&old, Some(&key)).unwrap();
        let path = old.folder().join(format!("primary-{key}.json"));
        let before = fs::read(&path).unwrap();
        let open = reader(&path);
        let failed = publish(&new, Some(&key)).unwrap_err();
        assert!(matches!(failed.raw_os_error(), Some(5 | 32)), "{failed}");
        assert_eq!(fs::read(&path).unwrap(), before);
        assert_eq!(
            resolve(old.clone(), None).unwrap().endpoint.name(),
            old.name()
        );
        assert!(!new.folder().join(alias(&new)).exists());
        drop(open);
        publish(&new, Some(&key)).unwrap();
        assert_eq!(resolve(old, None).unwrap().endpoint.name(), new.name());
    }

    #[test]
    fn workspace_and_detached_hooks_follow_the_profile_across_versions() {
        let dir = tempfile::tempdir().unwrap();
        let old = Endpoint::in_folder(dir.path().join("run")).of_version("0.16.0");
        old.prepare().unwrap();
        let key = "a".repeat(64);
        let new = old.of_version("0.17.0");
        assert_eq!(
            resolve(old.clone(), None).unwrap().endpoint.name(),
            old.name()
        );
        publish(&old, Some(&key)).unwrap();
        publish(&new, Some(&key)).unwrap();
        for selected in [None, Some(String::new()), Some(key.clone())] {
            let found = resolve(old.clone(), selected).unwrap();
            assert_eq!(found.endpoint.name(), new.name());
            assert_eq!(found.profile.as_ref(), Some(&key));
        }
        let other = old.of_version("0.18.0");
        let name = publish(&other, None).unwrap();
        assert_eq!(
            resolve(other.clone(), Some(name)).unwrap().endpoint.name(),
            other.name()
        );
        assert_eq!(
            resolve(old.clone(), None).unwrap().endpoint.name(),
            new.name()
        );
        assert!(resolve(old.clone(), Some("../unexpected".into())).is_err());
        let pointer = Pointer {
            profile: key.clone(),
            version: "0.18.0".into(),
            debug: !cfg!(debug_assertions),
        };
        write(old.folder(), &format!("primary-{key}.json"), &pointer).unwrap();
        assert!(resolve(old, Some(key)).is_err());
    }
}
