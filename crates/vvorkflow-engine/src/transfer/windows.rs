//! Windows transfer operations. NT relative names let the kernel use the
//! parent handles throughout creation and publication, even for a reparse
//! point that appears after the application checked the name.

use cap_std::fs::{Dir, File};
use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle};
use std::ptr::{null, null_mut};

use windows_sys::Wdk::Foundation::OBJECT_ATTRIBUTES;
use windows_sys::Wdk::Storage::FileSystem::{
    FILE_CREATE, FILE_DIRECTORY_FILE, FILE_NON_DIRECTORY_FILE, FILE_OPEN, FILE_OPEN_REPARSE_POINT,
    FILE_RENAME_INFORMATION, FILE_SYNCHRONOUS_IO_NONALERT, FileRenameInformation, NtCreateFile,
    NtSetInformationFile,
};
use windows_sys::Win32::Foundation::{
    LocalFree, NTSTATUS, OBJ_CASE_INSENSITIVE, RtlNtStatusToDosError, UNICODE_STRING,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, GetSecurityInfo, SDDL_REVISION_1,
    SE_FILE_OBJECT, SetSecurityInfo,
};
use windows_sys::Win32::Security::{DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR};
use windows_sys::Win32::Storage::FileSystem::{
    DELETE, FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_NORMAL, FILE_GENERIC_READ, FILE_GENERIC_WRITE,
    FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, SYNCHRONIZE,
    WRITE_DAC,
};
use windows_sys::Win32::System::IO::IO_STATUS_BLOCK;

// IsReparseTagNameSurrogate in winnt.h. Refuse unknown filters as well.
fn storage_tag(tag: u32) -> bool {
    use windows_sys::Win32::System::SystemServices::{
        IO_REPARSE_TAG_CLOUD, IO_REPARSE_TAG_CLOUD_MASK, IO_REPARSE_TAG_DEDUP,
        IO_REPARSE_TAG_ONEDRIVE, IO_REPARSE_TAG_WOF,
    };
    const SURROGATE: u32 = 0x2000_0000;
    tag & SURROGATE == 0
        && (tag & !IO_REPARSE_TAG_CLOUD_MASK == IO_REPARSE_TAG_CLOUD
            || matches!(
                tag,
                IO_REPARSE_TAG_DEDUP | IO_REPARSE_TAG_ONEDRIVE | IO_REPARSE_TAG_WOF
            ))
}

pub(super) fn storage_handle(handle: &impl AsRawHandle) -> bool {
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_TAG_INFO, FileAttributeTagInfo, GetFileInformationByHandleEx,
    };
    let mut info = FILE_ATTRIBUTE_TAG_INFO::default();
    // SAFETY: The handle is borrowed for this call. The buffer holds one
    // FILE_ATTRIBUTE_TAG_INFO value and is read only on success.
    let ok = unsafe {
        GetFileInformationByHandleEx(
            handle.as_raw_handle(),
            FileAttributeTagInfo,
            (&raw mut info).cast(),
            size_of::<FILE_ATTRIBUTE_TAG_INFO>() as u32,
        )
    };
    ok != 0 && storage_tag(info.ReparseTag)
}

pub(super) fn storage_entry(
    dir: &Dir,
    name: &std::ffi::OsStr,
    meta: &cap_std::fs::Metadata,
) -> bool {
    let Some(name) = name.to_str() else {
        return false;
    };
    if super::validate_leaf(name).is_err() {
        return false;
    }
    let Ok(file) = open(dir, name, 0, FILE_OPEN, FILE_READ_ATTRIBUTES, null_mut()) else {
        return false;
    };
    storage_handle(&file)
        && crate::files::file_entry(&file).is_ok_and(|id| id == crate::files::Entry::of(meta))
}

fn check(status: NTSTATUS) -> io::Result<()> {
    if status < 0 {
        // SAFETY: this function maps a status code, with no pointer argument.
        let error = unsafe { RtlNtStatusToDosError(status) };
        return Err(io::Error::from_raw_os_error(error as i32));
    }
    Ok(())
}

