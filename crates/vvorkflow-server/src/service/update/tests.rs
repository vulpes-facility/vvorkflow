use super::*;
use flate2::{Compression, write::GzEncoder};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::os::unix::fs::symlink;
use vvorkflow_engine::RealPath;
use vvorkflow_protocol::locks::lock;
use vvorkflow_server::Endpoint;

const VERSION: &str = "9999.1.0";
const SERVER: &str = "vvorkflow-server";

struct Files(HashMap<String, Vec<u8>>);

impl ReleaseSource for Files {
    async fn get(&self, url: &str, limit: usize) -> Result<Vec<u8>, String> {
        let name = url.rsplit('/').next().unwrap();
        let bytes = self.0.get(name).ok_or("Missing file.")?;
        assert!(bytes.len() <= limit);
        Ok(bytes.clone())
    }
}

struct Key;

impl Verifier for Key {
    fn verify(&self, name: &str, data: &[u8], signature: &str) -> Result<String, String> {
        if signature != format!("{name}:{}", hash(data)) {
            return Err("Invalid signature.".into());
        }
        Ok(VERSION.into())
    }
}

fn archive(last: &str, kind: tar::EntryType) -> Vec<u8> {
    let mut tar = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
    for name in [SERVER, "vvorkflow-engine@.service", last] {
        let mut header = tar::Header::new_ustar();
        header.as_mut_bytes()[..name.len()].copy_from_slice(name.as_bytes());
        header.set_size(4);
        header.set_mode(0o6777);
        header.set_entry_type(if name == last {
            kind
        } else {
            tar::EntryType::Regular
        });
        header.set_cksum();
        tar.append(&header, &b"file"[..]).unwrap();
    }
    tar.into_inner().unwrap().finish().unwrap()
}

impl Files {
    fn put(&mut self, name: &str, data: Vec<u8>) -> Value {
        let digest = hash(&data);
        let size = data.len();
        let sig = format!("{name}.sig");
        self.0
            .insert(sig.clone(), format!("{name}:{digest}").into_bytes());
        self.0.insert(name.into(), data);
        json!({"name":name,"url":format!("https://github.com/vulpes-facility/vvorkflow/releases/download/v{VERSION}/{name}"),
            "sha256":digest,"size":size,"signature":sig})
    }

    fn new(bytes: Vec<u8>) -> Self {
        let mut files = Files(HashMap::new());
        let mut assets = vec![];
        let mut sums = String::new();
        for (arch, tar, deb) in [("aarch64", "arm64", "arm64"), ("x86_64", "x64", "amd64")] {
            for (format, name) in [
                ("tar.gz", format!("{SERVER}_{VERSION}_linux-{tar}.tar.gz")),
                ("deb", format!("{SERVER}-{VERSION}_{VERSION}_{deb}.deb")),
                ("deb-meta", format!("{SERVER}_{VERSION}_{deb}.deb")),
            ] {
                let mut asset = files.put(
                    &name,
                    if format == "tar.gz" {
                        bytes.clone()
                    } else {
                        name.as_bytes().to_vec()
                    },
                );
                asset["format"] = json!(format);
                asset["target"] = json!(format!("{arch}-unknown-linux-musl"));
                if format != "deb-meta" {
                    asset["binarySha256"] = json!(hash(b"file"));
                }
                sums.push_str(&format!("{}  {name}\n", asset["sha256"].as_str().unwrap()));
                assets.push(asset);
            }
        }
        let sums = files.put("SHA256SUMS", sums.into_bytes());
        let manifest = json!({"schema":1,"version":VERSION,"product":SERVER,"protocol":PROTOCOL_VERSION,
            "firstSessionProtocol":FIRST_SESSION_PROTOCOL,"assets":assets,"checksums":sums});
        files.put("engine.json", manifest.to_string().into_bytes());
        files
    }
}

fn fixture() -> Files {
    Files::new(archive("LICENSE", tar::EntryType::Regular))
}

