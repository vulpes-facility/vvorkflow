//! The private settings files of the engine beside `listener.json`: the
//! launch policy, the commands of the owner, the agent catalog and the last usage reports
//! (`docs/architecture/limits.md`). They
//! are never in a project or in the settings of a workspace. On macOS and
//! Linux, the folder and each folder above it belong to this user or root,
//! and no other user can change them (0700 when the engine makes the
//! folder); each file is 0600. A read and a write check the folders the same
//! way, and a read refuses a link (`O_NOFOLLOW`) and a file that other users
//! can read. On Windows, the
//! folder of the profile is private to the user, and a read opens a link
//! itself, which is not a regular file.
use serde::{Serialize, de::DeserializeOwned};
use std::path::Path;

/// The folder and the name of the file at `path`.
fn parts(path: &Path) -> Result<(&Path, &std::ffi::OsStr), String> {
    let folder = path
        .parent()
        .ok_or_else(|| format!("{} has no folder.", path.display()))?;
    let name = path
        .file_name()
        .ok_or_else(|| format!("{} has no name.", path.display()))?;
    Ok((folder, name))
}

/// The value of the JSON file at `path`, or none when no file is there.
pub(crate) fn read<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, String> {
    read_limited(path, u64::MAX)
}

/// Enforce the byte limit on the checked, open file before parsing it.
pub(crate) fn read_limited<T: DeserializeOwned>(
    path: &Path,
    limit: u64,
) -> Result<Option<T>, String> {
    let (folder, name) = parts(path)?;
    #[cfg(unix)]
    let Some(folder) =
        crate::endpoint::existing_owned_folder(folder).map_err(|e| failure(path, e))?
    else {
        return Ok(None);
    };
    let checked = folder.join(name);
    let Some(data) = crate::secret::read_private(&checked, limit).map_err(|e| failure(path, e))?
    else {
        return Ok(None);
    };
    serde_json::from_slice(&data)
        .map(Some)
        .map_err(|e| failure(path, e))
}

/// Writes `value` to the JSON file at `path` at once: a new private file in
/// the same folder takes the place of the old one, so a reader never sees
/// half of it.
pub(crate) fn write(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let (folder, name) = parts(path)?;
    #[cfg(unix)]
    let folder = crate::endpoint::owned_folder(folder).map_err(|e| failure(path, e))?;
    #[cfg(not(unix))]
    let folder = {
        std::fs::create_dir_all(folder).map_err(|e| failure(path, e))?;
        folder.to_path_buf()
    };
    // The new file is 0600 on Unix.
    let mut bytes = serde_json::to_vec_pretty(value).map_err(|e| failure(path, e))?;
    bytes.push(b'\n');
    crate::atomic_file::write(&folder.join(name), &bytes).map_err(|e| failure(path, e))
}

fn failure(path: &Path, error: impl std::fmt::Display) -> String {
    format!("{}: {error}", path.display())
}

#[cfg(all(test, unix))]
pub(super) mod tests {
    use super::*;
    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    #[test]
    fn a_private_file_is_0600_and_a_link_or_an_exposed_file_is_refused() {
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join("config");
        let path = folder.join("agent-launch.json");
        assert_eq!(read::<serde_json::Value>(&path).unwrap(), None);
        write(&path, &serde_json::json!({"enabled": true})).unwrap();
        assert_eq!(std::fs::metadata(&folder).unwrap().mode() & 0o777, 0o700);
        assert_eq!(std::fs::metadata(&path).unwrap().mode() & 0o777, 0o600);
        assert_eq!(
            read::<serde_json::Value>(&path).unwrap(),
            Some(serde_json::json!({"enabled": true}))
        );
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(read::<serde_json::Value>(&path).is_err());
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
        let target = folder.join("target.json");
        std::fs::rename(&path, &target).unwrap();
        std::os::unix::fs::symlink(&target, &path).unwrap();
        assert!(read::<serde_json::Value>(&path).is_err());
        // A write replaces the link itself, and never writes through it.
        write(&path, &serde_json::json!({"enabled": false})).unwrap();
        assert!(
            !std::fs::symlink_metadata(&path)
                .unwrap()
                .file_type()
                .is_symlink()
        );
        assert_eq!(
            std::fs::read_to_string(&target).unwrap().trim(),
            "{\n  \"enabled\": true\n}"
        );
        // A folder that another user can write is refused.
        std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o777)).unwrap();
        assert!(write(&path, &serde_json::json!({})).is_err());
    }

    /// A good file in a folder that another user can change, or in a folder
    /// that is a link: each read refuses it, as each write does.
    pub(crate) fn exposed_folders(
        name: &str,
        value: &serde_json::Value,
    ) -> Vec<(tempfile::TempDir, std::path::PathBuf)> {
        let open = tempfile::tempdir().unwrap();
        let shared = open.path().join("config");
        write(&shared.join(name), value).unwrap();
        std::fs::set_permissions(&shared, std::fs::Permissions::from_mode(0o777)).unwrap();
        let linked = tempfile::tempdir().unwrap();
        let real = linked.path().join("real");
        write(&real.join(name), value).unwrap();
        std::os::unix::fs::symlink(&real, linked.path().join("config")).unwrap();
        let config = linked.path().join("config");
        vec![(open, shared.join(name)), (linked, config.join(name))]
    }

    #[test]
    fn a_read_checks_the_folder_as_a_write_does() {
        let value = serde_json::json!({"enabled": true});
        for (_root, path) in exposed_folders("agent-launch.json", &value) {
            assert!(
                read::<serde_json::Value>(&path).is_err(),
                "{}",
                path.display()
            );
            assert!(write(&path, &value).is_err(), "{}", path.display());
        }
        // No folder is no file.
        let root = tempfile::tempdir().unwrap();
        let missing = root.path().join("none").join("agent-launch.json");
        assert_eq!(read::<serde_json::Value>(&missing).unwrap(), None);
    }
}
