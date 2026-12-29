use super::*;
use std::fs;

fn setup() -> (tempfile::TempDir, Staging, Destination) {
    let base = tempfile::tempdir().unwrap();
    let path = base.path().canonicalize().unwrap();
    let target = Destination::open(&path).unwrap().mkdir("new").unwrap();
    let staging = Staging::local(&path).unwrap();
    (base, staging, target)
}

#[test]
fn a_failed_mark_a_changed_stage_and_a_late_collision_cannot_publish() {
    let (_base, mut storage, target) = setup();
    let mut file = storage.begin(&target, 2, 0).unwrap();
    file.write(0, b"ok").unwrap();
    file.seal().unwrap();
    assert!(file.mark(|_| Err(EngineError::failed("No mark."))).is_err());
    assert!(file.publish(&target, "failed").is_err());
    assert!(!target.path.join("failed").exists());
    let mut file = storage.begin(&target, 0, 0).unwrap();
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
    let mut file = storage.begin(&target, 0, 0).unwrap();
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
fn a_second_stage_reuses_the_record_and_only_a_complete_file_can_move() {
    let (_base, mut storage, target) = setup();
    let mut first = storage.begin(&target, 3, 0).unwrap();
    let mut next = storage.begin(&target, 1, 0).unwrap();
    assert!(Arc::ptr_eq(&first.lease, &next.lease));
    assert_eq!(first.lease.parent(), storage.home.id);
    assert_eq!(storage.home.path.read_dir().unwrap().count(), 2);
    assert_eq!(target.path.read_dir().unwrap().count(), 0);
    first.write(0, b"ab").unwrap();
    assert!(first.seal().is_err());
    assert!(first.write(2, b"c").is_err());
    assert!(first.publish(&target, "bad").is_err());
    next.write(0, b"a").unwrap();
    next.seal().unwrap();
    assert!(next.publish(&storage.home, "outside").is_err());
    next.publish(&target, "good").unwrap();
    assert_eq!(fs::read(target.path.join("good")).unwrap(), b"a");
}

#[test]
fn a_fallback_is_private_to_one_destination_and_removed_with_its_record() {
    let (_base, mut storage, target) = setup();
    let fallback = storage.lease(&target, true).unwrap();
    let path = fallback.path().to_owned();
    let home = storage.home.path.clone();
    assert_eq!(path.parent().unwrap(), target.path);
    assert!(names::is_copy_stage(path.file_name().unwrap()));
    let file = storage.begin(&target, 0, 0).unwrap();
    assert!(Arc::ptr_eq(&fallback, &file.lease));
    let other = target.mkdir("sibling").unwrap();
    assert!(!Arc::ptr_eq(
        &fallback,
        &storage.lease(&other, true).unwrap()
    ));
    drop(fallback);
    drop(storage);
    assert!(path.exists());
    drop(file);
    assert!(!path.exists());
    assert_eq!(home.read_dir().unwrap().count(), 0);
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
    let mut file = storage.begin(&target, 1, 0).unwrap();
    file.write(0, &[7]).unwrap();
    file.seal().unwrap();
    file.publish(&target, &name).unwrap();
    assert_eq!(fs::read(target.path.join(name)).unwrap(), [7]);
}

#[cfg(unix)]
#[test]
fn upload_execute_bits_require_the_matching_destination_read_bits() {
    use cap_std::fs::PermissionsExt;
    let (_base, mut storage, target) = setup();
    // Model different umasks without changing the mask of the test process.
    for (mode, requested, allowed) in [
        (0o600, 0o111, 0o700),
        (0o640, 0o111, 0o750),
        (0o644, 0o101, 0o745),
        (0o604, 0o110, 0o704),
        (0o622, 0o011, 0o622),
    ] {
        let mut file = storage.begin(&target, 0, requested).unwrap();
        file.file
            .as_ref()
            .unwrap()
            .set_permissions(cap_std::fs::Permissions::from_mode(mode))
            .unwrap();
        file.seal().unwrap();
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
        let mut file = storage.begin(&target, 4, 0).unwrap();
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
fn a_private_stage_inherits_the_group_and_access_of_a_new_destination_file() {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    let (_base, mut storage, target) = setup();
    fs::set_permissions(&target.path, fs::Permissions::from_mode(0o2770)).unwrap();
    assert!(system::needs_probe(&target.dir).unwrap());
    fs::write(target.path.join("baseline"), b"").unwrap();
    let expected = fs::metadata(target.path.join("baseline")).unwrap();
    for (name, execute) in [("download", 0), ("upload", 0o101)] {
        let mut file = storage.begin(&target, 0, execute).unwrap();
        assert_eq!(fs::metadata(file.lease.path()).unwrap().mode() & 0o077, 0);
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
fn a_private_fallback_keeps_the_setgid_bit_that_the_parent_supplied() {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    let (_base, mut storage, target) = setup();
    fs::set_permissions(&target.path, fs::Permissions::from_mode(0o2770)).unwrap();
    let lease = storage.lease(&target, true).unwrap();
    let meta = fs::metadata(lease.path()).unwrap();
    assert_eq!(meta.mode() & 0o2777, 0o2700);
    let file = storage.begin(&target, 0, 0).unwrap();
    let part = fs::metadata(file.lease.path().join(&file.name)).unwrap();
    assert_eq!(part.gid(), fs::metadata(&target.path).unwrap().gid());
}

#[cfg(target_os = "linux")]
#[test]
fn files_inherit_a_named_linux_acl_even_in_a_private_stage() {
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
    assert!(system::needs_probe(&target.dir).unwrap());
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
        let mut file = storage.begin(&target, 0, 0).unwrap();
        file.seal().unwrap();
        file.publish(&target, name).unwrap();
        assert_eq!(acl(name), expected);
    }
}

#[cfg(target_os = "macos")]
#[test]
fn files_inherit_an_extended_destination_acl_even_in_a_private_stage() {
    let (_base, mut storage, target) = setup();
    assert!(!system::needs_probe(&target.dir).unwrap());
    let status = crate::process::helper("chmod")
        .args(["+a", "everyone allow readattr,file_inherit"])
        .arg(&target.path)
        .status()
        .unwrap();
    assert!(status.success());
    assert!(system::needs_probe(&target.dir).unwrap());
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
        let mut file = storage.begin(&target, 0, 0).unwrap();
        file.seal().unwrap();
        file.publish(&target, name).unwrap();
        assert_eq!(acl(&target.path.join(name)), expected);
    }
}

#[cfg(windows)]
#[test]
fn a_private_windows_stage_keeps_the_destination_acl() {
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
    let mut file = storage.begin(&target, 0, 0o111).unwrap();
    let private = acl(file.lease.path());
    assert!(private.starts_with("D:P"), "{private}");
    assert_ne!(private, acl(&target.path));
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
    let warm = storage.begin(&target, 0, 0).unwrap();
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
    let denied = storage.begin(&target, 1024 * 1024, 0).err();
    let fresh = Staging::local(&storage.home.path)
        .unwrap()
        .begin(&target, 1, 0)
        .err();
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
