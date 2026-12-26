//! The login user's command for the installed release. The package and the
//! archive share this link. Neither installation changes the desktop command.
use super::{ENGINE_VERSION, Layout, SERVER, error};
use rustix::fs::{
    AtFlags, Mode, OFlags, RenameFlags, mkdirat, open, openat, readlinkat, renameat, renameat_with,
    symlinkat, unlinkat,
};
use rustix::io::Errno;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::os::fd::OwnedFd;
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

const CONFLICT: &str = "Preserved ~/.local/bin/vvorkflow-server because it is not a managed link.";

enum Command {
    Missing,
    Managed(PathBuf),
    Foreign,
}

impl Layout {
    // Keep the directory open while changing the link. In particular, never
    // follow a redirect from ~/.local/bin to a system directory.
    fn user_bin(&self, create: bool) -> Result<Option<OwnedFd>, String> {
        let flags = OFlags::PATH | OFlags::DIRECTORY | OFlags::CLOEXEC;
        let mut dir = open(&self.home, flags, Mode::empty()).map_err(error)?;
        for name in [".local", "bin"] {
            if create {
                match mkdirat(&dir, name, Mode::from_raw_mode(0o755)) {
                    Ok(()) | Err(Errno::EXIST) => {}
                    Err(e) => return Err(format!("Cannot create ~/.local/bin: {e}")),
                }
            }
            dir = match openat(&dir, name, flags | OFlags::NOFOLLOW, Mode::empty()) {
                Ok(dir) => dir,
                Err(Errno::NOENT) if !create => return Ok(None),
                Err(e) => return Err(format!("Cannot open ~/.local/bin: {e}")),
            };
        }
        Ok(Some(dir))
    }

    // Compare the stored path, without following a foreign link. A release
    // may have been removed before the user repairs or removes its command.
    fn managed(&self, target: &Path) -> bool {
        let Some(version) = target
            .parent()
            .and_then(Path::file_name)
            .and_then(OsStr::to_str)
        else {
            return false;
        };
        semver::Version::parse(version).is_ok()
            && (target == self.binary(version, false)
                || target == self.binary(version, true)
                || target == Path::new("../lib/vvorkflow").join(version).join(SERVER))
    }

    fn command(&self, bin: &OwnedFd) -> Result<Command, String> {
        match readlinkat(bin, SERVER, Vec::new()) {
            Ok(path) => {
                let target = PathBuf::from(OsString::from_vec(path.into_bytes()));
                Ok(if self.managed(&target) {
                    Command::Managed(target)
                } else {
                    Command::Foreign
                })
            }
            Err(Errno::NOENT) => Ok(Command::Missing),
            Err(Errno::INVAL) => Ok(Command::Foreign),
            Err(e) => Err(error(e)),
        }
    }

    /// The timer follows only the link of the selected user archive.
    pub fn selected_archive(&self) -> Result<bool, String> {
        let Some(bin) = self.user_bin(false)? else {
            return Ok(false);
        };
        Ok(matches!(self.command(&bin)?, Command::Managed(path)
            if path == self.binary(ENGINE_VERSION, false)
                || path == Path::new("../lib/vvorkflow").join(ENGINE_VERSION).join(SERVER)))
    }

    pub fn check_command(&self) -> Result<(), String> {
        if let Some(bin) = self.user_bin(false)?
            && matches!(self.command(&bin)?, Command::Foreign)
        {
            return Err(format!("{CONFLICT} Move it before installing the service."));
        }
        Ok(())
    }

    pub fn link_command(&self, version: &str, deb: bool) -> Result<(), String> {
        let bin = self.user_bin(true)?.ok_or("Missing ~/.local/bin.")?;
        let target = self.binary(version, deb);
        match self.command(&bin)? {
            Command::Missing => symlinkat(&target, &bin, SERVER).map_err(error),
            Command::Managed(old) if old == target => Ok(()),
            Command::Managed(old) => change(&bin, &old, Some(&target)),
            Command::Foreign => Err(CONFLICT.into()),
        }
    }

    pub fn unlink_command(&self) -> Result<(), String> {
        let Some(bin) = self.user_bin(false)? else {
            return Ok(());
        };
        match self.command(&bin)? {
            Command::Foreign => eprintln!("{CONFLICT}"),
            // Uninstalling a retired service must leave the new command alone.
            Command::Managed(old) if old.ends_with(Path::new(ENGINE_VERSION).join(SERVER)) => {
                change(&bin, &old, None)?;
            }
            _ => {}
        }
        Ok(())
    }

