//! A regular transfer source. Keep this check common to local uploads and
//! remote downloads. The caller supplies a pinned directory and one leaf.

use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;

use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::{Dir, File, Metadata};
use sha2::{Digest, Sha256};
use vvorkflow_protocol::{EngineError, MAX_RANGE};

use crate::{files, io_error, sharing};

/// Private stages and recovery records never use a reparse point.
pub(super) fn indirect(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use cap_fs_ext::OsMetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return true;
        }
    }
    meta.is_symlink()
}

/// Check a source component through its parent. A Windows cloud file can
/// carry a reparse tag without redirecting to a different name.
pub fn link(_dir: &Dir, _name: &std::ffi::OsStr, meta: &Metadata) -> bool {
    #[cfg(windows)]
    if indirect(meta) {
        return !super::windows::storage_entry(_dir, _name, meta);
    }
    meta.is_symlink()
}

#[cfg(windows)]
pub(super) fn opened_link(
    handle: &impl std::os::windows::io::AsRawHandle,
    meta: &Metadata,
) -> bool {
    indirect(meta) && !super::windows::storage_handle(handle)
}

#[cfg(unix)]
pub(super) fn opened_link<T>(_handle: &T, meta: &Metadata) -> bool {
    meta.is_symlink()
}

fn changed(shown: &str) -> EngineError {
    EngineError::conflict(format!("{shown} changed during the transfer."))
}

pub(super) fn folder(root: &Dir, path: &Path, shown: &str) -> Result<Dir, EngineError> {
    let fail = |e| io_error(e, shown);
    let mut parent = root.try_clone().map_err(fail)?;
    sharing::check_volume(&parent, shown)?;
    for name in path.iter() {
        let before = parent.symlink_metadata(name).map_err(fail)?;
        if link(&parent, name, &before) || !before.is_dir() {
            return Err(EngineError::denied(format!(
                "{shown} must use folders without links."
            )));
        }
        let child = parent.open_dir_nofollow(name).map_err(fail)?;
        sharing::check_volume(&child, shown)?;
        let after = child.dir_metadata().map_err(fail)?;
        if opened_link(&child, &after) || files::Entry::of(&before) != files::Entry::of(&after) {
            return Err(changed(shown));
        }
        parent = child;
    }
    Ok(parent)
}

/// Identity and time of change in addition to the modification time that a
/// program can restore. A weak timestamp also needs a second read at EOF.
#[derive(PartialEq)]
struct Stamp {
    revision: String,
    change: Option<i128>,
}

impl Stamp {
    fn read(file: &File) -> io::Result<(Self, u64)> {
        let (revision, size) = files::revision(file)?;
        let change = change_time(file)?;
        Ok((Self { revision, change }, size))
    }
}

#[cfg(unix)]
fn change_time(file: &File) -> io::Result<Option<i128>> {
    use cap_std::fs::MetadataExt;
    let meta = file.metadata()?;
    Ok(Some(
        i128::from(meta.ctime()) * 1_000_000_000 + i128::from(meta.ctime_nsec()),
    ))
}

#[cfg(windows)]
fn change_time(file: &File) -> io::Result<Option<i128>> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_BASIC_INFO, FileBasicInfo, GetFileInformationByHandleEx,
    };
    let mut info = FILE_BASIC_INFO::default();
    // SAFETY: the file stays open and the output is one FILE_BASIC_INFO.
    let ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileBasicInfo,
            (&raw mut info).cast(),
            size_of::<FILE_BASIC_INFO>() as u32,
        )
    };
    Ok((ok != 0 && info.ChangeTime != 0).then(|| i128::from(info.ChangeTime) * 100))
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn fine_clock(file: &File) -> bool {
    let Ok(fs) = rustix::fs::fstatfs(file) else {
        return false;
    };
    #[cfg(target_os = "macos")]
    {
        fs.f_fstypename.map(|ch| ch as u8).starts_with(b"apfs\0")
    }
    #[cfg(target_os = "linux")]
    {
        // ext4, XFS, Btrfs and tmpfs. A coarse change stamp still needs a digest.
        matches!(
            fs.f_type as u32,
            0xef53 | 0x58465342 | 0x9123683e | 0x01021994
        )
    }
}

