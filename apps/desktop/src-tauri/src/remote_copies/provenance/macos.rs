//! Download provenance for a private, completed cache file on macOS.
use objc2::rc::autoreleasepool;
use objc2_core_services::{
    kLSQuarantineAgentNameKey, kLSQuarantineTypeKey, kLSQuarantineTypeOtherDownload,
};
use objc2_foundation::{NSDictionary, NSString, NSURL, NSURLQuarantinePropertiesKey};
use std::path::Path;

pub(crate) fn mark(path: &Path) -> Result<(), String> {
    autoreleasepool(|_| {
        let file = || NSURL::from_file_path(path).ok_or("Invalid download URL.");
        let url = file()?;
        let agent = NSString::from_str("vvorkflow");
        // SAFETY: these system constants live for the process. The quarantine
        // resource takes a Launch Services dictionary with string keys and
        // string values for the download type and agent name.
        let (key, values) = unsafe {
            let values = NSDictionary::<NSString, NSString>::from_slices::<NSString>(
                &[
                    kLSQuarantineTypeKey.as_ref(),
                    kLSQuarantineAgentNameKey.as_ref(),
                ],
                &[kLSQuarantineTypeOtherDownload.as_ref(), &*agent],
            );
            (NSURLQuarantinePropertiesKey, values)
        };
        let mut stored = None;
        // SAFETY: the dictionary has the required value type. Read the
        // resulting resource as an object from a new URL to bypass caching.
        unsafe {
            url.setResourceValue_forKey_error(Some(&values), key)
                .map_err(|e| e.to_string())?;
            file()?
                .getResourceValue_forKey_error(&mut stored, key)
                .map_err(|e| e.to_string())?;
        }
        if stored.is_none() {
            return Err("The file system did not store the quarantine mark.".into());
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_download_gets_a_quarantine_attribute() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("document.docm");
        std::fs::write(&path, b"test").unwrap();
        mark(&path).unwrap();
        let attribute = std::process::Command::new("/usr/bin/xattr")
            .args(["-p", "com.apple.quarantine"])
            .arg(&path)
            .output()
            .unwrap();
        assert!(attribute.status.success());
        assert!(!attribute.stdout.is_empty());
        std::fs::remove_file(&path).unwrap();
        assert!(mark(&path).is_err());
    }
}
