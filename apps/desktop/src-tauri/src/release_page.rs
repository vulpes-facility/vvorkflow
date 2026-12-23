//! The Android view can select a release, but cannot supply a URL.
const INVALID: &str = "Invalid release tag.";

pub(crate) fn checked_tag(tag: Option<&str>) -> Result<Option<&str>, &'static str> {
    let Some(tag) = tag else {
        return Ok(None);
    };
    let mut parts = tag.strip_prefix('v').ok_or(INVALID)?.split('.');
    for _ in 0..3 {
        let part = parts.next().ok_or(INVALID)?;
        if part.is_empty() || !part.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(INVALID);
        }
    }
    if parts.next().is_some() {
        return Err(INVALID);
    }
    Ok(Some(tag))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_the_index_or_three_decimal_components() {
        assert_eq!(checked_tag(None), Ok(None));
        for tag in ["v0.16.0", "v10.2.345"] {
            assert_eq!(checked_tag(Some(tag)), Ok(Some(tag)));
        }
    }

    #[test]
    fn rejects_urls_and_anything_outside_the_tag() {
        for tag in [
            "",
            "1.2.3",
            "V1.2.3",
            "v1.2",
            "v1..3",
            "v1.2.3.4",
            "v1.2.3-rc",
            "v1.2.３",
            "v1.2.3\n",
            "v1.2.3?x",
            "v1.2.3#x",
            "v1.2.3%5c",
            "v1.2.3%2f",
            "v1.2.3//",
            "https://github.com/vulpes-facility/vvorkflow/releases",
        ] {
            assert_eq!(checked_tag(Some(tag)), Err(INVALID), "{tag:?}");
        }
    }
}
