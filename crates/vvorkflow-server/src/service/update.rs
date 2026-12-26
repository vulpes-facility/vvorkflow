//! Manual and scheduled updates. The installed candidate repeats the checks under
//! the same installation lock before asking systemd to change ownership.
mod payload;
mod release;
mod source;

use super::auto::{Attempt, Outcome};
use super::{ENGINE_VERSION, Layout, Manager, Profile, error, install_locked, systemd};
use release::{Proof, Release, hash, stable};
use semver::Version;
use serde::{Deserialize, Serialize};
use source::{Github, ReleaseSource, Verifier};
use std::fs::{self, File};
use std::io::{self, Read};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::time::Duration;
use vvorkflow_protocol::{FIRST_SESSION_PROTOCOL, PROTOCOL_VERSION};
use vvorkflow_server::EngineClient;

const HANDOFF: &str = "VVORKFLOW_PENDING_MANIFEST";

#[derive(Serialize, Deserialize)]
struct Record {
    highest: String,
    pending: Option<Pending>,
}

#[derive(Serialize, Deserialize)]
struct Pending {
    uid: u32,
    root: PathBuf,
    deb: bool,
    proof: Proof,
}

impl Record {
    fn load(layout: &Layout, uid: u32) -> Result<Self, String> {
        let path = layout.data.join("engine-update.json");
        let file = match File::options()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path)
        {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                return Ok(Self {
                    highest: ENGINE_VERSION.into(),
                    pending: None,
                });
            }
            Err(e) => return Err(error(e)),
        };
        let meta = file.metadata().map_err(error)?;
        if !meta.is_file()
            || meta.uid() != uid
            || meta.mode() & 0o077 != 0
            || meta.len() > 512 * 1024
        {
            return Err("Expected a private update record for this user.".into());
        }
        serde_json::from_reader(file.take(512 * 1024)).map_err(error)
    }

    fn save(&self, layout: &Layout) -> Result<(), String> {
        layout.persist(&layout.data.join("engine-update.json"), self)
    }

    fn resume(
        &self,
        key: &impl Verifier,
        uid: u32,
        root: &Path,
        deb: bool,
    ) -> Result<Release, String> {
        let pending = self.pending.as_ref().ok_or("No pending update.")?;
        if pending.uid != uid || pending.root != root || pending.deb != deb {
            return Err("Resume with the same account, projects root and package format.".into());
        }
        let release = pending.proof.resume(key)?;
        if self.highest != release.version {
            return Err("Pending release differs from the recorded version.".into());
        }
        Ok(release)
    }
}

fn installed_floor(layout: &Layout, highest: &str) -> Result<Version, String> {
    let mut floor = stable(highest)?.max(stable(ENGINE_VERSION)?);
    for deb in [false, true] {
        let path = layout.binary(ENGINE_VERSION, deb);
        let entries = match fs::read_dir(path.parent().unwrap().parent().unwrap()) {
            Ok(entries) => entries,
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(error(e)),
        };
        for item in entries {
            let item = item.map_err(error)?;
            if let Some(name) = item.file_name().to_str()
                && let Ok(v) = Version::parse(name)
            {
                floor = floor.max(v);
            }
        }
    }
    Ok(floor)
}

fn eligible(
    release: &Release,
    mut floor: Version,
    hosts: &[(Version, u32)],
    resume: bool,
) -> Result<bool, String> {
    for (version, protocol) in hosts {
        if !(release.first_session_protocol..=release.protocol).contains(protocol) {
            return Err(format!(
                "Engine {version} uses incompatible session protocol {protocol}."
            ));
        }
        floor = floor.max(version.clone());
    }
    let target = stable(&release.version)?;
    if target == floor && !resume && release.version == ENGINE_VERSION {
        return Ok(false);
    }
    if target < floor || (target == floor && !resume) {
        return Err(format!(
            "Refusing release {target}. Highest active, installed or recorded version is {floor}."
        ));
    }
    Ok(true)
}

async fn inspect(
    profile: &Profile,
    layout: &Layout,
    record: &Record,
    release: &Release,
    show: bool,
) -> Result<bool, String> {
    let mut hosts = Vec::new();
    for engine in profile.running()? {
        let hello = tokio::time::timeout(
            Duration::from_secs(3),
            EngineClient::local_hello(engine.endpoint.clone()),
        )
        .await
        .map_err(error)?
        .ok_or("A live engine did not answer hello.")?;
        let version = hello.engine_version.ok_or("Unknown live engine version.")?;
        if engine.version().as_deref() != Some(&version)
            || !engine.endpoint.is_running().map_err(error)?
        {
            return Err("A live engine changed during the update. Try again.".into());
        }
        hosts.push((stable(&version)?, hello.protocol));
    }
    if show {
        println!(
            "Release {} supports session protocols {} through {}. Use the matching desktop release.",
            release.version, release.first_session_protocol, release.protocol
        );
        for (version, protocol) in &hosts {
            println!("Running engine {version} uses protocol {protocol}.");
        }
    }
    eligible(
        release,
        installed_floor(layout, &record.highest)?,
        &hosts,
        record.pending.is_some(),
    )
}

