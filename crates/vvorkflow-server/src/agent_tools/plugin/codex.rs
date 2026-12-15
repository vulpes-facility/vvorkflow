//! Codex has no CLI switch to disable a plugin. Removing it before checking
//! the replacement would also delete the only cached copy.
use super::{ID, ORG_ID};
use std::{fs, io::Write, path::Path};
use toml_edit::DocumentMut;

const ERROR: &str = "Check the Codex plugin settings. The previous plugin must be the only mail plugin in config.toml.";

pub(super) fn set_legacy_enabled(dir: &Path, enabled: bool) -> Result<(), String> {
    let path = dir.join("config.toml");
    let meta = path.symlink_metadata().map_err(|_| ERROR)?;
    if !meta.is_file() {
        return Err(ERROR.into());
    }
    let text = fs::read_to_string(&path).map_err(|_| ERROR)?;
    let mut doc = text.parse::<DocumentMut>().map_err(|_| ERROR)?;
    let plugins = doc.get_mut("plugins").ok_or(ERROR)?;
    if plugins.get(ORG_ID).is_some() {
        return Err(ERROR.into());
    }
    let flag = plugins
        .get_mut(ID)
        .and_then(|p| p.get_mut("enabled"))
        .and_then(|p| p.as_value_mut())
        .ok_or(ERROR)?;
    if flag.as_bool() != Some(!enabled) {
        return Err(ERROR.into());
    }
    let decor = flag.decor().clone();
    *flag = toml_edit::Value::from(enabled);
    *flag.decor_mut() = decor;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    tmp.write_all(doc.to_string().as_bytes())
        .map_err(|e| e.to_string())?;
    tmp.as_file()
        .set_permissions(meta.permissions())
        .map_err(|e| e.to_string())?;
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    if fs::read_to_string(&path).map_err(|_| ERROR)? != text {
        return Err(ERROR.into());
    }
    tmp.persist(&path).map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserve_unrelated_settings_and_comments_when_switching() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.toml");
        let old = format!(
            "# my settings\n[plugins.\"vwiki@vulpes\"]\nenabled = true\n\n[plugins.\"{ID}\"]\nenabled = true # keep this\n"
        );
        fs::write(&path, &old).unwrap();
        set_legacy_enabled(dir.path(), false).unwrap();
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            old.replace("true #", "false #")
        );
        assert!(set_legacy_enabled(dir.path(), false).is_err());
        set_legacy_enabled(dir.path(), true).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), old);
        for text in [
            "bad config".to_string(),
            format!("{old}[plugins.\"{ORG_ID}\"]\nenabled = false\n"),
        ] {
            fs::write(&path, &text).unwrap();
            assert!(set_legacy_enabled(dir.path(), false).is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), text);
        }
    }
}
