//! The quarantine of macOS on a copy of a remote file.

use std::path::Path;

/// Puts the quarantine (`NSURLQuarantinePropertiesKey`) on `path`, a copy of
/// a remote file. An error blocks the launch, so until this is written no
/// copy opens on macOS.
pub(crate) fn mark(_path: &Path) -> Result<(), String> {
    Err("This build cannot put the quarantine on a copy yet.".to_owned())
}
