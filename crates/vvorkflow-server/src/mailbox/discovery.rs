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
    let mut temp = tempfile::NamedTempFile::new_in(folder)?;
    serde_json::to_writer(&mut temp, pointer)?;
    temp.persist(folder.join(name))?;
    Ok(())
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
