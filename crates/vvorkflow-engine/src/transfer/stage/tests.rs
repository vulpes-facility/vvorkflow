use super::*;
use std::fs;

fn setup() -> (tempfile::TempDir, Staging, Destination) {
    let base = tempfile::tempdir().unwrap();
    let path = base.path().canonicalize().unwrap();
    let target = Destination::open(&path).unwrap().mkdir("new").unwrap();
    let staging = Staging::default();
    (base, staging, target)
}

#[test]
fn a_failed_mark_a_changed_stage_and_a_late_collision_cannot_publish() {
    let (_base, mut storage, target) = setup();
    let mut file = storage.begin(&target, "new", 2, 0).unwrap();
    file.write(0, b"ok").unwrap();
    file.seal().unwrap();
    assert!(file.mark(|_| Err(EngineError::failed("No mark."))).is_err());
    assert!(file.publish(&target, "failed").is_err());
    assert!(!target.path.join("failed").exists());
    let mut file = storage.begin(&target, "new", 0, 0).unwrap();
    file.seal().unwrap();
    assert!(
        file.mark(|path| {
            fs::rename(path, path.with_extension("before")).unwrap();
            fs::write(path, b"changed").unwrap();
            Ok(())
        })
        .is_err()
    );
    assert!(file.publish(&target, "changed").is_err());
    assert!(!target.path.join("changed").exists());
    let mut file = storage.begin(&target, "new", 0, 0).unwrap();
    file.seal().unwrap();
    file.mark(|_| Ok(())).unwrap();
    fs::write(target.path.join("used"), b"existing").unwrap();
    assert_eq!(
        file.publish(&target, "used").unwrap_err().code,
        vvorkflow_protocol::ErrorCode::Conflict
    );
    assert_eq!(fs::read(target.path.join("used")).unwrap(), b"existing");
    file.publish(&target, "free").unwrap();
    assert!(target.path.join("free").is_file());
    assert!(file.publish(&target, "again").is_err());
}

#[test]
fn an_occupied_part_name_and_a_replacement_stay_untouched() {
    let (_base, mut storage, target) = setup();
    let mine = target.path.join("file.part");
    fs::write(&mine, b"mine").unwrap();
    fs::create_dir(target.path.join("file.2.part")).unwrap();
    let mut file = storage.begin(&target, "file", 3, 0).unwrap();
    assert_eq!(file.name(), "file.3.part");
    file.write(0, b"ab").unwrap();
    let path = file.path();
    assert_eq!(fs::read(&path).unwrap(), b"ab");
    fs::rename(&path, target.path.join("moved")).unwrap();
    fs::write(&path, b"replacement").unwrap();
    assert!(file.write(2, b"c").is_err());
    assert!(file.discard().unwrap_err().message.contains("file.3.part"));
    drop(file);
    assert_eq!(fs::read(&path).unwrap(), b"replacement");
    assert_eq!(fs::read(mine).unwrap(), b"mine");
    assert!(target.path.join("file.2.part").is_dir());
}

#[cfg(unix)]
#[test]
fn a_link_at_a_part_name_cannot_redirect_a_write_or_a_cleanup() {
    let (_base, mut storage, target) = setup();
    let other = target.path.join("other");
    fs::write(&other, b"mine").unwrap();
    let link = target.path.join("new.part");
    std::os::unix::fs::symlink(&other, &link).unwrap();
    for _ in 0..2 {
        let mut file = storage.begin(&target, "new", 3, 0).unwrap();
        assert_eq!(file.name(), "new.2.part");
        file.write(0, b"new").unwrap();
    }
    assert!(link.is_symlink());
    assert_eq!(fs::read(other).unwrap(), b"mine");
}

#[cfg(windows)]
#[test]
fn a_download_has_the_internet_zone_before_the_first_byte() {
    let (_base, mut storage, target) = setup();
    let mut file = storage.begin(&target, "setup.exe", 2, 0).unwrap();
    let part = file.prepare_download().unwrap();
    let stream = target.path.join("setup.exe.part:Zone.Identifier");
    for expected in [0, 1] {
        assert_eq!(fs::metadata(file.path()).unwrap().len(), expected);
        assert!(
            fs::read_to_string(&stream)
                .unwrap()
                .lines()
                .any(|line| line == "ZoneId=3")
        );
        file.write(expected, b"x").unwrap();
    }
    part.discard().unwrap();
    drop(file);
    assert!(!target.path.join("setup.exe.part").exists());
}

