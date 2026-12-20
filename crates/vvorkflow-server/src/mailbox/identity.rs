//! A conversation address survives the run. The key belongs to this OS
//! profile, independent of the engine version and the lifetime of its socket.
use super::*;
use crate::Endpoint;
use ring::{
    hmac,
    rand::{SecureRandom, SystemRandom},
};
use std::{
    io::{self, Write},
    path::PathBuf,
};

pub(super) fn directory(endpoint: &Endpoint) -> io::Result<PathBuf> {
    // Standalone endpoints (including isolated test engines) have their own
    // private profile. Unix runtime directories may be erased at logout.
    #[cfg(unix)]
    if Endpoint::of_user().is_ok_and(|user| user.folder() == endpoint.folder()) {
        let base = dirs::data_local_dir()
            .ok_or_else(|| io::Error::other("Missing local data directory."))?;
        let parent = base.join(crate::PROFILE_DIR);
        std::fs::create_dir_all(&parent)?;
        let profile = Endpoint::in_folder(parent.join("mail"));
        profile.prepare().map_err(io::Error::other)?;
        return profile.check();
    }
    endpoint.check()
}

fn key(endpoint: &Endpoint) -> io::Result<hmac::Key> {
    let directory = directory(endpoint)?;
    let path = directory.join("agent-identity.key");
    if !path.try_exists()? {
        let mut bytes = [0u8; 32];
        SystemRandom::new()
            .fill(&mut bytes)
            .map_err(|_| io::Error::other("Cannot generate mail identity."))?;
        let mut file = tempfile::NamedTempFile::new_in(directory)?;
        file.write_all(&bytes)?;
        file.as_file().sync_all()?;
        // Two versions can start at once. Both must read the winning key.
        if let Err(err) = file.persist_noclobber(&path)
            && err.error.kind() != io::ErrorKind::AlreadyExists
        {
            return Err(err.error);
        }
    }
    let metadata = std::fs::symlink_metadata(&path)?;
    if !metadata.is_file() || metadata.len() != 32 {
        return Err(io::Error::other("Invalid mail identity file."));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o077 != 0 {
            return Err(io::Error::other("Mail identity file must be private."));
        }
    }
    let bytes: [u8; 32] = std::fs::read(path)?
        .try_into()
        .map_err(|_| io::Error::other("Invalid mail identity."))?;
    Ok(hmac::Key::new(hmac::HMAC_SHA256, &bytes))
}

pub(super) fn address(endpoint: &Endpoint, agent: Agent, native: Uuid) -> io::Result<Uuid> {
    let mut mac = hmac::Context::with_key(&key(endpoint)?);
    mac.update(b"vvorkflow/agent/v1\0");
    mac.update(match agent {
        Agent::Claude => b"claude",
        Agent::Codex => b"codex",
        Agent::Agy => b"agy",
    });
    mac.update(native.as_bytes());
    let mut bytes = [0; 16];
    bytes.copy_from_slice(&mac.sign().as_ref()[..16]);
    Ok(uuid::Builder::from_custom_bytes(bytes).into_uuid())
}

pub(super) fn pending_path(
    endpoint: &Endpoint,
    address: Uuid,
    workspace: &str,
) -> io::Result<PathBuf> {
    let mut mac = hmac::Context::with_key(&key(endpoint)?);
    mac.update(b"vvorkflow/pending/v1\0");
    mac.update(address.as_bytes());
    mac.update(workspace.as_bytes());
    let tag = mac.sign();
    let digest = Sha256::digest(tag.as_ref());
    Ok(directory(endpoint)?.join(format!("pending-{digest:x}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn address_depends_only_on_profile_harness_and_conversation() {
        #[cfg(unix)]
        let base = tempfile::tempdir_in("/tmp").unwrap();
        #[cfg(windows)]
        let base = tempfile::tempdir().unwrap();
        let first = Endpoint::in_folder(base.path().join("first"));
        let other = Endpoint::in_folder(base.path().join("other"));
        first.prepare().unwrap();
        other.prepare().unwrap();
        let native = Uuid::new_v4();
        let ids = std::thread::scope(|scope| {
            let a = scope.spawn(|| address(&first, Agent::Codex, native).unwrap());
            let b =
                scope.spawn(|| address(&first.of_version("2.0.0"), Agent::Codex, native).unwrap());
            (a.join().unwrap(), b.join().unwrap())
        });
        assert_eq!(ids.0, ids.1);
        assert_ne!(ids.0, native);
        assert_ne!(ids.0, address(&other, Agent::Codex, native).unwrap());
        assert_ne!(ids.0, address(&first, Agent::Claude, native).unwrap());
        assert_ne!(
            ids.0,
            address(&first, Agent::Codex, Uuid::new_v4()).unwrap()
        );
        let path = first.folder().join("agent-identity.key");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(path.metadata().unwrap().permissions().mode() & 0o077, 0);
        }
        std::fs::write(&path, b"corrupt").unwrap();
        assert!(address(&first, Agent::Codex, native).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"corrupt");
    }
}
