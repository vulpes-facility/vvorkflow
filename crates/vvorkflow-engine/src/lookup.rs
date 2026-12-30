//! The lookup of a path that the output of a program names
//! (`docs/architecture/terminals.md`, "Links"). The terminal asks for such a
//! path while the pointer moves over it, with no click, so the lookup MUST
//! NOT start an automount, reach a device or connect to another computer.
//!
//! The engine follows the path one name at a time. Before it looks a name
//! up, it finds from the drives or the mounts of the system, which it reads
//! with no access to any of them, that the volume of the name is on this
//! computer. An open worktree is in use already, so its own volume passes.

use std::ffi::{OsStr, OsString};
use std::path::{Component, Path, PathBuf};

use crate::RealPath;

/// The links that one path can follow, as on Linux.
const MAX_LINKS: usize = 40;

/// Where a lookup of a path ends.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Found {
    /// The real path of an entry.
    Entry(RealPath),
    /// No entry has the path: the deepest folder on it that exists, after
    /// each link, and the names in it that lead to no entry.
    Missing { folder: RealPath, rest: PathBuf },
}

/// The lookups of one request, which read the volumes of the system once.
pub(crate) struct Lookup<'a> {
    volumes: system::Volumes,
    open: Vec<&'a RealPath>,
}

impl<'a> Lookup<'a> {
    /// The lookups of a client with the open worktrees `open`.
    pub(crate) fn new(open: Vec<&'a RealPath>) -> Option<Lookup<'a>> {
        let volumes = system::Volumes::read()?;
        Some(Lookup { volumes, open })
    }

    /// Finds the absolute `path`, when each step to it is on a volume of this
    /// computer or in one of the open worktrees. None for each other path,
    /// and for a name that the system reads as a device.
    pub(crate) fn find(&self, path: &Path) -> Option<Found> {
        let end = follow(path, &self.open, |step| {
            self.open.iter().any(|root| step.starts_with(root.as_path()))
                // The folders above an open worktree were looked up to open it.
                || self.open.iter().any(|root| root.as_path().starts_with(step))
                || self.volumes.local(step)
        })?;
        match end {
            End::Entry => RealPath::resolve(path).ok().map(Found::Entry),
            End::Missing { folder, rest } => Some(Found::Missing {
                folder: RealPath::resolve(folder).ok()?,
                rest,
            }),
        }
    }

    /// The real path of `path`, when [`Lookup::find`] finds an entry.
    pub(crate) fn resolve(&self, path: &Path) -> Option<RealPath> {
        match self.find(path)? {
            Found::Entry(real) => Some(real),
            Found::Missing { .. } => None,
        }
    }
}

/// Where [`follow`] ends.
#[derive(Debug, PartialEq, Eq)]
enum End {
    Entry,
    Missing { folder: PathBuf, rest: PathBuf },
}

/// Follows the absolute `path`, with each link, while `passes` takes each
/// entry before its lookup.
fn follow(path: &Path, open: &[&RealPath], passes: impl Fn(&Path) -> bool) -> Option<End> {
    let (mut at, names) = system::start(path, open)?;
    // The next name is the last one.
    let mut left: Vec<OsString> = names.into_iter().rev().collect();
    let mut links = 0;
    while let Some(name) = left.pop() {
        if name == ".." {
            at.pop();
            continue;
        }
        if system::special(&name) {
            return None;
        }
        let entry = at.join(&name);
        if !passes(&entry) {
            return None;
        }
        let kind = match std::fs::symlink_metadata(&entry) {
            Ok(data) => data.file_type(),
            Err(error) if is_missing(&error) => {
                left.push(name);
                // The system reads no `..` after a name that leads nowhere.
                let plain = !left.iter().any(|name| name == "..");
                return plain.then(|| End::Missing {
                    folder: at,
                    rest: left.iter().rev().collect(),
                });
            }
            Err(_) => return None,
        };
        if !kind.is_symlink() {
            at = entry;
            continue;
        }
        links += 1;
        if links > MAX_LINKS {
            return None;
        }
        let target = std::fs::read_link(&entry).ok()?;
        if system::mounted_volume(&target) {
            at = entry;
            continue;
        }
        let names = if target.has_root() {
            let (root, names) = system::start(&at.join(&target), open)?;
            at = root;
            names
        } else {
            names_of(&target)
        };
        left.extend(names.into_iter().rev());
    }
    Some(End::Entry)
}

/// Whether an error of a lookup tells that no entry has the name, also under
/// an entry that is no folder.
fn is_missing(error: &std::io::Error) -> bool {
    use std::io::ErrorKind;
    matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory)
}

