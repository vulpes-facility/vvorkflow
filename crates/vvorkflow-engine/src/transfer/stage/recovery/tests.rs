use super::*;
use std::fs;

fn directories() -> (tempfile::TempDir, Destination, Destination) {
    let base = tempfile::tempdir().unwrap();
    let root = Destination::open(&base.path().canonicalize().unwrap()).unwrap();
    let home = root.private("registry", true).unwrap();
    let parent = root.mkdir("target").unwrap();
    (base, home, parent)
}

fn pending(lease: &Lease) -> PathBuf {
    let file = system::create(lease.dir(), "start").unwrap();
    let id = crate::files::file_entry(&file).unwrap();
    let name = part(id);
    system::move_file(lease.dir(), "start", &file, lease.dir(), &name, false).unwrap();
    lease.path().join(name)
}

fn abandon(mut lease: Lease) {
    // Close the handles without the normal orderly deletion, as on a crash.
    lease.folder.take();
}

#[test]
fn local_recovery_runs_on_a_worker_with_access_to_the_recorded_folder() {
    use super::super::Staging;
    use std::time::{Duration, Instant};
    let (_base, private, parent) = directories();
    let storage = Staging::local(&private.path).unwrap();
    let lease = Lease::new(&storage.home, &parent).unwrap();
    let file = pending(&lease);
    abandon(lease);
    assert!(file.exists());
    Staging::recover_local(&private.path);
    let limit = Instant::now() + Duration::from_secs(15);
    while storage.home.path.read_dir().unwrap().next().is_some() {
        assert!(Instant::now() < limit, "the recovery worker did not finish");
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(!file.exists());
}

#[test]
fn recovery_removes_only_an_empty_probe_with_the_recorded_name_and_parent() {
    let (_base, home, parent) = directories();
    let save = |name: &str| {
        let mut record = Lock::take(&home, format!("{name}{EXT}"), true).unwrap();
        record
            .save(&Record {
                parent: parent.path.clone(),
                parent_id: parent.id,
                entry: Registered::EmptyProbe(name.into()),
            })
            .unwrap();
    };
    let empty = names::copy_name();
    let filled = names::copy_name();
    let other = names::copy_name();
    save(&empty);
    save(&filled);
    fs::write(parent.path.join(&empty), b"").unwrap();
    fs::write(parent.path.join(&filled), b"owned").unwrap();
    fs::write(parent.path.join(&other), b"").unwrap();
    recover(&home);
    assert!(!parent.path.join(empty).exists());
    assert_eq!(fs::read(parent.path.join(filled)).unwrap(), b"owned");
    assert!(parent.path.join(other).is_file());
    assert_eq!(home.path.read_dir().unwrap().count(), 1);
}

#[test]
fn recovery_checks_the_recorded_folder_before_removing_an_empty_new_part() {
    let (_base, home, parent) = directories();
    let lease = Lease::new(&home, &parent).unwrap();
    let path = lease.path().join(lease.empty_name());
    fs::write(&path, b"").unwrap();
    abandon(lease);
    recover(&home);
    assert!(!path.exists());
    assert_eq!(home.path.read_dir().unwrap().count(), 0);
}

#[test]
fn recovery_competes_for_the_lock_and_checks_the_record_and_each_identity() {
    let (_base, home, parent) = directories();
    let lease = Lease::new(&home, &parent).unwrap();
    let staged = pending(&lease);
    fs::write(&staged, b"partial").unwrap();
    let folder = lease.path().to_owned();
    let record = home.path.join(&lease.record.name);
    recover(&home);
    assert_eq!(fs::read(&staged).unwrap(), b"partial");
    assert!(record.is_file());
    abandon(lease);
    recover(&home);
    assert!(!folder.exists());
    assert!(!record.exists());
    recover(&home);
    assert_eq!(fs::read_dir(parent.path).unwrap().count(), 0);
}

#[test]
fn recovery_preserves_replacements_unrelated_files_and_unregistered_folders() {
    let (_base, home, parent) = directories();
    let lease = Lease::new(&home, &parent).unwrap();
    let staged = pending(&lease);
    let old = lease.path().join("original");
    fs::rename(&staged, &old).unwrap();
    fs::write(&staged, b"mine").unwrap();
    let orphan = parent.path.join(names::copy_name());
    fs::create_dir(&orphan).unwrap();
    abandon(lease);
    recover(&home);
    assert_eq!(fs::read(&staged).unwrap(), b"mine");
    assert!(old.is_file());
    assert!(orphan.is_dir());
    assert_eq!(home.path.read_dir().unwrap().count(), 1);
}

#[test]
fn recovery_refuses_another_directory_at_the_recorded_name() {
    let (_base, home, parent) = directories();
    let lease = Lease::new(&home, &parent).unwrap();
    let folder = lease.path().to_owned();
    abandon(lease);
    fs::rename(&folder, parent.path.join("elsewhere")).unwrap();
    fs::create_dir(&folder).unwrap();
    recover(&home);
    assert!(folder.is_dir());
    assert!(parent.path.join("elsewhere").is_dir());
    assert_eq!(home.path.read_dir().unwrap().count(), 1);
}

#[test]
fn a_missing_destination_is_retried_when_it_returns() {
    let (_base, home, parent) = directories();
    let lease = Lease::new(&home, &parent).unwrap();
    let staged = pending(&lease);
    let path = parent.path.clone();
    let other = path.with_file_name("detached");
    abandon(lease);
    drop(parent);
    fs::rename(&path, &other).unwrap();
    recover(&home);
    assert_eq!(home.path.read_dir().unwrap().count(), 1);
    fs::rename(&other, &path).unwrap();
    assert!(staged.exists());
    recover(&home);
    assert!(!staged.exists());
    assert_eq!(home.path.read_dir().unwrap().count(), 0);
}

#[cfg(unix)]
#[test]
fn recovery_does_not_wait_for_a_starting_process() {
    let (_base, home, parent) = directories();
    let lease = Lease::new(&home, &parent).unwrap();
    let staged = pending(&lease);
    fs::write(&staged, b"partial").unwrap();
    let record = home.path.join(&lease.record.name);
    let path = parent.path.clone();
    let other = path.with_file_name("detached");
    drop(parent);

    crate::process::during_helper_start(|| {
        recover(&home);
        assert_eq!(fs::read(&staged).unwrap(), b"partial");
        drop(lease);
        fs::rename(&path, &other).unwrap();
        recover(&home);
        assert!(record.is_file());
        fs::rename(&other, &path).unwrap();
        assert!(staged.is_file());
        recover(&home);
        assert!(!staged.exists());
        assert!(!record.exists());
    });
}

#[test]
fn the_last_file_holds_the_lock_through_a_failed_mark_or_a_panic() {
    use super::super::Staging;

    for unwind in [false, true] {
        let (_base, home, parent) = directories();
        let mut storage = Staging::new(home.copy_handle().unwrap());
        let mut file = storage.begin(&parent, 2, 0).unwrap();
        file.write(0, b"ok").unwrap();
        file.seal().unwrap();
        drop(storage);

        // Leave a second part for recovery so normal cleanup cannot
        // remove the folder and its record when the last owner goes away.
        let leftover = pending(&file.lease);
        let record = home.path.join(&file.lease.record.name);
        #[cfg(unix)]
        let _inherited = file.lease.record.file.try_clone().unwrap();
        let mark = |path: &Path| {
            recover(&home);
            assert_eq!(fs::read(path).unwrap(), b"ok");
            assert!(leftover.is_file());
            if unwind {
                panic!("mark failed");
            }
            Err(changed())
        };
        if unwind {
            let panic = std::panic::catch_unwind(move || file.mark(mark)).unwrap_err();
            assert_eq!(panic.downcast_ref::<&str>(), Some(&"mark failed"));
        } else {
            assert!(file.mark(mark).is_err());
            recover(&home);
            assert!(leftover.is_file());
            drop(file);
        }
        assert!(record.is_file());
        recover(&home);
        assert!(!leftover.exists());
        assert!(!record.exists());
    }
}
