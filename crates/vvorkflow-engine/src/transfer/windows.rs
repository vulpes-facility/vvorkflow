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
    NtQuerySecurityObject, NtSetInformationFile, NtSetSecurityObject,
};
use windows_sys::Win32::Foundation::{
    LocalFree, NTSTATUS, OBJ_CASE_INSENSITIVE, RtlNtStatusToDosError, STATUS_BUFFER_TOO_SMALL,
    UNICODE_STRING,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows_sys::Win32::Security::{
    DACL_SECURITY_INFORMATION, GetSecurityDescriptorDacl, PSECURITY_DESCRIPTOR,
};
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

pub(super) fn writable(dir: &Dir, folder: bool) -> io::Result<()> {
    use windows_sys::Win32::Storage::FileSystem::{FILE_ADD_FILE, FILE_ADD_SUBDIRECTORY};
    let access = if folder {
        FILE_ADD_SUBDIRECTORY
    } else {
        FILE_ADD_FILE
    };
    // An empty relative name opens the same object. Explicitly request a
    // directory, so the access bits refer to adding a file or subdirectory.
    open(dir, "", FILE_DIRECTORY_FILE, FILE_OPEN, access, null_mut()).map(drop)
}

fn volume_flags(dir: &Dir) -> io::Result<u32> {
    use windows_sys::Win32::Storage::FileSystem::GetVolumeInformationByHandleW;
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
    Ok(flags)
}

pub(super) fn needs_probe(dir: &Dir) -> io::Result<bool> {
    use windows_sys::Win32::System::SystemServices::FILE_PERSISTENT_ACLS;
    Ok(volume_flags(dir)? & FILE_PERSISTENT_ACLS != 0)
}

pub(super) fn supports_zone(dir: &Dir) -> io::Result<bool> {
    use windows_sys::Win32::System::SystemServices::FILE_NAMED_STREAMS;
    Ok(volume_flags(dir)? & FILE_NAMED_STREAMS != 0)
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

// A self-relative descriptor contains no pointers. Request just the DACL,
// including its inherited ACEs and inheritance flags, on the open probe.
pub(super) struct Access(Option<Vec<u32>>);

fn dacl(file: &File) -> io::Result<Vec<u32>> {
    let mut size = 0;
    let handle = file.as_raw_handle();
    // SAFETY: the open handle includes READ_CONTROL. With zero capacity
    // only the required length is returned.
    let status = unsafe {
        NtQuerySecurityObject(handle, DACL_SECURITY_INFORMATION, null_mut(), 0, &mut size)
    };
    if status != STATUS_BUFFER_TOO_SMALL {
        check(status)?;
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut descriptor = vec![0_u32; (size as usize).div_ceil(size_of::<u32>())];
    let data = descriptor.as_mut_ptr().cast();
    let mut acl = null_mut();
    let mut present = 0;
    let mut defaulted = 0;
    // SAFETY: the DWORD-aligned buffer has space for size bytes. The ACL
    // returned on success remains inside it and is only checked for null.
    unsafe {
        check(NtQuerySecurityObject(
            handle,
            DACL_SECURITY_INFORMATION,
            data,
            size,
            &mut size,
        ))?;
        if GetSecurityDescriptorDacl(data, &mut present, &mut acl, &mut defaulted) == 0 {
            return Err(io::Error::last_os_error());
        }
    }
    if present == 0 || acl.is_null() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(descriptor)
}

pub(super) fn access(_: &Dir, probe: Option<&File>) -> io::Result<Access> {
    probe.map(dacl).transpose().map(Access)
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
    let Some(descriptor) = &access.0 else {
        return Ok(());
    };
    // SetSecurityInfo recomputes inherited ACEs from the private parent.
    // Set the probe's complete DACL directly on the staged file instead.
    // SAFETY: this handle has WRITE_DAC. The descriptor is the unmodified
    // self-relative output of NtQuerySecurityObject and is input only.
    check(unsafe {
        NtSetSecurityObject(
            file.as_raw_handle(),
            DACL_SECURITY_INFORMATION,
            descriptor.as_ptr().cast_mut().cast(),
        )
    })?;
    let actual = dacl(file)?;
    if actual != *descriptor {
        #[cfg(test)]
        assert_eq!(actual, *descriptor, "The staged file has a different DACL");
        return Err(io::ErrorKind::PermissionDenied.into());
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
    use windows_sys::Wdk::Storage::FileSystem::{
        FILE_RENAME_POSIX_SEMANTICS, FILE_RENAME_REPLACE_IF_EXISTS, FileRenameInformationEx,
    };
    let wide: Vec<_> = name.encode_utf16().collect();
    let bytes = size_of::<FILE_RENAME_INFORMATION>() + wide.len() * 2;
    // A suitably aligned buffer for the variable-length FileName field.
    let mut space = vec![0_usize; bytes.div_ceil(size_of::<usize>())];
    let info = space.as_mut_ptr().cast::<FILE_RENAME_INFORMATION>();
    let mut status = IO_STATUS_BLOCK::default();
    // SAFETY: the buffer above holds the header and all UTF-16 units.
    // Both handles stay open and the name is a single validated component.
    unsafe {
        let class = if replace {
            // Only a checked Save selection gets here. Keep its original
            // handle alive even across the rename. Do not ignore read-only
            // attributes or fall back to deleting the target first.
            (*info).Anonymous.Flags = FILE_RENAME_REPLACE_IF_EXISTS | FILE_RENAME_POSIX_SEMANTICS;
            FileRenameInformationEx
        } else {
            (*info).Anonymous.ReplaceIfExists = false;
            FileRenameInformation
        };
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
            class,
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
pub(super) fn deny_file_creation(dir: &Dir) {
    let handle = open(
        dir,
        "",
        FILE_DIRECTORY_FILE,
        FILE_OPEN,
        WRITE_DAC,
        null_mut(),
    )
    .unwrap();
    // Deny Everyone FILE_ADD_FILE on this test folder only. Leave
    // FILE_ADD_SUBDIRECTORY and cleanup rights with the owner.
    let rule: Vec<_> = "D:P(D;;0x2;;;WD)(A;OICI;FA;;;OW)(A;OICI;FA;;;SY)\0"
        .encode_utf16()
        .collect();
    let mut descriptor = null_mut();
    // SAFETY: the rule is terminated. Only the open test directory gets
    // the DACL. The allocated descriptor lives until the call returns.
    unsafe {
        assert_ne!(
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                rule.as_ptr(),
                SDDL_REVISION_1,
                &mut descriptor,
                null_mut()
            ),
            0
        );
        let status = NtSetSecurityObject(
            handle.as_raw_handle(),
            DACL_SECURITY_INFORMATION,
            descriptor,
        );
        LocalFree(descriptor);
        check(status).unwrap();
    }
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
