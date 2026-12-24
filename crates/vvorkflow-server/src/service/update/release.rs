//! Schema 1 binds the package set and the digest of each installed executable.
use super::error;
use super::source::{ReleaseSource, Verifier};
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use vvorkflow_protocol::FIRST_SESSION_PROTOCOL;

const RELEASES: &str = "https://github.com/vulpes-facility/vvorkflow/releases";
const MANIFEST: usize = 64 * 1024;
const SMALL: usize = 8192;
const PACKAGE: usize = 64 * 1024 * 1024;
const SERVER: &str = "vvorkflow-server";

#[derive(Serialize, Deserialize)]
pub(super) struct Signed {
    pub data: String,
    signature: String,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Proof {
    pub manifest: Signed,
    sums: Signed,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Release {
    schema: u32,
    product: String,
    pub version: String,
    pub protocol: u32,
    pub first_session_protocol: u32,
    checksums: Asset,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Asset {
    pub name: String,
    pub size: usize,
    pub sha256: String,
    url: String,
    signature: String,
    target: Option<String>,
    format: Option<String>,
    binary_sha256: Option<String>,
}

pub(super) fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn digest(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

pub(super) fn stable(s: &str) -> Result<Version, String> {
    let v = Version::parse(s).map_err(error)?;
    if s.len() > 20 || !v.pre.is_empty() || !v.build.is_empty() {
        return Err("Expected a stable engine version.".into());
    }
    Ok(v)
}

async fn text(source: &impl ReleaseSource, url: &str, limit: usize) -> Result<String, String> {
    String::from_utf8(source.get(url, limit).await?).map_err(error)
}

impl Signed {
    async fn fetch(source: &impl ReleaseSource, url: &str, limit: usize) -> Result<Self, String> {
        Ok(Self {
            data: text(source, url, limit).await?,
            signature: text(source, &format!("{url}.sig"), SMALL).await?,
        })
    }

    fn parse(&self, key: &impl Verifier) -> Result<Release, String> {
        if self.data.len() > MANIFEST || self.signature.len() > SMALL {
            return Err("Oversized release manifest.".into());
        }
        let version = key.verify("engine.json", self.data.as_bytes(), &self.signature)?;
        let release: Release = serde_json::from_str(&self.data).map_err(error)?;
        release.validate(&version)?;
        Ok(release)
    }
}

impl Proof {
    pub async fn latest(
        source: &impl ReleaseSource,
        key: &impl Verifier,
    ) -> Result<(Self, Release), String> {
        let url = format!("{RELEASES}/latest/download/engine.json");
        let manifest = Signed::fetch(source, &url, MANIFEST).await?;
        let release = manifest.parse(key)?;
        let sums = Signed::fetch(source, &release.checksums.url, release.checksums.size).await?;
        release.verify_sums(key, &sums)?;
        Ok((Self { manifest, sums }, release))
    }

    pub fn resume(&self, key: &impl Verifier) -> Result<Release, String> {
        let release = self.manifest.parse(key)?;
        release.verify_sums(key, &self.sums)?;
        Ok(release)
    }
}

impl Asset {
    fn validate(&self, v: &str, name: &str, limit: usize) -> Result<(), String> {
        if self.name != name
            || self.url != format!("{RELEASES}/download/v{v}/{name}")
            || self.signature != format!("{name}.sig")
            || !(1..=limit).contains(&self.size)
            || !digest(&self.sha256)
        {
            return Err(format!("Invalid release metadata for {name}."));
        }
        Ok(())
    }

    pub fn binary(&self) -> Result<&str, String> {
        self.binary_sha256
            .as_deref()
            .filter(|s| digest(s))
            .ok_or_else(|| "Missing or invalid engine digest.".into())
    }

    fn verify(
        &self,
        key: &impl Verifier,
        version: &str,
        bytes: &[u8],
        signature: &str,
    ) -> Result<(), String> {
        if bytes.len() != self.size
            || signature.len() > SMALL
            || key.verify(&self.name, bytes, signature)? != version
            || hash(bytes) != self.sha256
        {
            return Err(format!("Release file check failed for {}.", self.name));
        }
        Ok(())
    }

    pub async fn download(
        &self,
        source: &impl ReleaseSource,
        key: &impl Verifier,
        version: &str,
    ) -> Result<Vec<u8>, String> {
        let data = source.get(&self.url, self.size).await?;
        let signature = text(source, &format!("{}.sig", self.url), SMALL).await?;
        self.verify(key, version, &data, &signature)?;
        Ok(data)
    }
}

impl Release {
    fn asset(&self, arch: &str, format: &str) -> Result<&Asset, String> {
        let target = format!("{arch}-unknown-linux-musl");
        self.assets
            .iter()
            .find(|a| a.target.as_deref() == Some(&target) && a.format.as_deref() == Some(format))
            .ok_or_else(|| format!("Missing {format} for {target}."))
    }

    pub fn select(&self, deb: bool) -> Result<Vec<&Asset>, String> {
        let arch = std::env::consts::ARCH;
        if deb {
            Ok(vec![
                self.asset(arch, "deb")?,
                self.asset(arch, "deb-meta")?,
            ])
        } else {
            Ok(vec![self.asset(arch, "tar.gz")?])
        }
    }

    fn validate(&self, signed: &str) -> Result<(), String> {
        let v = &self.version;
        stable(v)?;
        if self.schema != 1
            || self.product != SERVER
            || signed != v
            || self.assets.len() != 6
            || self.protocol < FIRST_SESSION_PROTOCOL
            || !(1..=self.protocol).contains(&self.first_session_protocol)
            || self.checksums.format.is_some()
            || self.checksums.target.is_some()
            || self.checksums.binary_sha256.is_some()
        {
            return Err("Unexpected engine release or incompatible protocol.".into());
        }
        self.checksums.validate(v, "SHA256SUMS", SMALL)?;
        for (arch, tar, deb) in [("x86_64", "x64", "amd64"), ("aarch64", "arm64", "arm64")] {
            let archive = self.asset(arch, "tar.gz")?;
            let package = self.asset(arch, "deb")?;
            let meta = self.asset(arch, "deb-meta")?;
            archive.validate(v, &format!("{SERVER}_{v}_linux-{tar}.tar.gz"), PACKAGE)?;
            package.validate(v, &format!("{SERVER}-{v}_{v}_{deb}.deb"), PACKAGE)?;
            meta.validate(v, &format!("{SERVER}_{v}_{deb}.deb"), PACKAGE)?;
            if archive.binary()? != package.binary()? || meta.binary_sha256.is_some() {
                return Err("Inconsistent executable digests.".into());
            }
        }
        Ok(())
    }

    fn verify_sums(&self, key: &impl Verifier, sums: &Signed) -> Result<(), String> {
        self.checksums
            .verify(key, &self.version, sums.data.as_bytes(), &sums.signature)?;
        let expected: String = self
            .assets
            .iter()
            .map(|a| format!("{}  {}\n", a.sha256, a.name))
            .collect();
        if sums.data != expected {
            return Err("SHA256SUMS differs from the signed manifest.".into());
        }
        Ok(())
    }
}