#[tokio::test]
async fn verify_before_parsing_and_require_the_exact_release_set() {
    let mut files = fixture();
    let manifest: Value = serde_json::from_slice(&files.0["engine.json"]).unwrap();
    files.0.insert("engine.json".into(), b"{".to_vec());
    assert!(matches!(Proof::latest(&files,&Key).await, Err(e) if e == "Invalid signature."));
    for (path, bad) in [
        ("/version", json!("1.0.0")),
        ("/protocol", json!(FIRST_SESSION_PROTOCOL - 1)),
        ("/assets/0/target", json!("x86_64-unknown-linux-musl")),
        ("/assets/0/url", json!("https://github.com/another")),
        ("/assets/1/binarySha256", json!(hash(b"other"))),
        ("/assets/2/size", json!(u32::MAX)),
        ("/checksums/signature", json!("other.sig")),
    ] {
        let mut changed = manifest.clone();
        *changed.pointer_mut(path).unwrap() = bad;
        files.put("engine.json", changed.to_string().into_bytes());
        assert!(Proof::latest(&files, &Key).await.is_err(), "{path}");
    }
    let mut changed = manifest;
    changed["checksums"] = files.put("SHA256SUMS", b"omission\n".to_vec());
    files.put("engine.json", changed.to_string().into_bytes());
    assert!(Proof::latest(&files, &Key).await.is_err());
    for bad in ["1.0.0-beta", "1.0.0+xyz", "1.0", "1.00.0"] {
        assert!(stable(bad).is_err());
    }
}

#[tokio::test]
async fn refuse_replay_and_excluded_live_protocols_even_on_resume() {
    let (_, release) = Proof::latest(&fixture(), &Key).await.unwrap();
    let old = stable(ENGINE_VERSION).unwrap();
    let v = stable(VERSION).unwrap();
    assert!(eligible(&release, old.clone(), &[], false).unwrap());
    assert!(eligible(&release, v.clone(), &[], false).is_err());
    assert!(eligible(&release, v.clone(), &[], true).unwrap());
    for protocol in [FIRST_SESSION_PROTOCOL - 1, PROTOCOL_VERSION + 1] {
        assert!(eligible(&release, v.clone(), &[(old.clone(), protocol)], true).is_err());
    }
    let newer = stable("9999.2.0").unwrap();
    assert!(eligible(&release, newer.clone(), &[], true).is_err());
    assert!(eligible(&release, old, &[(newer, PROTOCOL_VERSION)], true).is_err());
}

#[tokio::test]
async fn reject_links_traversal_duplicates_and_trailing_data_without_publication() {
    let home = tempfile::tempdir().unwrap();
    let dest = home.path().join(VERSION);
    let valid = archive("LICENSE", tar::EntryType::Regular);
    for bytes in [
        archive("../outside", tar::EntryType::Regular),
        archive("LICENSE", tar::EntryType::Symlink),
        archive("LICENSE", tar::EntryType::Link),
        archive(SERVER, tar::EntryType::Regular),
        valid[..valid.len() - 5].to_vec(),
        [valid.clone(), valid].concat(),
    ] {
        let files = Files::new(bytes.clone());
        let (_, release) = Proof::latest(&files, &Key).await.unwrap();
        let asset = release.select(false).unwrap()[0];
        assert!(payload::prepare(&dest, &[(asset, bytes)]).is_err());
        assert_eq!(fs::read_dir(home.path()).unwrap().count(), 0);
    }
}

