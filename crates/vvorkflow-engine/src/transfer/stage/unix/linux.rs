//! A directory default ACL determines the access ACL of each new file.

use cap_std::fs::File;
use rustix::fs::{XattrFlags, fgetxattr, fgetxattr_query, fremovexattr, fsetxattr};
use rustix::io::Errno;
use std::io;

const DEFAULT: &str = "system.posix_acl_default";
const ACCESS: &str = "system.posix_acl_access";

fn size(file: &File, name: &str) -> io::Result<usize> {
    match fgetxattr_query(file, name) {
        Ok(size) => Ok(size),
        Err(Errno::NODATA | Errno::OPNOTSUPP) => Ok(0),
        Err(e) => Err(e.into()),
    }
}

pub(super) fn inherits(dir: &File) -> io::Result<bool> {
    Ok(size(dir, DEFAULT)? > 0)
}

pub(super) fn clear(dir: &File) -> io::Result<()> {
    if inherits(dir)? {
        fremovexattr(dir, DEFAULT)?;
    }
    Ok(())
}

pub(super) fn copy(probe: &File, file: &File) -> io::Result<()> {
    let count = size(probe, ACCESS)?;
    if count > 0 {
        let mut value = vec![0; count];
        let len = fgetxattr(probe, ACCESS, &mut value[..])?;
        fsetxattr(file, ACCESS, &value[..len], XattrFlags::empty())?;
    }
    Ok(())
}