/// The names of a path, with each `..` and without its root.
fn names_of(path: &Path) -> Vec<OsString> {
    path.components()
        .filter(|part| matches!(part, Component::Normal(_) | Component::ParentDir))
        .map(|part| part.as_os_str().to_owned())
        .collect()
}

#[cfg(unix)]
mod system {
    use super::*;

    /// The folder where the walk of an absolute path starts, and its names.
    /// Unix reads each `..` after the links before it, so they stay.
    pub(super) fn start(path: &Path, _open: &[&RealPath]) -> Option<(PathBuf, Vec<OsString>)> {
        Some((PathBuf::from("/"), names_of(path)))
    }

    /// No name of Unix is a device by its text: its entry tells it. macOS
    /// reads these names as another way to a path or to an inode of any
    /// mount.
    pub(super) fn special(name: &OsStr) -> bool {
        cfg!(target_os = "macos")
            && [".vol", ".file", ".nofollow", ".resolve", "..namedfork"]
                .iter()
                .any(|other| name == *other)
    }

    pub(super) fn mounted_volume(_target: &Path) -> bool {
        false
    }

    /// The mounts of this computer, as the kernel lists them with no access
    /// to their file systems.
    pub(super) struct Volumes(Vec<Mount>);

    struct Mount {
        at: PathBuf,
        depth: usize,
        local: bool,
    }

    impl Mount {
        fn new(at: PathBuf, local: bool) -> Mount {
            let depth = at.components().count();
            Mount { at, depth, local }
        }

        /// Whether `path` is in the folder of the mount, and then whether it
        /// has the very names of that folder.
        #[cfg(not(target_os = "macos"))]
        fn holds(&self, path: &Path) -> Option<bool> {
            path.starts_with(&self.at).then_some(true)
        }

        /// The same for macOS, which finds a folder also by another case or
        /// another Unicode form of its name. Two names that are not ASCII
        /// can be such forms, so they count as one name.
        #[cfg(target_os = "macos")]
        fn holds(&self, path: &Path) -> Option<bool> {
            fn alike(one: Component, other: Component) -> bool {
                let fold = |name: Component| {
                    let name = name.as_os_str().to_string_lossy();
                    name.to_lowercase().to_uppercase()
                };
                let (one, other) = (fold(one), fold(other));
                one == other || !(one.is_ascii() || other.is_ascii())
            }
            if path.starts_with(&self.at) {
                return Some(true);
            }
            let mut names = path.components();
            self.at
                .components()
                .all(|name| names.next().is_some_and(|other| alike(name, other)))
                .then_some(false)
        }
    }

    /// The path on the volume of the system, which macOS shows a second time
    /// with its data under this folder.
    #[cfg(target_os = "macos")]
    fn on_root(path: &Path) -> PathBuf {
        match path.strip_prefix("/System/Volumes/Data") {
            Ok(rest) => Path::new("/").join(rest),
            Err(_) => path.to_owned(),
        }
    }

    impl Volumes {
        /// Whether the entry at `path`, after the links before it, is on a
        /// local mount: the deepest one, and the last one at its place, which
        /// covers the ones before it. When only other forms of the names of
        /// mounts have the path, each of them can be its mount, so one that
        /// is not local decides.
        pub(super) fn local(&self, path: &Path) -> bool {
            #[cfg(target_os = "macos")]
            let path = &on_root(path);
            self.0
                .iter()
                .filter_map(|mount| {
                    let same_names = mount.holds(path)?;
                    let doubt = !same_names && !mount.local;
                    Some(((mount.depth, same_names, doubt), mount.local))
                })
                .max_by_key(|&(order, _)| order)
                .is_some_and(|(_, local)| local)
        }

        #[cfg(target_os = "linux")]
        pub(super) fn read() -> Option<Volumes> {
            std::fs::read("/proc/self/mountinfo")
                .ok()
                .map(|table| Volumes::of(&table))
        }

