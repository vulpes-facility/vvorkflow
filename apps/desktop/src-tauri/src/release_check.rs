//! The Android app compares its version with the latest release that has an
//! APK (docs/architecture/android.md, "Update notice").
use semver::Version;
use std::time::Duration;

/// The manifest that the release workflow adds to a release after its APK.
pub(crate) const MANIFEST: &str =
    "https://github.com/vulpes-facility/vvorkflow/releases/latest/download/android.json";
/// A manifest has a few bytes.
const LIMIT: usize = 64 * 1024;
const MALFORMED: &str = "The manifest of the latest release is not valid.";
const UNREACHABLE: &str = "Could not read the manifest of the latest release.";

#[derive(serde::Deserialize)]
struct Manifest {
    version: String,
}

/// The tag of the latest release when it is newer than `current`.
///
/// The version has three numbers, as the tag of a release
/// ([`crate::release_page::checked_tag`]), so a prerelease or build version
/// is not valid.
pub(crate) fn newer(manifest: &[u8], current: &Version) -> Result<Option<String>, &'static str> {
    let Manifest { version } = serde_json::from_slice(manifest).map_err(|_| MALFORMED)?;
    let tag = format!("v{version}");
    crate::release_page::checked_tag(Some(&tag)).map_err(|_| MALFORMED)?;
    let latest = Version::parse(&tag[1..]).map_err(|_| MALFORMED)?;
    Ok(latest.cmp_precedence(current).is_gt().then_some(tag))
}

/// Reads the manifest over HTTPS, with no redirect to another scheme.
// Only Android calls it; the tests of the desktop compile it.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub(crate) async fn manifest() -> Result<Vec<u8>, &'static str> {
    let mut answer = client()
        .map_err(|_| UNREACHABLE)?
        .get(MANIFEST)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|_| UNREACHABLE)?;
    let mut body = Vec::new();
    while let Some(chunk) = answer.chunk().await.map_err(|_| UNREACHABLE)? {
        if body.len() + chunk.len() > LIMIT {
            return Err(MALFORMED);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

/// The verifier of the platform needs a Kotlin part on Android, so the
/// client trusts the roots of the Mozilla program that the app includes.
/// rustls takes its crypto provider from its one feature, `ring`, as the
/// connections of the engine do.
fn client() -> reqwest::Result<reqwest::Client> {
    let mut roots = rustls::RootCertStore::empty();
    roots.add_parsable_certificates(webpki_root_certs::TLS_SERVER_ROOT_CERTS.iter().cloned());
    let tls = rustls::ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth();
    reqwest::Client::builder()
        .tls_backend_preconfigured(tls)
        .https_only(true)
        .timeout(Duration::from_secs(20))
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check(version: &str, current: &str) -> Result<Option<String>, &'static str> {
        let manifest = serde_json::json!({ "version": version });
        newer(
            manifest.to_string().as_bytes(),
            &Version::parse(current).unwrap(),
        )
    }

    #[test]
    fn a_later_release_gives_its_tag_and_an_equal_or_earlier_one_gives_none() {
        for (version, current) in [
            ("0.17.0", "0.16.0"),
            ("0.16.1", "0.16.0"),
            ("1.0.0", "0.99.99"),
            ("0.10.0", "0.9.0"),
            ("0.16.0", "0.16.0-rc.1"),
        ] {
            assert_eq!(
                check(version, current),
                Ok(Some(format!("v{version}"))),
                "{version}"
            );
        }
        for (version, current) in [
            ("0.16.0", "0.16.0"),
            ("0.15.9", "0.16.0"),
            ("0.9.0", "0.10.0"),
        ] {
            assert_eq!(check(version, current), Ok(None), "{version}");
        }
    }

    #[test]
    fn a_manifest_without_a_plain_release_version_is_not_valid() {
        for version in [
            "",
            "v",
            "v0.17.0",
            "0.17",
            "0.17.0-rc.1",
            "0.17.0+build",
            "01.2.3",
            "vv0.17.0",
            " 0.17.0",
        ] {
            assert_eq!(check(version, "0.16.0"), Err(MALFORMED), "{version:?}");
        }
        let current = Version::new(0, 16, 0);
        for manifest in [&b""[..], b"[]", b"{}", br#"{"version":17}"#, b"<html>"] {
            assert_eq!(newer(manifest, &current), Err(MALFORMED));
        }
    }

    #[test]
    fn the_check_reads_the_android_manifest_that_the_release_uploads_after_its_apk() {
        assert_eq!(
            MANIFEST.strip_suffix("android.json"),
            Some("https://github.com/vulpes-facility/vvorkflow/releases/latest/download/")
        );
        let release = include_str!("../../../../.github/workflows/release.yml");
        let upload = |file| release.find(&format!(r#"gh release upload "$TAG" "${file}""#));
        assert!(upload("apk").unwrap() < upload("manifest").unwrap());
        assert!(release.contains(r#"manifest="$RUNNER_TEMP/android.json""#));
        client().unwrap();
    }
}