#[tokio::test]
async fn resume_only_the_verified_account_root_version_and_format() {
    let home = tempfile::tempdir().unwrap();
    let root = home.path();
    let layout = Layout::under(root.into(), root.into());
    let profile = Profile {
        endpoint: Endpoint::in_folder(root.join("run")),
        settings: root.join("settings.json"),
        root: RealPath::resolve(root).unwrap(),
    };
    let lock = lock(&layout);
    let uid = lock.metadata().unwrap().uid();
    let mut files = fixture();
    let (proof, release) = Proof::latest(&files, &Key).await.unwrap();
    let record = Record {
        highest: VERSION.into(),
        pending: Some(Pending {
            uid,
            root: root.into(),
            deb: false,
            proof,
        }),
    };
    let asset = release.select(false).unwrap()[0];
    let bytes = files.0[&asset.name].clone();
    files.put(&asset.name, vec![0; bytes.len()]);
    assert!(
        stage(&files, &Key, &profile, &layout, &record, &release)
            .await
            .is_err()
    );
    assert!(Record::load(&layout, uid).unwrap().pending.is_none());
    record.save(&layout).unwrap();
    assert!(layout.lock().is_err());
    drop(lock);
    let _lock = lock(&layout);
    let mut saved = Record::load(&layout, uid).unwrap();
    assert!(saved.resume(&Key, uid + 1, root, false).is_err());
    assert!(
        saved
            .resume(&Key, uid, Path::new("/another"), false)
            .is_err()
    );
    assert!(saved.resume(&Key, uid, root, true).is_err());
    let resumed = saved.resume(&Key, uid, root, false).unwrap();
    stage(&fixture(), &Key, &profile, &layout, &saved, &resumed)
        .await
        .unwrap();
    let binary = layout.binary(VERSION, false);
    assert_eq!(fs::metadata(&binary).unwrap().mode() & 0o7777, 0o755);
    assert_eq!(
        installed_floor(&layout, ENGINE_VERSION).unwrap(),
        stable(VERSION).unwrap()
    );
    let digest = asset.binary().unwrap();
    payload::installed(&layout, VERSION, false, digest)
        .await
        .unwrap();
    fs::write(&binary, "modified").unwrap();
    assert!(
        payload::installed(&layout, VERSION, false, digest)
            .await
            .is_err()
    );
    assert!(
        stage(&fixture(), &Key, &profile, &layout, &saved, &resumed)
            .await
            .is_err()
    );
    assert_eq!(fs::read(&binary).unwrap(), b"modified");
    fs::remove_file(&binary).unwrap();
    symlink(root.join("other"), &binary).unwrap();
    assert!(
        payload::installed(&layout, VERSION, false, digest)
            .await
            .is_err()
    );
    saved.highest = "9999.2.0".into();
    assert!(saved.resume(&Key, uid, root, false).is_err());
    saved.highest = VERSION.into();
    saved
        .pending
        .as_mut()
        .unwrap()
        .proof
        .manifest
        .data
        .push(' ');
    assert!(saved.resume(&Key, uid, root, false).is_err());
}

#[tokio::test]
async fn stage_both_debs_and_check_them_again_before_printing_instructions() {
    let files = fixture();
    let (_, release) = Proof::latest(&files, &Key).await.unwrap();
    let assets = release.select(true).unwrap();
    assert_eq!(assets.len(), 2);
    let mut packages = Vec::new();
    for asset in &assets {
        packages.push((*asset, asset.download(&files, &Key, VERSION).await.unwrap()));
    }
    let home = tempfile::tempdir().unwrap();
    let dest = home.path().join("user's packages");
    let staged = payload::prepare(&dest, &packages).unwrap();
    payload::publish(staged, &dest).unwrap();
    payload::instructions(&dest, &assets, VERSION).unwrap();
    fs::write(dest.join(&assets[1].name), b"bad").unwrap();
    assert!(payload::instructions(&dest, &assets, VERSION).is_err());
}

#[tokio::test]
async fn scheduled_apply_verifies_the_feed_and_preserves_a_failed_handoff_for_retry() {
    let host = crate::service::auto::tests::Host::new();
    let layout = &host.layout;
    let mut check = Attempt::start();
    let mut files = fixture();
    files.0.remove("engine.json.sig");
    let apply = async |files, check: &mut Attempt| {
        install_from(
            &host,
            &host.profile,
            layout,
            host.uid,
            Some(lock(&layout)),
            Some(check),
            (files, Key),
        )
        .await
    };
    assert!(apply(files, &mut check).await.is_err());
    assert_eq!(check.result, Outcome::VerificationFailed);
    assert!(Record::load(layout, host.uid).unwrap().pending.is_none());
    // The four-byte test executable cannot run. Its verified installation
    // remains pending and retries without a new feed or another publication.
    for files in [fixture(), Files(HashMap::new())] {
        assert!(apply(files, &mut check).await.is_err());
        assert_eq!(check.result, Outcome::InstallationFailed);
        assert_eq!(check.target.as_deref(), Some(VERSION));
        assert!(Record::load(layout, host.uid).unwrap().pending.is_some());
        assert!(layout.binary(VERSION, false).exists());
        assert!(layout.selected_archive().unwrap());
    }
}