        /// The mounts of a table of `proc_pid_mountinfo(5)`: the fifth field
        /// is the place of the mount, and the type follows the field `-`.
        #[cfg(target_os = "linux")]
        fn of(table: &[u8]) -> Volumes {
            use std::os::unix::ffi::OsStringExt;
            let mount = |line: &[u8]| {
                let mut fields = line.split(|&byte| byte == b' ');
                let at = unescaped(fields.nth(4)?);
                let kind = fields.skip_while(|field| *field != b"-").nth(1)?;
                Some(Mount::new(
                    OsString::from_vec(at).into(),
                    !AWAY.contains(&kind),
                ))
            };
            Volumes(
                table
                    .split(|&byte| byte == b'\n')
                    .filter_map(mount)
                    .collect(),
            )
        }

        #[cfg(target_os = "macos")]
        pub(super) fn read() -> Option<Volumes> {
            use std::ffi::CStr;
            use std::os::unix::ffi::OsStrExt;
            // SAFETY: with no buffer, the call only counts the mounts.
            let count = unsafe { libc::getfsstat(std::ptr::null_mut(), 0, libc::MNT_NOWAIT) };
            // A mount can come between the two calls.
            let mut table: Vec<libc::statfs> = Vec::with_capacity(usize::try_from(count).ok()? + 8);
            let size = table.capacity() * std::mem::size_of::<libc::statfs>();
            // SAFETY: the buffer has `size` bytes. `MNT_NOWAIT` gives what
            // the kernel knows and asks no file system.
            let filled = unsafe {
                libc::getfsstat(
                    table.as_mut_ptr(),
                    libc::c_int::try_from(size).ok()?,
                    libc::MNT_NOWAIT,
                )
            };
            // SAFETY: the call filled this count of entries of the buffer.
            unsafe { table.set_len(usize::try_from(filled).ok()?.min(table.capacity())) };
            let mounts = table.iter().map(|mount| {
                // SAFETY: the kernel ends both texts with a zero.
                let (at, kind) = unsafe {
                    (
                        CStr::from_ptr(mount.f_mntonname.as_ptr()),
                        CStr::from_ptr(mount.f_fstypename.as_ptr()),
                    )
                };
                let local =
                    mount.f_flags & libc::MNT_LOCAL as u32 != 0 && kind.to_bytes() != b"autofs";
                Mount::new(on_root(Path::new(OsStr::from_bytes(at.to_bytes()))), local)
            });
            Some(Volumes(mounts.collect()))
        }

        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        pub(super) fn read() -> Option<Volumes> {
            Some(Volumes(vec![Mount::new(PathBuf::from("/"), true)]))
        }
    }

    /// The types of Linux whose lookup can start a mount or wait for another
    /// computer, and those whose files are calls to the kernel. FUSE has local
    /// and remote file systems, and a program names its own type, so only the
    /// known remote ones are here.
    #[cfg(target_os = "linux")]
    const AWAY: &[&[u8]] = &[
        b"autofs",
        b"nfs",
        b"nfs4",
        b"cifs",
        b"smb3",
        b"smbfs",
        b"ceph",
        b"afs",
        b"fuse.sshfs",
        b"fuse.rclone",
        b"fuse.s3fs",
        b"fuse.gvfsd-fuse",
        b"fuse.glusterfs",
        b"proc",
        b"sysfs",
        b"debugfs",
        b"tracefs",
        b"securityfs",
        b"configfs",
        b"cgroup",
        b"cgroup2",
        b"bpf",
    ];