#[test]
fn the_first_empty_part_checks_rename_support_before_data() {
    let (_base, mut storage, target) = setup();
    let result = storage.begin_with(&target, "new", 20, 0, |_, _, file, _, replace| {
        assert_eq!(file.metadata()?.len(), 0);
        assert!(!replace);
        Err(io::ErrorKind::Unsupported.into())
    });
    assert!(
        result
            .err()
            .unwrap()
            .message
            .contains("without replacement")
    );
    assert_eq!(target.path.read_dir().unwrap().count(), 0);
    let part = storage.begin(&target, "new", 20, 0).unwrap();
    assert_eq!(part.path(), target.path.join("new.part"));
}

#[test]
fn long_names_fit_and_never_take_the_final_name() {
    let (_base, mut storage, target) = setup();
    for name in [
        "x".repeat(255),
        format!("{}.part", "x".repeat(250)),
        "가".repeat(85),
    ] {
        let mut file = storage.begin(&target, &name, 1, 0).unwrap();
        assert_ne!(file.name(), name);
        assert!(file.name().ends_with(".part"));
        validate_leaf(file.name()).unwrap();
        file.write(0, &[5]).unwrap();
        file.seal().unwrap();
        file.publish(&target, &name).unwrap();
        assert_eq!(fs::read(target.path.join(name)).unwrap(), [5]);
    }
}

#[test]
fn the_destination_component_rule_refuses_reserved_and_ambiguous_names() {
    for name in [
        "",
        ".",
        "..",
        "a/b",
        "a\0b",
        ".GiT. ",
        ".vvorkflow-copy-0123456789abcdef0123456789abcdef",
    ] {
        assert!(validate_leaf(name).is_err(), "{name}");
    }
    #[cfg(windows)]
    for name in [r"a\b", "a:b", "a.", "a ", "COM1.txt", "aux", "a?", "file\n"] {
        assert!(validate_leaf(name).is_err(), "{name}");
    }
    assert!(validate_leaf(&"a".repeat(256)).is_err());
    #[cfg(any(windows, target_os = "macos"))]
    {
        validate_leaf(&"가".repeat(250)).unwrap();
        assert!(validate_leaf(&"🙂".repeat(128)).is_err());
    }
    #[cfg(target_os = "linux")]
    assert!(validate_leaf(&"가".repeat(90)).is_err());
    for name in ["그림", "파일.png", ".vvorkflow-copy-notes", ".gitignore"] {
        validate_leaf(name).unwrap();
    }
}

#[cfg(target_os = "macos")]
#[test]
fn a_korean_file_name_on_apfs_can_exceed_255_utf8_bytes() {
    let (_base, mut storage, target) = setup();
    let name = format!("{}.png", "그림".repeat(50));
    let mut file = storage.begin(&target, &name, 1, 0).unwrap();
    file.write(0, &[7]).unwrap();
    file.seal().unwrap();
    file.publish(&target, &name).unwrap();
    assert_eq!(fs::read(target.path.join(name)).unwrap(), [7]);
}

#[cfg(unix)]
#[test]
fn upload_execute_bits_require_the_matching_destination_read_bits() {
    use cap_std::fs::PermissionsExt;
    use std::os::unix::fs::PermissionsExt as _;
    let (_base, mut storage, target) = setup();
    // Model different umasks without changing the mask of the test process.
    for (mode, requested, allowed) in [
        (0o600, 0o111, 0o700),
        (0o640, 0o111, 0o750),
        (0o644, 0o101, 0o745),
        (0o604, 0o110, 0o704),
        (0o622, 0o011, 0o622),
    ] {
        let name = format!("test-{mode:o}");
        let mut file = storage.begin(&target, &name, 0, requested).unwrap();
        file.file
            .as_ref()
            .unwrap()
            .set_permissions(cap_std::fs::Permissions::from_mode(mode))
            .unwrap();
        file.seal().unwrap();
        assert_eq!(
            fs::metadata(file.path()).unwrap().permissions().mode() & 0o111,
            0
        );
        file.publish(&target, &name).unwrap();
        let mode = file
            .file
            .as_ref()
            .unwrap()
            .metadata()
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o7777, allowed);
    }
}

