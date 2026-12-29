//! Keep all pathname operations relative to pinned directory handles.

#[cfg(target_os = "linux")]
#[path = "unix/linux.rs"]
mod acl;
#[cfg(target_os = "macos")]
#[path = "unix/macos.rs"]
mod acl;
#[cfg(not(any(target_os = "linux", target_os = "macos")))]
mod acl {
    use super::*;
    pub(super) fn clear(_: &File) -> io::Result<()> {
        Ok(())
    }
    pub(super) fn inherits(_: &File) -> io::Result<bool> {
        Ok(false)
    }
    pub(super) fn copy(_: &File, _: &File) -> io::Result<()> {
        Ok(())
    }
}

use cap_std::fs::{Dir, File, MetadataExt, OpenOptions, PermissionsExt};
use rustix::fs::{Gid, Mode, fchmod, fchown};
use std::io;

// Ask the filesystem about the effective user and its ACLs. Do not infer
// access from the mode or create a visible probe in an ordinary folder.
pub(super) fn writable(dir: &Dir, _folder: bool) -> io::Result<()> {
    use rustix::fs::{Access, AtFlags, accessat};
    #[cfg(not(target_os = "android"))]
    let flags = AtFlags::EACCESS;
    #[cfg(target_os = "android")]
    let flags = AtFlags::empty();
    accessat(dir, ".", Access::WRITE_OK | Access::EXEC_OK, flags)?;
    Ok(())
}

pub(super) fn same_mount(_home: &Dir, _target: &Dir) -> bool {
    #[cfg(target_os = "linux")]
    {
        use rustix::fs::{AtFlags, StatxFlags, statx};
        let id = |dir: &Dir| {
            statx(dir, "", AtFlags::EMPTY_PATH, StatxFlags::MNT_ID)
                .ok()
                .map(|entry| entry.stx_mnt_id)
        };
        id(_home) == id(_target)
    }
    #[cfg(not(target_os = "linux"))]
    {
        true
    }
}

/// Keep the private folder from supplying its own default ACL to new files.
pub(super) fn prepare(dir: &Dir) -> io::Result<()> {
    let opened = dir.open(".")?;
    acl::clear(&opened)?;
    // mkdirat with 0700 already excludes the group and others. Even a
    // redundant chmod can clear an inherited setgid on Linux when the
    // creator does not belong to this directory's group.
    if opened.metadata()?.mode() & 0o777 != 0o700 {
        fchmod(&opened, Mode::from_raw_mode(0o700))?;
    }
    Ok(())
}

pub(super) struct Access {
    gid: u32,
    // On Unix, an unlinked empty file retains its ACL through this handle.
    inherited: Option<(u32, File)>,
}

pub(super) fn needs_probe(dir: &Dir) -> io::Result<bool> {
    Ok(dir.dir_metadata()?.mode() & 0o2000 != 0 || acl::inherits(&dir.open(".")?)?)
}

pub(super) fn probe(parent: &Dir, name: &str) -> io::Result<File> {
    create(parent, name)
}

pub(super) fn access(_parent: &Dir, probe: Option<&File>) -> io::Result<Access> {
    if let Some(file) = probe {
        let meta = file.metadata()?;
        return Ok(Access {
            gid: meta.gid(),
            inherited: Some((meta.mode() & 0o666, file.try_clone()?)),
        });
    }
    #[cfg(target_os = "macos")]
    let gid = _parent.dir_metadata()?.gid();
    #[cfg(not(target_os = "macos"))]
    let gid = rustix::process::getegid().as_raw();
    Ok(Access {
        gid,
        inherited: None,
    })
}

pub(super) fn needs_inheritance(error: &io::Error, file: &File, access: &Access) -> bool {
    error.kind() == io::ErrorKind::PermissionDenied
        && file.metadata().is_ok_and(|meta| meta.gid() != access.gid)
}

pub(super) fn apply(file: &File, access: &Access) -> io::Result<()> {
    if file.metadata()?.gid() != access.gid {
        if access.gid == u32::MAX {
            return Err(io::ErrorKind::InvalidData.into());
        }
        fchown(file, None, Some(Gid::from_raw(access.gid)))?;
    }
    if let Some((mode, probe)) = &access.inherited {
        file.set_permissions(cap_std::fs::Permissions::from_mode(*mode))?;
        acl::copy(probe, file)?;
    }
    Ok(())
}

pub(super) fn directory(parent: &Dir, name: &str, private: bool) -> io::Result<()> {
    let mode = if private { 0o700 } else { 0o777 };
    rustix::fs::mkdirat(parent, name, rustix::fs::Mode::from_raw_mode(mode)).map_err(Into::into)
}

pub(super) fn create(parent: &Dir, name: &str) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    parent.open_with(name, &options)
}

pub(super) fn move_file(
    from: &Dir,
    old: &str,
    _file: &File,
    to: &Dir,
    name: &str,
    replace: bool,
) -> io::Result<()> {
    if replace {
        rustix::fs::renameat(from, old, to, name).map_err(Into::into)
    } else {
        crate::entries::rename_new(from, old.as_ref(), to, name.as_ref()).map_err(Into::into)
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
