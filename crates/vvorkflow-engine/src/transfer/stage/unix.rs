//! Keep all pathname operations relative to pinned directory handles.

use cap_std::fs::{Dir, File, OpenOptions, PermissionsExt};
use std::io;

// Ask the filesystem about the effective user and its ACLs. Do not infer
// access from the mode.
pub(super) fn writable(dir: &Dir, _folder: bool) -> io::Result<()> {
    use rustix::fs::{Access, AtFlags, accessat};
    #[cfg(not(target_os = "android"))]
    let flags = AtFlags::EACCESS;
    #[cfg(target_os = "android")]
    let flags = AtFlags::empty();
    accessat(dir, ".", Access::WRITE_OK | Access::EXEC_OK, flags)?;
    Ok(())
}

pub(super) fn directory(parent: &Dir, name: &str) -> io::Result<()> {
    rustix::fs::mkdirat(parent, name, rustix::fs::Mode::from_raw_mode(0o777)).map_err(Into::into)
}

pub(super) fn create(parent: &Dir, name: &str) -> io::Result<File> {
    use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt};
    let mut options = OpenOptions::new();
    options
        .write(true)
        .create_new(true)
        .follow(FollowSymlinks::No);
    parent.open_with(name, &options)
}

pub(super) fn move_file(
    to: &Dir,
    old: &str,
    _file: &File,
    name: &str,
    replace: bool,
) -> io::Result<()> {
    if replace {
        rustix::fs::renameat(to, old, to, name).map_err(Into::into)
    } else {
        crate::entries::rename_new(to, old.as_ref(), to, name.as_ref()).map_err(Into::into)
    }
}

pub(super) fn permissions(file: &File, execute: u16) -> io::Result<()> {
    let mut permissions = file.metadata()?.permissions();
    let ordinary = permissions.mode() & 0o666;
    let mode = ordinary | ((ordinary & 0o444) >> 2) & u32::from(execute & 0o111);
    if permissions.mode() & 0o7777 != mode {
        permissions.set_mode(mode);
        file.set_permissions(permissions)?;
    }
    Ok(())
}

pub(super) fn sync(dir: &Dir) -> io::Result<()> {
    // A capability can be an O_PATH handle. Sync a readable descriptor.
    dir.open(".")?.sync_all()
}