    /// A field of the table, where `\040` is the byte of the octal number.
    #[cfg(target_os = "linux")]
    fn unescaped(field: &[u8]) -> Vec<u8> {
        let mut text = Vec::with_capacity(field.len());
        let mut rest = field;
        while let [first, tail @ ..] = rest {
            rest = tail;
            if let (
                b'\\',
                [
                    a @ b'0'..=b'3',
                    b @ b'0'..=b'7',
                    c @ b'0'..=b'7',
                    after @ ..,
                ],
            ) = (first, tail)
            {
                text.push((a - b'0') * 64 + (b - b'0') * 8 + (c - b'0'));
                rest = after;
            } else {
                text.push(*first);
            }
        }
        text
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[cfg(target_os = "linux")]
        #[test]
        fn the_deepest_mount_of_the_table_decides() {
            let table = br"21 1 8:1 / / rw - ext4 /dev/sda1 rw
30 21 0:30 / /home rw shared:5 - autofs systemd-1 rw,direct
31 30 8:2 / /home/me rw shared:6 master:1 - xfs /dev/sdb1 rw
32 21 0:40 / /mnt/a\040b rw - nfs4 host:/x rw
33 21 8:3 / /srv rw - ext4 /dev/sdc1 rw
34 33 0:41 / /srv rw - cifs //host/x rw
35 21 0:42 / /media/usb rw - fuseblk /dev/sdd1 rw
";
            let volumes = Volumes::of(table);
            for path in [
                "/",
                "/homes/x",
                "/home/me",
                "/home/me/a",
                "/mnt",
                "/mnt/a",
                "/media/usb/a",
            ] {
                assert!(volumes.local(Path::new(path)), "{path}");
            }
            for path in ["/home", "/home/you", "/mnt/a b", "/mnt/a b/c", "/srv/x"] {
                assert!(!volumes.local(Path::new(path)), "{path}");
            }
        }

        /// macOS finds a mount also by another form of its name, and the
        /// volume of the system by two paths.
        #[cfg(target_os = "macos")]
        #[test]
        fn another_form_of_the_name_of_a_mount_is_that_mount() {
            let mount = |at: &str, local| Mount::new(on_root(Path::new(at)), local);
            let volumes = Volumes(vec![
                mount("/", true),
                mount("/System/Volumes/Data", true),
                mount("/System/Volumes/Data/home", false),
                mount("/Volumes/NAS", false),
                // The composed form of the name.
                mount("/Volumes/\u{ac00}", false),
                mount("/Volumes/\u{b098}", true),
            ]);
            for path in [
                "/Users/me/\u{ac00}.md",
                "/System/Volumes/Data/Users/me/a.md",
                "/Volumes",
                "/Volumes/usb/a.md",
                "/Volumes/\u{b098}/a.md",
            ] {
                assert!(volumes.local(Path::new(path)), "{path}");
            }
            for path in [
                "/Volumes/NAS",
                "/volumes/nas/a.md",
                "/System/Volumes/Data/Volumes/NAS/a.md",
                "/home/me",
                // The decomposed form of the name.
                "/Volumes/\u{1100}\u{1161}/a.md",
            ] {
                assert!(!volumes.local(Path::new(path)), "{path}");
            }
            for path in ["/.vol/1/2", "/.nofollow/etc/hosts"] {
                assert_eq!(
                    Lookup::new(Vec::new()).unwrap().find(Path::new(path)),
                    None,
                    "{path}"
                );
            }
        }

        /// The table of this computer has its root and its temporary folder,
        /// and no file of the kernel is a file of a link.
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        #[test]
        fn the_table_of_this_computer_has_its_local_volumes() {
            let volumes = Volumes::read().unwrap();
            let base = tempfile::tempdir().unwrap();
            assert!(volumes.local(Path::new("/")));
            assert!(volumes.local(&base.path().canonicalize().unwrap()));
            #[cfg(target_os = "linux")]
            assert_eq!(
                Lookup::new(Vec::new())
                    .unwrap()
                    .find(Path::new("/proc/cpuinfo")),
                None
            );
        }
    }
}

#[cfg(windows)]
mod system {
    use std::path::Prefix;

    use windows_sys::Win32::Storage::FileSystem::QueryDosDeviceW;

    use super::*;
    use crate::sharing::{lexical_rest, local_letter};