async fn stage(
    source: &impl ReleaseSource,
    key: &impl Verifier,
    profile: &Profile,
    layout: &Layout,
    record: &Record,
    release: &Release,
) -> Result<(), String> {
    let pending = record.pending.as_ref().ok_or("No pending update.")?;
    let mut files = Vec::new();
    for asset in release.select(pending.deb)? {
        files.push((asset, asset.download(source, key, &release.version).await?));
    }
    let dest = payload::destination(layout, &release.version, pending.deb);
    let temp = payload::prepare(&dest, &files)?;
    // A new install must still beat every floor after the downloads.
    let prior = Record::load(layout, pending.uid)?;
    inspect(profile, layout, &prior, release, false).await?;
    record.save(layout)?;
    payload::publish(temp, &dest)
}

fn invoke(binary: File, digest: &str) -> Result<(), String> {
    // Execute the descriptor that was hashed, even if the name changes.
    let status = vvorkflow_engine::process::helper(format!("/proc/self/fd/{}", binary.as_raw_fd()))
        .args(["update", "apply"])
        .env(HANDOFF, digest)
        .status()
        .map_err(error)?;
    if status.success() {
        Ok(())
    } else {
        Err("The candidate did not finish. Check service status and repeat update apply.".into())
    }
}

pub(super) async fn run(
    manager: &impl Manager,
    profile: &Profile,
    layout: &Layout,
    uid: u32,
    apply: bool,
) -> Result<(), String> {
    let lock = apply.then(|| layout.lock()).transpose()?;
    execute(manager, profile, layout, uid, lock, None).await
}

pub(super) async fn execute(
    manager: &impl Manager,
    profile: &Profile,
    layout: &Layout,
    uid: u32,
    lock: Option<File>,
    scheduled: Option<&mut Attempt>,
) -> Result<(), String> {
    let feed = (Github::new()?, source::pinned()?);
    install_from(manager, profile, layout, uid, lock, scheduled, feed).await
}

async fn install_from(
    manager: &impl Manager,
    profile: &Profile,
    layout: &Layout,
    uid: u32,
    lock: Option<File>,
    mut scheduled: Option<&mut Attempt>,
    (source, key): (impl ReleaseSource, impl Verifier),
) -> Result<(), String> {
    let apply = lock.is_some();
    let mut record = Record::load(layout, uid)?;
    let handoff = std::env::var_os(HANDOFF);
    let root = profile.root.as_path();
    let resume = record.pending.is_some();
    let deb = (apply || resume) && layout.candidate()?;
    if let Some(check) = scheduled.as_deref_mut() {
        if !apply || deb || handoff.is_some() {
            return Err("Unexpected scheduled update context.".into());
        }
        super::auto::eligible(manager, profile, layout, resume).await?;
        check.result = Outcome::VerificationFailed;
    }
    if handoff.is_some() && (!apply || !resume) {
        return Err("The pending update has changed.".into());
    }
    let (proof, release) = if resume {
        (None, record.resume(&key, uid, root, deb)?)
    } else {
        let (proof, release) = Proof::latest(&source, &key).await?;
        (Some(proof), release)
    };
    if let Some(check) = scheduled.as_deref_mut() {
        check.target = Some(release.version.clone());
        check.result = Outcome::CompatibilityCheckFailed;
    }
    if !inspect(profile, layout, &record, &release, handoff.is_none()).await? {
        if let Some(check) = scheduled {
            check.result = Outcome::Current;
        }
        println!("The engine is up to date.");
        return Ok(());
    }
    if !apply {
        println!("Run update apply to install or resume the update.");
        return Ok(());
    }
    if let Some(check) = scheduled.as_deref_mut() {
        check.result = Outcome::InstallationFailed;
    }
    let v = &release.version;
    let assets = release.select(deb)?;
    let digest = assets[0].binary()?;
    if let Some(expected) = handoff {
        let pending = record.pending.as_ref().ok_or("No pending update.")?;
        if expected != hash(pending.proof.manifest.data.as_bytes()).as_str()
            || v != ENGINE_VERSION
            || release.protocol != PROTOCOL_VERSION
            || release.first_session_protocol != FIRST_SESSION_PROTOCOL
        {
            return Err("Candidate differs from the signed release.".into());
        }
        payload::installed(layout, v, deb, digest).await?;
        manager.environment().await?;
        inspect(profile, layout, &record, &release, false).await?;
        install_locked(manager, profile, layout, deb).await?;
        record.pending = None;
        return record.save(layout);
    }
    println!("Live sessions stay on the previous engine until they end.");
    if let Some(proof) = proof {
        record = Record {
            highest: v.clone(),
            pending: Some(Pending {
                uid,
                root: root.to_owned(),
                deb,
                proof,
            }),
        };
    }
    let dest = payload::destination(layout, v, deb);
    let installed = layout.binary(v, deb).try_exists().map_err(error)?;
    if !resume || (!installed && !dest.try_exists().map_err(error)?) {
        stage(&source, &key, profile, layout, &record, &release).await?;
    }
    if deb && !installed {
        return payload::instructions(&dest, &assets, v);
    }
    let binary = payload::installed(layout, v, deb, digest).await?;
    let pending = record.pending.as_ref().ok_or("No pending update.")?;
    drop(lock);
    invoke(binary, &hash(pending.proof.manifest.data.as_bytes()))?;
    if let Some(check) = scheduled {
        check.result = Outcome::Updated;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