#[cfg(target_os = "macos")]
#[test]
fn a_new_file_in_a_shared_folder_keeps_its_group_without_membership() {
    use std::os::unix::fs::MetadataExt;
    let (_base, mut storage, _) = setup();
    let shared = tempfile::tempdir_in("/private/tmp").unwrap();
    let target = Destination::open(shared.path()).unwrap();
    fs::write(shared.path().join("ordinary"), b"file").unwrap();
    let expected = fs::metadata(shared.path().join("ordinary")).unwrap();
    for name in ["first", "second"] {
        let mut file = storage.begin(&target, name, 4, 0).unwrap();
        file.write(0, b"file").unwrap();
        file.seal().unwrap();
        file.publish(&target, name).unwrap();
        let received = fs::metadata(shared.path().join(name)).unwrap();
        assert_eq!(received.gid(), expected.gid());
        assert_eq!(received.mode() & 0o7777, expected.mode() & 0o7777);
    }
}

#[cfg(unix)]
#[test]
fn parts_inherit_the_group_and_access_of_a_new_destination_file() {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    let (_base, mut storage, target) = setup();
    fs::set_permissions(&target.path, fs::Permissions::from_mode(0o2770)).unwrap();
    fs::write(target.path.join("baseline"), b"").unwrap();
    let expected = fs::metadata(target.path.join("baseline")).unwrap();
    for (name, execute) in [("download", 0), ("upload", 0o101)] {
        let mut file = storage.begin(&target, name, 0, execute).unwrap();
        assert_eq!(fs::metadata(file.path()).unwrap().gid(), expected.gid());
        file.seal().unwrap();
        file.publish(&target, name).unwrap();
        let actual = fs::metadata(target.path.join(name)).unwrap();
        assert_eq!(actual.gid(), expected.gid());
        assert_eq!(
            actual.mode() & 0o7777,
            expected.mode() & 0o666 | (expected.mode() >> 2) & u32::from(execute)
        );
    }
}

#[cfg(target_os = "linux")]
#[test]
fn files_inherit_a_named_linux_acl() {
    use rustix::fs::{XattrFlags, fgetxattr, fsetxattr};
    use std::os::unix::fs::PermissionsExt;
    let (_base, mut storage, target) = setup();
    fs::set_permissions(&target.path, fs::Permissions::from_mode(0o700)).unwrap();

    // Linux UAPI posix_acl_xattr.h and posix_acl.h. A named user entry
    // forces an extended ACL that the mode bits alone cannot reproduce.
    let mut default_acl = 2_u32.to_le_bytes().to_vec();
    for (tag, rights, id) in [
        (1_u16, 7_u16, u32::MAX),                    // owner
        (2, 4, rustix::process::geteuid().as_raw()), // named user
        (4, 0, u32::MAX),                            // group
        (16, 4, u32::MAX),                           // mask
        (32, 0, u32::MAX),                           // other
    ] {
        default_acl.extend(tag.to_le_bytes());
        default_acl.extend(rights.to_le_bytes());
        default_acl.extend(id.to_le_bytes());
    }
    let dir = target.dir.open(".").unwrap();
    match fsetxattr(
        &dir,
        "system.posix_acl_default",
        &default_acl,
        XattrFlags::empty(),
    ) {
        Err(rustix::io::Errno::OPNOTSUPP) => return,
        result => result.unwrap(),
    }
    let acl = |name: &str| {
        let file = target.dir.open(name).unwrap();
        let mut bytes = [0_u8; 128];
        let size = fgetxattr(&file, "system.posix_acl_access", &mut bytes[..]).unwrap();
        bytes[..size].to_vec()
    };
    fs::write(target.path.join("baseline"), b"").unwrap();
    let expected = acl("baseline");
    assert_eq!(expected.len(), default_acl.len());
    for name in ["first", "second"] {
        let mut file = storage.begin(&target, name, 0, 0).unwrap();
        file.seal().unwrap();
        file.publish(&target, name).unwrap();
        assert_eq!(acl(name), expected);
    }
}