fn open(
    parent: &Dir,
    name: &str,
    kind: u32,
    disposition: u32,
    access: u32,
    security: PSECURITY_DESCRIPTOR,
) -> io::Result<File> {
    let mut wide: Vec<_> = name.encode_utf16().collect();
    let size = u16::try_from(wide.len() * 2).map_err(|_| io::ErrorKind::InvalidInput)?;
    let text = UNICODE_STRING {
        Length: size,
        MaximumLength: size,
        Buffer: wide.as_mut_ptr(),
    };
    let attributes = OBJECT_ATTRIBUTES {
        Length: size_of::<OBJECT_ATTRIBUTES>() as u32,
        RootDirectory: parent.as_raw_handle(),
        ObjectName: &text,
        Attributes: OBJ_CASE_INSENSITIVE,
        SecurityDescriptor: security.cast(),
        ..Default::default()
    };
    let mut status = IO_STATUS_BLOCK::default();
    let mut handle = null_mut();
    let flags = if security.is_null() {
        FILE_ATTRIBUTE_NORMAL
    } else {
        FILE_ATTRIBUTE_HIDDEN
    };
    // SAFETY: all inputs outlive this synchronous call. The output handle
    // belongs to the caller exactly once on success.
    check(unsafe {
        NtCreateFile(
            &mut handle,
            access | SYNCHRONIZE,
            &attributes,
            &mut status,
            null(),
            flags,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            disposition,
            kind | FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT,
            null(),
            0,
        )
    })?;
    // SAFETY: NtCreateFile returned a new owned handle above.
    Ok(File::from_std(unsafe {
        std::fs::File::from_raw_handle(handle)
    }))
}

pub(super) fn directory(parent: &Dir, name: &str, private: bool) -> io::Result<()> {
    let mut security = null_mut();
    if private {
        // Only the owner and the system can use the stage or recovery folder.
        let rule: Vec<u16> = "D:P(A;OICI;FA;;;OW)(A;OICI;FA;;;SY)\0"
            .encode_utf16()
            .collect();
        // SAFETY: the input is terminated and the output is owned until LocalFree.
        if unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                rule.as_ptr(),
                SDDL_REVISION_1,
                &mut security,
                null_mut(),
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
    }
    let result = open(
        parent,
        name,
        FILE_DIRECTORY_FILE,
        FILE_CREATE,
        FILE_GENERIC_READ,
        security,
    );
    if !security.is_null() {
        // SAFETY: this descriptor came from the conversion above.
        unsafe { LocalFree(security) };
    }
    result.map(drop)
}

pub(super) fn same_mount(_: &Dir, _: &Dir) -> bool {
    // A Windows volume mount point is already refused as a name surrogate.
    true
}

pub(super) fn prepare(_: &Dir) -> io::Result<()> {
    // The protected owner and SYSTEM descriptor was set during creation.
    Ok(())
}

pub(super) fn needs_probe(dir: &Dir) -> io::Result<bool> {
    use windows_sys::Win32::Storage::FileSystem::GetVolumeInformationByHandleW;
    use windows_sys::Win32::System::SystemServices::FILE_PERSISTENT_ACLS;
    let mut flags = 0;
    // SAFETY: the directory is open and only the flags output is requested.
    if unsafe {
        GetVolumeInformationByHandleW(
            dir.as_raw_handle(),
            null_mut(),
            0,
            null_mut(),
            null_mut(),
            &mut flags,
            null_mut(),
            0,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(flags & FILE_PERSISTENT_ACLS != 0)
}

pub(super) fn probe(parent: &Dir, name: &str) -> io::Result<File> {
    open(
        parent,
        name,
        FILE_NON_DIRECTORY_FILE,
        FILE_CREATE,
        FILE_GENERIC_WRITE | FILE_READ_ATTRIBUTES | DELETE,
        null_mut(),
    )
}

// The DACL has no pointers. Keep the copy DWORD-aligned and release the
// descriptor and probe as soon as we have the file inheritance rules.
pub(super) struct Access(Option<Vec<u32>>);

pub(super) fn access(_: &Dir, probe: Option<&File>) -> io::Result<Access> {
    let Some(file) = probe else {
        return Ok(Access(None));
    };
    let mut acl = null_mut();
    let mut descriptor = null_mut();
    // SAFETY: the file includes READ_CONTROL. The two outputs remain valid
    // until LocalFree releases the containing descriptor after the copy.
    unsafe {
        let error = GetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            &mut acl,
            null_mut(),
            &mut descriptor,
        );
        if error != 0 {
            return Err(io::Error::from_raw_os_error(error as i32));
        }
        let result = if acl.is_null() {
            // Never turn a failed inspection into access for everyone.
            Err(io::ErrorKind::PermissionDenied.into())
        } else {
            let bytes = usize::from((*acl).AclSize);
            let mut copy = vec![0_u32; bytes.div_ceil(size_of::<u32>())];
            std::ptr::copy_nonoverlapping(acl.cast::<u8>(), copy.as_mut_ptr().cast(), bytes);
            Ok(Access(Some(copy)))
        };
        LocalFree(descriptor);
        result
    }
}

pub(super) fn create(parent: &Dir, name: &str) -> io::Result<File> {
    open(
        parent,
        name,
        FILE_NON_DIRECTORY_FILE,
        FILE_CREATE,
        FILE_GENERIC_WRITE | FILE_READ_ATTRIBUTES | DELETE | WRITE_DAC,
        null_mut(),
    )
}

pub(super) fn apply(file: &File, access: &Access) -> io::Result<()> {
    let Some(acl) = &access.0 else {
        return Ok(());
    };
    // SAFETY: the handle includes WRITE_DAC and the aligned ACL came from
    // GetSecurityInfo on a new ordinary file in this destination.
    let error = unsafe {
        SetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            acl.as_ptr().cast(),
            null_mut(),
        )
    };
    if error != 0 {
        return Err(io::Error::from_raw_os_error(error as i32));
    }
    Ok(())
}