#[cfg(windows)]
fn fine_clock(file: &File) -> bool {
    use crate::{SystemVolumes, Volumes};
    use std::os::windows::io::{AsHandle, AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::GetVolumeInformationByHandleW;
    if !SystemVolumes.local_handle(file.as_handle()) {
        return false;
    }
    let mut name = [0_u16; 32];
    // SAFETY: the open file outlives the call and the buffer has the given length.
    let ok = unsafe {
        GetVolumeInformationByHandleW(
            file.as_raw_handle(),
            std::ptr::null_mut(),
            0,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            name.as_mut_ptr(),
            name.len() as u32,
        )
    };
    ok != 0
        && ["NTFS", "ReFS"].iter().any(|fs| {
            name.iter()
                .copied()
                .take_while(|ch| *ch != 0)
                .eq(fs.encode_utf16())
        })
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
fn fine_clock(_: &File) -> bool {
    false
}

/// State of a sequential read. The handle and the rolling digest stay
/// private. Each part checks the name against the original open file.
pub struct Source {
    file: File,
    stamp: Stamp,
    size: u64,
    offset: u64,
    digest: Option<Sha256>,
}

impl Source {
    pub(super) fn open(parent: &Dir, leaf: &Path, shown: &str) -> Result<Self, EngineError> {
        let fail = |e| io_error(e, shown);
        let before = parent.symlink_metadata(leaf).map_err(fail)?;
        if link(parent, leaf.as_os_str(), &before) || !before.is_file() {
            return Err(EngineError::invalid(format!(
                "{shown} is a link or a special file."
            )));
        }
        let mut options = files::options(false);
        options.follow(FollowSymlinks::No);
        let file = parent.open_with(leaf, &options).map_err(fail)?;
        sharing::check_volume(&file, shown)?;
        let meta = file.metadata().map_err(fail)?;
        if opened_link(&file, &meta)
            || !meta.is_file()
            || files::Entry::of(&meta) != files::Entry::of(&before)
        {
            return Err(changed(shown));
        }
        let (stamp, size) = Stamp::read(&file).map_err(fail)?;
        let weak = stamp.change.is_none_or(|time| time % 1_000_000_000 == 0) || !fine_clock(&file);
        Ok(Self {
            file,
            stamp,
            size,
            offset: 0,
            digest: weak.then(Sha256::new),
        })
    }

    pub(super) fn matches(&self, meta: &Metadata) -> bool {
        !opened_link(&self.file, meta)
            && files::file_entry(&self.file).is_ok_and(|entry| entry == files::Entry::of(meta))
    }

    pub fn size(&self) -> u64 {
        self.size
    }
    pub fn offset(&self) -> u64 {
        self.offset
    }

    /// Read consecutive bytes and validate the last part before returning it.
    /// A failed read invalidates this source. The caller discards its stage.
    pub fn part(
        &mut self,
        length: u32,
        shown: &str,
        active: &impl Fn() -> bool,
    ) -> Result<Vec<u8>, EngineError> {
        if !(1..=MAX_RANGE).contains(&length) {
            return Err(EngineError::invalid("A part must have 1 byte to 1 MiB."));
        }
        let fail = |e| io_error(e, shown);
        if Stamp::read(&self.file).map_err(fail)?.0 != self.stamp {
            return Err(changed(shown));
        }
        let range = files::read_range(
            &mut self.file,
            self.offset,
            length,
            Some(&self.stamp.revision),
            shown,
        )?;
        if range.bytes.len() as u64 != (self.size - self.offset).min(u64::from(length)) {
            return Err(changed(shown));
        }
        self.offset += range.bytes.len() as u64;
        if let Some(digest) = &mut self.digest {
            digest.update(&range.bytes);
            if self.offset == self.size {
                self.file.seek(SeekFrom::Start(0)).map_err(fail)?;
                let mut check = Sha256::new();
                let mut buffer = vec![0; 64 * 1024];
                let mut left = self.size;
                while left > 0 {
                    if !active() {
                        return Err(EngineError::unavailable("The transfer stopped."));
                    }
                    let wanted = left.min(buffer.len() as u64) as usize;
                    self.file.read_exact(&mut buffer[..wanted]).map_err(fail)?;
                    check.update(&buffer[..wanted]);
                    left -= wanted as u64;
                }
                if check.finalize() != digest.finalize_reset() {
                    return Err(changed(shown));
                }
            }
        }
        if Stamp::read(&self.file).map_err(fail)?.0 != self.stamp {
            return Err(changed(shown));
        }
        Ok(range.bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vvorkflow_protocol::ErrorCode;

    #[test]
    fn the_second_pass_catches_an_earlier_change_even_with_the_same_stamp() {
        let _reach = sharing::local();
        let base = tempfile::tempdir().unwrap();
        let root = Dir::open_ambient_dir(base.path(), cap_std::ambient_authority()).unwrap();
        let open = || {
            root.write("a", b"before").unwrap();
            let mut source = Source::open(&root, Path::new("a"), "a").unwrap();
            source.digest = Some(Sha256::new());
            assert_eq!(source.part(3, "a", &|| true).unwrap(), b"bef");
            source
        };
        let mut changed = open();
        root.write("a", b"aftore").unwrap();
        // Simulate a file system on which both writes have the same stamp.
        changed.stamp = Stamp::read(&changed.file).unwrap().0;
        assert_eq!(
            changed.part(3, "a", &|| true).unwrap_err().code,
            ErrorCode::Conflict
        );
        let mut cancelled = open();
        assert_eq!(
            cancelled.part(3, "a", &|| false).unwrap_err().code,
            ErrorCode::Unavailable
        );
        assert_eq!(open().part(3, "a", &|| true).unwrap(), b"ore");
    }
}