#[cfg(target_os = "macos")]
#[test]
fn files_inherit_an_extended_destination_acl() {
    let (_base, mut storage, target) = setup();
    let status = crate::process::helper("chmod")
        .args(["+a", "everyone allow readattr,file_inherit"])
        .arg(&target.path)
        .status()
        .unwrap();
    assert!(status.success());
    let acl = |path: &Path| {
        let list = crate::process::helper("ls")
            .arg("-led")
            .arg(path)
            .output()
            .unwrap();
        assert!(list.status.success());
        String::from_utf8(list.stdout)
            .unwrap()
            .lines()
            .skip(1)
            .collect::<String>()
    };
    fs::write(target.path.join("baseline"), b"").unwrap();
    let expected = acl(&target.path.join("baseline"));
    assert!(!expected.is_empty());
    for name in ["first", "second"] {
        let mut file = storage.begin(&target, name, 0, 0).unwrap();
        file.seal().unwrap();
        file.publish(&target, name).unwrap();
        assert_eq!(acl(&target.path.join(name)), expected);
    }
}

#[cfg(windows)]
#[test]
fn a_windows_part_keeps_the_destination_acl() {
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::null_mut;
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Authorization::{
        ConvertSecurityDescriptorToStringSecurityDescriptorW, GetNamedSecurityInfoW,
        SDDL_REVISION_1, SE_FILE_OBJECT,
    };
    use windows_sys::Win32::Security::DACL_SECURITY_INFORMATION;

    fn acl(path: &Path) -> String {
        let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
        let mut descriptor = null_mut();
        let mut text = null_mut();
        let mut length = 0;
        // SAFETY: name is terminated. Both allocated outputs stay valid
        // until the test has copied the text and releases them with LocalFree.
        unsafe {
            assert_eq!(
                GetNamedSecurityInfoW(
                    name.as_ptr(),
                    SE_FILE_OBJECT,
                    DACL_SECURITY_INFORMATION,
                    null_mut(),
                    null_mut(),
                    null_mut(),
                    null_mut(),
                    &mut descriptor
                ),
                0
            );
            assert_ne!(
                ConvertSecurityDescriptorToStringSecurityDescriptorW(
                    descriptor,
                    SDDL_REVISION_1,
                    DACL_SECURITY_INFORMATION,
                    &mut text,
                    &mut length,
                ),
                0
            );
            let wide = std::slice::from_raw_parts(text, length as usize);
            let result = String::from_utf16(wide.split(|unit| *unit == 0).next().unwrap()).unwrap();
            LocalFree(text.cast());
            LocalFree(descriptor);
            result
        }
    }

    let (_base, mut storage, target) = setup();
    fs::write(target.path.join("baseline"), b"").unwrap();
    let mut file = storage.begin(&target, "received", 0, 0o111).unwrap();
    assert_eq!(acl(&file.path()), acl(&target.path.join("baseline")));
    file.seal().unwrap();
    file.publish(&target, "received").unwrap();
    drop(file);
    assert_eq!(
        acl(&target.path.join("received")),
        acl(&target.path.join("baseline"))
    );
}

#[test]
fn begin_refuses_a_non_writable_folder_before_any_byte_even_after_a_successful_begin() {
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;
    #[cfg(unix)]
    if rustix::process::geteuid().is_root() {
        return;
    }
    let (_base, mut storage, target) = setup();
    fs::write(target.path.join("existing"), b"unchanged").unwrap();
    let warm = storage.begin(&target, "new", 0, 0).unwrap();
    drop(warm);
    #[cfg(unix)]
    fs::set_permissions(&target.path, fs::Permissions::from_mode(0o555)).unwrap();
    #[cfg(windows)]
    {
        system::deny_file_creation(&target.dir);
        system::writable(&target.dir, true).unwrap();
        assert_eq!(
            fs::write(target.path.join("denied"), b"")
                .unwrap_err()
                .kind(),
            io::ErrorKind::PermissionDenied
        );
    }
    let denied = storage.begin(&target, "new", 1024 * 1024, 0).err();
    let fresh = Staging::default().begin(&target, "fresh", 1, 0).err();
    #[cfg(unix)]
    fs::set_permissions(&target.path, fs::Permissions::from_mode(0o755)).unwrap();
    for refusal in [denied, fresh] {
        let error = refusal.expect("begin must fail before staging bytes");
        assert_eq!(error.code, vvorkflow_protocol::ErrorCode::PermissionDenied);
        assert!(error.message.contains("not writable"), "{error:?}");
    }
    assert_eq!(
        fs::read(target.path.join("existing")).unwrap(),
        b"unchanged"
    );
    assert_eq!(fs::read_dir(target.path).unwrap().count(), 1);
}