    /// The folder where the walk of an absolute path starts, and its names:
    /// the root of its drive, or the open worktree that its text is in, which
    /// is the only start on a share. Windows reads the `.` and the `..` of a
    /// path by their text.
    pub(super) fn start(path: &Path, open: &[&RealPath]) -> Option<(PathBuf, Vec<OsString>)> {
        let mut path = std::path::absolute(path).ok()?;
        // A letter can name a folder with another letter, at most once each.
        for _ in 0..26 {
            let Some(letter) = letter(&path) else { break };
            let Some(folder) = folder_of(letter) else {
                // The form of a `RealPath`, where each name is exactly itself.
                return Some((format!(r"\\?\{letter}:\").into(), names_of(&path)));
            };
            path = folder.join(names_of(&path).iter().collect::<PathBuf>());
        }
        open.iter().find_map(|root| {
            let rest = lexical_rest(&path, root)?;
            Some((root.as_path().to_owned(), names_of(rest)))
        })
    }

    fn letter(path: &Path) -> Option<char> {
        let Some(Component::Prefix(prefix)) = path.components().next() else {
            return None;
        };
        match prefix.kind() {
            Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => {
                Some(char::from(letter).to_ascii_uppercase())
            }
            _ => None,
        }
    }

    /// The folder that a drive letter stands for, when it is no drive of its
    /// own: a folder of `subst`, or a share. The name of the device of the
    /// letter tells it with no access to the drive.
    fn folder_of(letter: char) -> Option<PathBuf> {
        let drive: Vec<u16> = format!("{letter}:").encode_utf16().chain([0]).collect();
        let mut device = [0u16; 1024];
        // SAFETY: the name ends with a zero, and the length is the length of
        // `device`.
        let length =
            unsafe { QueryDosDeviceW(drive.as_ptr(), device.as_mut_ptr(), device.len() as u32) };
        let device = String::from_utf16_lossy(&device[..length as usize]);
        // The first text of the answer is the device of now.
        folder_of_device(device.split('\0').next()?)
    }

    fn folder_of_device(device: &str) -> Option<PathBuf> {
        if let Some(folder) = device.strip_prefix(r"\??\") {
            return Some(match folder.strip_prefix(r"UNC\") {
                Some(share) => format!(r"\\{share}").into(),
                None => folder.into(),
            });
        }
        // `\Device\LanmanRedirector\;Z:0000000000012345\server\share`
        let (_, connection) = device.rsplit_once(r"\;")?;
        let (_, share) = connection.split_once('\\')?;
        Some(format!(r"\\{share}").into())
    }

    /// A name that Windows reads as a device, such as `COM1.txt`, or as a
    /// stream of a file.
    pub(super) fn special(name: &OsStr) -> bool {
        name.to_str().is_none_or(|name| {
            name.contains(':') || vvorkflow_protocol::windows_names::is_device_name(name)
        })
    }

    /// The target of a folder where Windows mounted a volume of this
    /// computer, which has no letter.
    pub(super) fn mounted_volume(target: &Path) -> bool {
        target.to_str().is_some_and(|target| {
            target
                .get(..11)
                .is_some_and(|start| start.eq_ignore_ascii_case(r"\\?\Volume{"))
        })
    }

    pub(super) struct Volumes;

    impl Volumes {
        pub(super) fn read() -> Option<Volumes> {
            Some(Volumes)
        }

        /// The walk starts at a drive that stands for no other folder.
        pub(super) fn local(&self, path: &Path) -> bool {
            letter(path).is_some_and(local_letter)
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn only_a_letter_of_a_drive_of_this_computer_is_local() {
            let base = tempfile::tempdir().unwrap();
            assert!(Volumes.local(base.path()));
            let used: Vec<char> = ('A'..='Z')
                .filter(|letter| Path::new(&format!(r"{letter}:\")).exists())
                .collect();
            let free = ('A'..='Z').rev().find(|letter| !used.contains(letter));
            assert!(!Volumes.local(Path::new(&format!(r"{}:\x", free.unwrap()))));
            assert!(!Volumes.local(Path::new(r"\\server\share\x")));
        }

        /// The names of the devices are from `QueryDosDevice` of Windows 11.
        #[test]
        fn a_letter_of_another_folder_gives_that_folder() {
            for (device, folder) in [
                (r"\??\C:\work", Some(r"C:\work")),
                (r"\??\UNC\server\share\a", Some(r"\\server\share\a")),
                (
                    r"\Device\LanmanRedirector\;Z:0000000000012345\server\share",
                    Some(r"\\server\share"),
                ),
                (
                    r"\Device\Mup\;LanmanRedirector\;Z:0\server\share",
                    Some(r"\\server\share"),
                ),
                (r"\Device\HarddiskVolume3", None),
                ("", None),
            ] {
                assert_eq!(
                    folder_of_device(device),
                    folder.map(PathBuf::from),
                    "{device}"
                );
            }
        }

        /// A path on a share starts only at an open worktree on it.
        #[test]
        fn a_share_starts_at_an_open_worktree() {
            let base = tempfile::tempdir().unwrap();
            let root = RealPath::resolve(base.path()).unwrap();
            let (at, names) = start(&root.as_path().join(r"a\.\b\..\c.txt"), &[]).unwrap();
            assert_eq!(at.components().count(), 2);
            assert_eq!(names.last().unwrap(), "c.txt");
            assert_eq!(start(Path::new(r"\\server\share\a.txt"), &[&root]), None);
        }

        #[test]
        fn a_name_of_a_device_or_a_stream_is_no_name() {
            for name in ["NUL", "com1.txt", "a.txt:stream", "CONOUT$"] {
                assert!(special(OsStr::new(name)), "{name}");
            }
            for name in ["null.txt", "a.txt", "COM10", "그림.png"] {
                assert!(!special(OsStr::new(name)), "{name}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder `real` with `a.txt`, and the folder `away` with `b.txt`.
    fn place() -> (tempfile::TempDir, PathBuf) {
        let base = tempfile::tempdir().unwrap();
        let root = RealPath::resolve(base.path()).unwrap().as_path().to_owned();
        for folder in ["real/sub", "away"] {
            std::fs::create_dir_all(root.join(folder)).unwrap();
        }
        std::fs::write(root.join("real/a.txt"), "a").unwrap();
        std::fs::write(root.join("away/b.txt"), "b").unwrap();
        (base, root)
    }

    fn walk(root: &Path, path: &str) -> bool {
        let away = root.join("away");
        let end = follow(&root.join(path), &[], |entry| !entry.starts_with(&away));
        end == Some(End::Entry)
    }

    #[test]
    fn each_step_passes_before_its_lookup() {
        let (_base, root) = place();
        assert!(walk(&root, "real/a.txt"));
        assert!(walk(&root, "real/sub/../a.txt"));
        assert!(!walk(&root, "real/missing.txt"));
        for path in ["away", "away/b.txt", "real/../away/b.txt"] {
            assert!(!walk(&root, path), "{path}");
        }
    }

    /// A path with no entry ends in the deepest folder that exists.
    #[test]
    fn a_missing_path_tells_the_folder_where_it_ends() {
        let (_base, root) = place();
        let end = |path: &str| follow(&root.join(path), &[], |_| true);
        assert_eq!(
            end("real/new/b.txt"),
            Some(End::Missing {
                folder: root.join("real"),
                rest: Path::new("new").join("b.txt"),
            })
        );
        // Unix goes up only from a folder, and Windows by the text.
        #[cfg(unix)]
        assert_eq!(end("new/../real/a.txt"), None);
        #[cfg(windows)]
        assert_eq!(end("new/../real/a.txt"), Some(End::Entry));
    }

    /// A link to a place that does not pass is refused by the text of its
    /// target, and a loop of links ends.
    #[cfg(unix)]
    #[test]
    fn a_link_is_followed_only_where_its_target_passes() {
        use std::os::unix::fs::symlink;
        let (_base, root) = place();
        let real = root.join("real");
        symlink("../away", real.join("relative")).unwrap();
        symlink(root.join("away"), real.join("absolute")).unwrap();
        symlink("sub", real.join("near")).unwrap();
        symlink("loop", real.join("loop")).unwrap();
        // `..` after a link is the folder of its target.
        assert!(walk(&root, "real/near/../a.txt"));
        for path in [
            "real/relative/b.txt",
            "real/absolute/b.txt",
            "real/relative",
            "real/loop",
        ] {
            assert!(!walk(&root, path), "{path}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn a_junction_is_followed_only_where_its_target_passes() {
        let (_base, root) = place();
        for (name, target) in [("near", "real"), ("far", "away")] {
            let status = std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(root.join(name))
                .arg(root.join(target))
                .stdout(std::process::Stdio::null())
                .status()
                .unwrap();
            assert!(status.success());
        }
        assert!(walk(&root, "near/a.txt"));
        assert!(!walk(&root, "far/b.txt"));
    }
}
