//! Turn the output of git describe --long into a display label.
//! Keep this separate from the release used for engine addresses and updates.
use semver::Version;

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
