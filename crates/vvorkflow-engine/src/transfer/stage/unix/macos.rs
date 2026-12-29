//! Darwin extended ACLs on open descriptors. The probe is an unlinked
//! ordinary empty file that inherited access from the destination.

use cap_std::fs::File;
use std::ffi::{c_int, c_void};
use std::io;
use std::os::fd::AsRawFd;
use std::ptr::null_mut;

type Pointer = *mut c_void;

// sys/acl.h in the macOS SDK.
const EXTENDED: c_int = 0x100;
const FILE_INHERIT: c_int = 1 << 5;
const FIRST: c_int = 0;
const NEXT: c_int = -1;

unsafe extern "C" {
    fn acl_get_fd_np(fd: c_int, kind: c_int) -> Pointer;
    fn acl_set_fd_np(fd: c_int, acl: Pointer, kind: c_int) -> c_int;
    fn acl_get_entry(acl: Pointer, index: c_int, entry: *mut Pointer) -> c_int;
    fn acl_get_flagset_np(entry: Pointer, flags: *mut Pointer) -> c_int;
    fn acl_get_flag_np(flags: Pointer, flag: c_int) -> c_int;
    fn acl_init(count: c_int) -> Pointer;
    fn acl_free(acl: Pointer) -> c_int;
}

struct Acl(Pointer);

impl Drop for Acl {
    fn drop(&mut self) {
        // SAFETY: this object owns one ACL returned by the system.
        unsafe {
            acl_free(self.0);
        }
    }
}

impl Acl {
    fn read(file: &File) -> io::Result<Option<Self>> {
        // SAFETY: the open descriptor stays alive for the entire call.
        let acl = unsafe { acl_get_fd_np(file.as_raw_fd(), EXTENDED) };
        if !acl.is_null() {
            return Ok(Some(Self(acl)));
        }
        let err = io::Error::last_os_error();
        match err.raw_os_error() {
            Some(libc::ENOENT | libc::ENOTSUP) => Ok(None),
            _ => Err(err),
        }
    }

    fn apply(&self, file: &File) -> io::Result<()> {
        // SAFETY: both the descriptor and the ACL are borrowed here.
        if unsafe { acl_set_fd_np(file.as_raw_fd(), self.0, EXTENDED) } != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}

pub(super) fn inherits(dir: &File) -> io::Result<bool> {
    let Some(acl) = Acl::read(dir)? else {
        return Ok(false);
    };
    let mut index = FIRST;
    let mut entry = null_mut();
    // SAFETY: the entries and flag sets belong to the ACL for this loop.
    unsafe {
        while acl_get_entry(acl.0, index, &mut entry) == 0 {
            let mut flags = null_mut();
            if acl_get_flagset_np(entry, &mut flags) != 0 {
                return Err(io::Error::last_os_error());
            }
            match acl_get_flag_np(flags, FILE_INHERIT) {
                1 => return Ok(true),
                0 => index = NEXT,
                _ => return Err(io::Error::last_os_error()),
            }
        }
    }
    Ok(false)
}

pub(super) fn clear(dir: &File) -> io::Result<()> {
    if Acl::read(dir)?.is_some() {
        // SAFETY: acl_init returns an owned empty ACL or a null pointer.
        let empty = unsafe { acl_init(0) };
        if empty.is_null() {
            return Err(io::Error::last_os_error());
        }
        Acl(empty).apply(dir)?;
    }
    Ok(())
}

pub(super) fn copy(probe: &File, file: &File) -> io::Result<()> {
    if let Some(access) = Acl::read(probe)? {
        access.apply(file)?;
    }
    Ok(())
}
