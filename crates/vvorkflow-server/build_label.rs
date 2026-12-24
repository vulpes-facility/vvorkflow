//! Turn the output of git describe --long into a display label.
//! Keep this separate from the release used for engine addresses and updates.
use semver::Version;

/// Release jobs supply the tag directly, even in a checkout without Git.
pub fn for_build(
    version: &str,
    release_tag: Option<&str>,
    describe: impl FnOnce() -> Option<String>,
) -> String {
    if let Some(tag) = release_tag {
        assert_eq!(
            tag.strip_prefix('v'),
            Some(version),
            "The release tag must match the configured version"
        );
        return version.to_owned();
    }
    label(version, describe().as_deref())
}

pub fn label(version: &str, description: Option<&str>) -> String {
    description
        .and_then(|text| from_tag(version, text))
        .unwrap_or_else(|| format!("{version}-dev"))
}

fn from_tag(version: &str, text: &str) -> Option<String> {
    let (base, sha) = text.rsplit_once("-g")?;
    let (tag, distance) = base.rsplit_once('-')?;
    let tag = tag.strip_prefix('v')?;
    let release = Version::parse(tag).ok()?;
    if !release.pre.is_empty()
        || !release.build.is_empty()
        || !(7..=64).contains(&sha.len())
        || !sha.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return None;
    }
    let count = distance.parse::<u64>().ok()?;
    if count == 0 {
        return (tag == version).then(|| version.to_owned());
    }
    let minor = release.minor.checked_add(1)?;
    Some(format!("{}.{minor}.0-dev.{count}+{sha}", release.major))
}