    fn path_issue(&self, path: &OsStr) -> Option<&'static str> {
        let bin = self.home.join(".local/bin");
        let own = fs::metadata(bin.join(SERVER)).ok();
        let mut shadowed = false;
        for dir in std::env::split_paths(path) {
            if dir == bin {
                return shadowed.then_some("Another vvorkflow-server comes first on PATH.");
            }
            if let Ok(file) = fs::metadata(dir.join(SERVER))
                && file.is_file()
                && file.mode() & 0o111 != 0
                && own
                    .as_ref()
                    .is_none_or(|m| (m.dev(), m.ino()) != (file.dev(), file.ino()))
            {
                shadowed = true;
            }
        }
        Some("~/.local/bin is missing from PATH.")
    }

    pub fn show_path_hint(&self) {
        if let Some(issue) = self.path_issue(&std::env::var_os("PATH").unwrap_or_default()) {
            println!(
                "{issue} Add this line to your shell profile.\nexport PATH=\"$HOME/.local/bin:$PATH\""
            );
        }
    }
}

fn points_to(bin: &OwnedFd, name: &str, target: &Path) -> bool {
    readlinkat(bin, name, Vec::new())
        .is_ok_and(|stored| stored.to_bytes() == target.as_os_str().as_bytes())
}

// A filesystem can refuse rename flags, or renameat2 can be unavailable.
// Check the stored targets again before a plain rename or unlink. The service
// lock serializes installers, but another writer can race the last check.
fn failed_change(
    bin: &OwnedFd,
    temp: &str,
    old: &Path,
    new: Option<&Path>,
    cause: Errno,
) -> Result<(), String> {
    if let Some(target) = new
        && !points_to(bin, temp, target)
    {
        return Err(format!("The temporary link ~/.local/bin/{temp} changed."));
    }
    let result = if !matches!(cause, Errno::INVAL | Errno::NOSYS) {
        Err(error(cause))
    } else if !points_to(bin, SERVER, old) {
        Err("The command ~/.local/bin/vvorkflow-server changed.".into())
    } else if new.is_some() {
        renameat(bin, temp, bin, SERVER).map_err(error)
    } else {
        unlinkat(bin, SERVER, AtFlags::empty()).map_err(error)
    };
    // Only an exchange created a temporary link.
    if new.is_some() && result.is_err() {
        let _ = unlinkat(bin, temp, AtFlags::empty());
    }
    result
}