pub(super) fn reopen(parent: &Dir, name: &str) -> io::Result<File> {
    open(
        parent,
        name,
        FILE_NON_DIRECTORY_FILE,
        FILE_OPEN,
        FILE_READ_ATTRIBUTES | DELETE,
        null_mut(),
    )
}

pub(super) fn move_file(
    _from: &Dir,
    _old: &str,
    file: &File,
    to: &Dir,
    name: &str,
    replace: bool,
) -> io::Result<()> {
    let wide: Vec<_> = name.encode_utf16().collect();
    let bytes = size_of::<FILE_RENAME_INFORMATION>() + wide.len() * 2;
    // A suitably aligned buffer for the variable-length FileName field.
    let mut space = vec![0_usize; bytes.div_ceil(size_of::<usize>())];
    let info = space.as_mut_ptr().cast::<FILE_RENAME_INFORMATION>();
    let mut status = IO_STATUS_BLOCK::default();
    // SAFETY: the buffer above holds the header and all UTF-16 units.
    // Both handles stay open and the name is a single validated component.
    unsafe {
        (*info).Anonymous.ReplaceIfExists = replace;
        (*info).RootDirectory = to.as_raw_handle();
        (*info).FileNameLength = (wide.len() * 2) as u32;
        std::ptr::copy_nonoverlapping(
            wide.as_ptr(),
            (&raw mut (*info).FileName).cast(),
            wide.len(),
        );
        check(NtSetInformationFile(
            file.as_raw_handle(),
            &mut status,
            info.cast(),
            bytes as u32,
            FileRenameInformation,
        ))
    }
}

pub(super) fn permissions(_: &File, _: u16) -> io::Result<()> {
    // The file has the ACL of a new destination file. No Unix bits apply.
    Ok(())
}

pub(super) fn sync(_: &Dir) -> io::Result<()> {
    // File::sync_all flushes each file. Windows has no directory fsync.
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::System::SystemServices::*;

    #[test]
    fn known_storage_filters_are_distinct_from_name_surrogates_and_unknown_tags() {
        for tag in [
            IO_REPARSE_TAG_CLOUD,
            IO_REPARSE_TAG_CLOUD_1,
            IO_REPARSE_TAG_CLOUD_F,
            IO_REPARSE_TAG_ONEDRIVE,
            IO_REPARSE_TAG_DEDUP,
            IO_REPARSE_TAG_WOF,
        ] {
            assert!(storage_tag(tag));
            assert!(!storage_tag(tag | 0x2000_0000));
        }
        for tag in [
            0,
            IO_REPARSE_TAG_SYMLINK,
            IO_REPARSE_TAG_MOUNT_POINT,
            IO_REPARSE_TAG_APPEXECLINK,
            0x8000_ffff,
        ] {
            assert!(!storage_tag(tag));
        }
    }
}
