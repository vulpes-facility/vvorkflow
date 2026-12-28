//! The app and the local daemon use the same device identity. Only the
//! public certificate crosses the local IPC or leaves the computer.
#[cfg(any(unix, feature = "host"))]
use std::path::PathBuf;
#[cfg(any(unix, feature = "host"))]
use vvorkflow_protocol::EngineError;

use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio_rustls::rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};

pub(super) const NAME: &str = "device.vvorkflow.invalid";

pub struct Device(Stored);

#[derive(Serialize, Deserialize)]
struct Stored {
    certificate: String,
    key: String,
}

impl Device {
    pub fn generate() -> Result<Self, String> {
        let pair =
            rcgen::generate_simple_self_signed(vec![NAME.into()]).map_err(|e| e.to_string())?;
        Ok(Self(Stored {
            certificate: STANDARD.encode(pair.cert.der()),
            key: STANDARD.encode(pair.signing_key.serialize_der()),
        }))
    }

    pub fn certificate(&self) -> &str {
        &self.0.certificate
    }

    pub fn fingerprint(&self) -> Result<String, String> {
        Ok(format!(
            "{:x}",
            Sha256::digest(decode(&self.0.certificate)?)
        ))
    }

    pub(super) fn chain(&self) -> Result<Vec<CertificateDer<'static>>, String> {
        Ok(vec![decode(&self.0.certificate)?])
    }

    pub(super) fn key(&self) -> Result<PrivateKeyDer<'static>, String> {
        let bytes = STANDARD
            .decode(&self.0.key)
            .map_err(|_| "Invalid device key.")?;
        Ok(PrivatePkcs8KeyDer::from(bytes).into())
    }

    #[cfg(feature = "host")]
    pub fn trust_path() -> Result<PathBuf, String> {
        let folder = dirs::config_dir()
            .ok_or("No user configuration folder.")?
            .join(crate::PROFILE_DIR)
            .join("direct");
        #[cfg(unix)]
        {
            use std::os::unix::fs::{DirBuilderExt, MetadataExt};
            std::fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(&folder)
                .map_err(io_error)?;
            let info = folder.symlink_metadata().map_err(io_error)?;
            if !info.is_dir()
                || info.mode() & 0o077 != 0
                || info.uid() != unsafe { libc::geteuid() }
            {
                return Err("The direct connection folder must be private to this user.".into());
            }
        }
        #[cfg(windows)]
        std::fs::create_dir_all(&folder).map_err(io_error)?;
        Ok(folder.join("trusted.json"))
    }

    /// The identity of this user. Each failure is `failedPrecondition`.
    #[cfg(all(unix, feature = "host"))]
    pub fn load() -> Result<Self, EngineError> {
        Self::from_file(
            Self::trust_path()
                .map_err(EngineError::failed)?
                .with_file_name("device.json"),
        )
    }

    /// Load the identity in an isolated app sandbox. Each failure is
    /// `failedPrecondition`, also a key that other users can read: the
    /// identity, not the user, has the wrong permissions.
    #[cfg(unix)]
    pub fn from_file(path: PathBuf) -> Result<Self, EngineError> {
        let data = crate::secret::file(&path, || {
            let device = Self::generate().map_err(std::io::Error::other)?;
            serde_json::to_vec(&device.0).map_err(std::io::Error::other)
        })
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::PermissionDenied => {
                EngineError::failed("The device key must be private to this user.")
            }
            _ => EngineError::failed(io_error(e)),
        })?;
        serde_json::from_slice(&data)
            .map(Self)
            .map_err(|_| EngineError::failed("Invalid device identity."))
    }

    /// The identity of this user. Each failure is `failedPrecondition`.
    #[cfg(all(windows, feature = "host"))]
    pub fn load() -> Result<Self, EngineError> {
        let lock = Self::trust_path()
            .map_err(EngineError::failed)?
            .with_file_name("device.lock");
        let data = crate::secret::system(&lock, "direct-device", || {
            let device = Self::generate().map_err(std::io::Error::other)?;
            serde_json::to_string(&device.0).map_err(std::io::Error::other)
        })
        .map_err(|e| EngineError::failed(io_error(e)))?;
        serde_json::from_str(&data)
            .map(Self)
            .map_err(|_| EngineError::failed("Invalid device identity."))
    }
}

#[cfg(any(unix, feature = "host"))]
fn io_error(e: std::io::Error) -> String {
    format!("Cannot access the device identity: {e}")
}

pub(super) fn decode(text: &str) -> Result<CertificateDer<'static>, String> {
    STANDARD
        .decode(text)
        .map(CertificateDer::from)
        .map_err(|_| "Invalid device certificate.".into())
}

#[cfg(all(test, unix))]
#[test]
fn never_replace_or_load_an_exposed_key() {
    use std::os::unix::fs::PermissionsExt;
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("device.json");
    let first = Device::from_file(path.clone()).unwrap();
    assert_eq!(
        Device::from_file(path.clone()).unwrap().certificate(),
        first.certificate()
    );
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert!(Device::from_file(path).is_err());
}