// Exchange links atomically. If the user changed the entry after the check,
// put it back instead of deleting it. The update lock serializes service commands.
fn change(bin: &OwnedFd, old: &Path, new: Option<&Path>) -> Result<(), String> {
    let temp = format!(".{SERVER}-{}", uuid::Uuid::new_v4());
    let flags = if let Some(target) = new {
        symlinkat(target, bin, &temp).map_err(error)?;
        RenameFlags::EXCHANGE
    } else {
        RenameFlags::NOREPLACE
    };
    if let Err(e) = renameat_with(bin, SERVER, bin, &temp, flags) {
        return failed_change(bin, &temp, old, new, e);
    }
    if points_to(bin, &temp, old) {
        return unlinkat(bin, &temp, AtFlags::empty()).map_err(error);
    }
    renameat_with(bin, &temp, bin, SERVER, flags)
        .map_err(|e| format!("Cannot restore ~/.local/bin/{temp} to {SERVER}: {e}"))?;
    if new.is_some() {
        unlinkat(bin, &temp, AtFlags::empty()).map_err(error)?;
    }
    Err(CONFLICT.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{PermissionsExt, symlink};
    use tempfile::TempDir;

    fn place() -> (TempDir, Layout, PathBuf) {
        let home = tempfile::tempdir().unwrap();
        let layout = Layout::under(home.path().into(), home.path().join(".config"));
        let command = home.path().join(".local/bin").join(SERVER);
        (home, layout, command)
    }

    #[test]
    fn checking_the_command_creates_neither_parent_folder() {
        let (home, layout, link) = place();
        let local = home.path().join(".local");
        layout.check_command().unwrap();
        assert!(!local.exists());
        fs::create_dir(&local).unwrap();
        layout.check_command().unwrap();
        assert!(!link.parent().unwrap().exists());
    }

    #[test]
    fn only_an_unsupported_exchange_can_replace_the_checked_link_by_rename() {
        let (_home, layout, link) = place();
        let bin = layout.user_bin(true).unwrap().unwrap();
        let old = layout.binary("1.2.3", false);
        let new = layout.binary(ENGINE_VERSION, true);
        let stage = || symlinkat(&new, &bin, ".next").unwrap();
        for cause in [Errno::INVAL, Errno::NOSYS] {
            symlink(&old, &link).unwrap();
            stage();
            assert!(failed_change(&bin, ".next", &old, Some(&new), Errno::ACCESS).is_err());
            assert_eq!(fs::read_link(&link).unwrap(), old);
            stage();
            failed_change(&bin, ".next", &old, Some(&new), cause).unwrap();
            assert_eq!(fs::read_link(&link).unwrap(), new);
            assert_eq!(fs::read_dir(link.parent().unwrap()).unwrap().count(), 1);
            fs::remove_file(&link).unwrap();
        }
    }

    #[test]
    fn only_an_unsupported_move_can_unlink_the_checked_command() {
        let (_home, layout, link) = place();
        let bin = layout.user_bin(true).unwrap().unwrap();
        let old = layout.binary(ENGINE_VERSION, false);
        let temp = link.with_file_name(".next");
        // A failed move has no staging link. Even its name can belong to the user.
        fs::write(&temp, "private").unwrap();
        let remove = |cause| failed_change(&bin, ".next", &old, None, cause);
        for cause in [Errno::INVAL, Errno::NOSYS] {
            symlink(&old, &link).unwrap();
            assert!(remove(Errno::ACCESS).is_err());
            assert_eq!(fs::read_link(&link).unwrap(), old);
            remove(cause).unwrap();
            assert!(fs::symlink_metadata(&link).is_err());
            assert!(remove(cause).is_err());
            fs::write(&link, "user").unwrap();
            assert!(remove(cause).is_err());
            assert_eq!(fs::read_to_string(&link).unwrap(), "user");
            fs::remove_file(&link).unwrap();
            for changed in [PathBuf::from("foreign"), layout.binary("1.2.4", false)] {
                symlink(&changed, &link).unwrap();
                assert!(remove(cause).is_err());
                assert_eq!(fs::read_link(&link).unwrap(), changed);
                fs::remove_file(&link).unwrap();
            }
            assert_eq!(fs::read_to_string(&temp).unwrap(), "private");
        }
    }

    #[test]
    fn a_failed_exchange_preserves_a_changed_command_or_temporary_entry() {
        let (_home, layout, link) = place();
        let bin = layout.user_bin(true).unwrap().unwrap();
        let old = layout.binary("1.2.3", false);
        let new = layout.binary(ENGINE_VERSION, true);
        let temp = link.with_file_name(".next");
        let refuse = || {
            symlink(&new, &temp).unwrap();
            assert!(failed_change(&bin, ".next", &old, Some(&new), Errno::INVAL).is_err());
            assert!(fs::symlink_metadata(&temp).is_err());
        };
        refuse();
        assert!(fs::symlink_metadata(&link).is_err());
        fs::write(&link, "private").unwrap();
        refuse();
        assert_eq!(fs::read_to_string(&link).unwrap(), "private");
        fs::remove_file(&link).unwrap();
        for changed in [PathBuf::from("foreign"), layout.binary("1.2.4", false)] {
            symlink(&changed, &link).unwrap();
            refuse();
            assert_eq!(fs::read_link(&link).unwrap(), changed);
            fs::remove_file(&link).unwrap();
        }
        symlink(&old, &link).unwrap();
        fs::write(&temp, "private").unwrap();
        assert!(failed_change(&bin, ".next", &old, Some(&new), Errno::INVAL).is_err());
        assert_eq!(fs::read_to_string(&temp).unwrap(), "private");
        assert_eq!(fs::read_link(&link).unwrap(), old);
    }

    #[test]
    fn create_switch_roll_back_and_uninstall_both_kinds_of_release() {
        for deb in [false, true] {
            let (_home, layout, link) = place();
            layout.unlink_command().unwrap();
            assert!(!link.parent().unwrap().exists());
            layout.check_command().unwrap();
            layout.link_command(ENGINE_VERSION, deb).unwrap();
            let current = layout.binary(ENGINE_VERSION, deb);
            assert_eq!(fs::read_link(&link).unwrap(), current);
            layout.link_command("1.2.3", deb).unwrap();
            let next = layout.binary("1.2.3", deb);
            assert_eq!(fs::read_link(&link).unwrap(), next);
            layout.unlink_command().unwrap();
            assert_eq!(fs::read_link(&link).unwrap(), next);
            layout.link_command(ENGINE_VERSION, deb).unwrap();
            assert_eq!(fs::read_link(&link).unwrap(), current);
            layout.unlink_command().unwrap();
            assert!(fs::symlink_metadata(&link).is_err());
        }
    }

    #[test]
    fn accept_a_relative_user_link_and_move_it_to_the_package() {
        let (_home, layout, link) = place();
        fs::create_dir_all(link.parent().unwrap()).unwrap();
        symlink("../lib/vvorkflow/0.1.0/vvorkflow-server", &link).unwrap();
        layout.check_command().unwrap();
        layout.link_command(ENGINE_VERSION, true).unwrap();
        assert_eq!(
            fs::read_link(&link).unwrap(),
            layout.binary(ENGINE_VERSION, true)
        );
        layout.unlink_command().unwrap();
        assert!(fs::symlink_metadata(&link).is_err());
    }

    #[test]
    fn a_matching_manual_link_stays_in_place() {
        let (_home, layout, link) = place();
        fs::create_dir_all(link.parent().unwrap()).unwrap();
        symlink(layout.binary(ENGINE_VERSION, false), &link).unwrap();
        let inode = fs::symlink_metadata(&link).unwrap().ino();
        layout.check_command().unwrap();
        layout.link_command(ENGINE_VERSION, false).unwrap();
        assert_eq!(fs::symlink_metadata(&link).unwrap().ino(), inode);
        layout.link_command(ENGINE_VERSION, true).unwrap();
        assert_eq!(
            fs::read_link(&link).unwrap(),
            layout.binary(ENGINE_VERSION, true)
        );
    }

    #[test]
    fn preserve_foreign_entries_including_dangling_links_and_parent_traversal() {
        let (home, layout, link) = place();
        fs::create_dir_all(link.parent().unwrap()).unwrap();
        let preserved = || {
            let before = fs::symlink_metadata(&link).unwrap();
            assert!(layout.check_command().is_err());
            assert!(layout.link_command(ENGINE_VERSION, false).is_err());
            layout.unlink_command().unwrap();
            assert_eq!(fs::symlink_metadata(&link).unwrap().ino(), before.ino());
        };
        fs::write(&link, b"private command").unwrap();
        preserved();
        assert_eq!(fs::read(&link).unwrap(), b"private command");
        fs::remove_file(&link).unwrap();
        for path in [
            "/usr/bin/vvorkflow-server",
            "/usr/lib/vvorkflow-extra/1.2.3/vvorkflow-server",
            "../lib/vvorkflow/1.2.3/something-else",
            "../lib/vvorkflow/../../1.2.3/vvorkflow-server",
            "../lib/vvorkflow/private/vvorkflow-server",
        ] {
            symlink(path, &link).unwrap();
            preserved();
            assert_eq!(fs::read_link(&link).unwrap(), Path::new(path));
            fs::remove_file(&link).unwrap();
        }
        fs::remove_dir(link.parent().unwrap()).unwrap();
        symlink(home.path(), link.parent().unwrap()).unwrap();
        assert!(layout.link_command(ENGINE_VERSION, true).is_err());
        assert!(fs::symlink_metadata(home.path().join(SERVER)).is_err());
    }

    #[test]
    fn restore_an_entry_changed_between_the_check_and_the_exchange() {
        let (_home, layout, link) = place();
        let bin = layout.user_bin(true).unwrap().unwrap();
        let target = layout.binary(ENGINE_VERSION, false);
        let old = layout.binary("0.0.1", false);
        fs::write(&link, "user").unwrap();
        for replacement in [Some(target.as_path()), None] {
            assert!(change(&bin, &old, replacement).is_err());
            assert_eq!(fs::read_to_string(&link).unwrap(), "user");
            assert_eq!(fs::read_dir(link.parent().unwrap()).unwrap().count(), 1);
        }
    }

    #[test]
    fn path_advice_depends_on_the_order_of_executable_commands() {
        let (home, layout, link) = place();
        let user = link.parent().unwrap();
        let system = home.path().join("usr/bin");
        fs::create_dir_all(&system).unwrap();
        let issue = |dirs: &[&Path]| layout.path_issue(&std::env::join_paths(dirs).unwrap());
        assert!(issue(&[&system]).unwrap().contains("missing"));
        assert!(issue(&[&system, user]).is_none());
        let other = system.join(SERVER);
        fs::write(&other, "desktop").unwrap();
        assert!(issue(&[&system, user]).is_none());
        fs::set_permissions(&other, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(issue(&[&system, user]).unwrap().contains("first"));
        assert!(issue(&[user, &system]).is_none());
        fs::create_dir_all(user).unwrap();
        symlink(other, &link).unwrap();
        assert!(issue(&[&system, user]).is_none());
    }
}
