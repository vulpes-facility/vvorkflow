use super::*;
use std::fs::{self, File};
use vvorkflow_protocol::ErrorCode;

fn png(width: u32, animated: bool) -> Vec<u8> {
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, width, 1);
        if animated {
            encoder.set_animated(1, 0).unwrap();
        }
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&vec![0; width as usize]).unwrap();
    }
    bytes
}

fn check(data: &[u8]) -> Result<(), EngineError> {
    let mut file = NamedTempFile::new().unwrap();
    file.write_all(data).unwrap();
    validate(&mut file)
}

#[test]
fn one_complete_still_png_with_valid_pixels() {
    let data = png(8192, false);
    check(&data).unwrap();
    assert_eq!(
        check(&png(8193, false)).unwrap_err().code,
        ErrorCode::TooLarge
    );
    assert!(check(&png(8, true)).is_err());
    assert!(check(b"plain text").is_err());
    assert!(check(&data[..data.len() - 1]).is_err());
    let mut broken = data.clone();
    let index = broken
        .windows(4)
        .position(|bytes| bytes == b"IDAT")
        .unwrap();
    broken[index + 5] ^= 1;
    assert!(check(&broken).is_err());
    let mut extra = data;
    extra.push(0);
    assert!(check(&extra).is_err());
}

#[test]
fn an_unfinished_upload_expires_without_a_client() {
    let file = NamedTempFile::new().unwrap();
    let path = file.path().to_owned();
    let now = Instant::now();
    let mut uploads = Uploads(vec![Upload {
        file,
        session: "s".into(),
        target: (1, 1),
        id: token(),
        total: 123,
        received: 1,
        expires: now + IDLE,
        deadline: now + TIMEOUT,
    }]);
    uploads.expire(now);
    assert!(path.is_file());
    uploads.expire(uploads.deadline().unwrap());
    assert!(!path.exists());
    assert!(uploads.deadline().is_none());
}

#[test]
fn handover_preserves_live_pastes_and_counts_leftovers_until_a_cold_start() {
    let dir = tempfile::tempdir().unwrap();
    let start = || Cache::open(dir.path().to_owned()).unwrap();
    let first = start();
    let key = token();
    let live = first.reserve(&key, 1).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            live.as_file().metadata().unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
    let other = dir.path().join("paste-unrelated.png");
    fs::write(&other, b"keep").unwrap();
    let second = start();
    assert!(live.path().exists());
    // Model a crash by leaving the engine's reservation behind.
    let (file, stale) = live.keep().unwrap();
    file.set_len(256 * 1024 * 1024).unwrap();
    drop(file);
    drop(first);
    let third = start();
    assert!(stale.exists());
    assert_eq!(
        third.reserve(&token(), 1).unwrap_err().code,
        ErrorCode::TooLarge
    );
    drop((second, third));
    let clean = start();
    assert!(!stale.exists());
    assert_eq!(fs::read(&other).unwrap(), b"keep");
    let file = clean.reserve(&key, 1).unwrap();
    File::options()
        .write(true)
        .open(file.path())
        .unwrap()
        .set_len(64 * 1024 * 1024)
        .unwrap();
    assert_eq!(
        clean.reserve(&key, 1).unwrap_err().code,
        ErrorCode::TooLarge
    );
    assert!(clean.reserve(&token(), 1).is_ok());
}

#[test]
fn full_terminals_keep_every_file_until_the_terminal_releases_it() {
    let dir = tempfile::tempdir().unwrap();
    let cache = Cache::open(dir.path().to_owned()).unwrap();
    let session = Pasted::default();
    for _ in 0..256 {
        let file = cache.reserve(&session.prefix, 1).unwrap();
        locks::lock(&session.kept).push(file.into_temp_path());
    }
    assert!(cache.reserve(&session.prefix, 1).is_err());
    assert!(locks::lock(&session.kept).iter().all(|file| file.is_file()));
    session.clear();
    assert!(cache.reserve(&session.prefix, 1).is_ok());
}
