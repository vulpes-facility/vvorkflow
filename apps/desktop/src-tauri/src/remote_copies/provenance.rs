//! The mark of origin on each copy of a remote file, which the system keeps
//! with the file and which apps check before they run its content: the
//! Internet zone on Windows, and the quarantine on macOS. Linux and Android
//! have no such mark. A copy that does not get its mark does not open.

use std::path::Path;
use std::sync::Arc;

#[cfg(target_os = "macos")]
pub(crate) mod macos;

/// Marks a copy of a remote file as a file from another computer.
pub(crate) trait Provenance: Send + Sync {
    /// Marks `file`, a copy of a remote file. An error blocks the launch.
    fn mark(&self, file: &Path) -> Result<(), String>;
}

/// The mark of this system.
pub(crate) fn system() -> Arc<dyn Provenance> {
    #[cfg(windows)]
    return Arc::new(AttachmentServices);
    #[cfg(target_os = "macos")]
    return Arc::new(Quarantine);
    #[cfg(not(any(windows, target_os = "macos")))]
    return Arc::new(NoMark);
}

/// The attachment services of Windows (`IAttachmentExecute::Save`), which
/// write the zone of the copy (`Zone.Identifier`) and can run the virus
/// scanner. The source is `about:internet`, which maps to the Internet zone
/// in every configuration: an engine has no HTTP or HTTPS URL, and a name
/// with no dot, as the name of an engine often is, maps to the Local
/// intranet zone.
#[cfg(windows)]
struct AttachmentServices;

#[cfg(windows)]
impl Provenance for AttachmentServices {
    fn mark(&self, file: &Path) -> Result<(), String> {
        use windows::Win32::System::Com::{
            CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
            CoCreateInstance, CoInitializeEx, CoUninitialize,
        };
        use windows::Win32::UI::Shell::{AttachmentServices, IAttachmentExecute};
        use windows::core::{GUID, HSTRING, w};
        /// The client of the attachment services, which keeps the choices of
        /// the user for vvorkflow apart from those of other apps.
        const CLIENT: GUID = GUID::from_u128(0xd693e6bf_de51_4c66_b354_c3749b369519);
        let mut zone = file.as_os_str().to_os_string();
        zone.push(":Zone.Identifier");
        let file = HSTRING::from(file.as_os_str());
        // The attachment services run on a thread of their own with COM in a
        // single thread apartment, as the chooser of an app does.
        std::thread::spawn(move || {
            // SAFETY: the thread starts COM once and ends it after the last
            // call, and the strings live until each call returns.
            unsafe {
                let started =
                    CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
                let saved = (|| {
                    let services: IAttachmentExecute =
                        CoCreateInstance(&AttachmentServices, None, CLSCTX_INPROC_SERVER)?;
                    services.SetClientGuid(&CLIENT)?;
                    services.SetLocalPath(&file)?;
                    services.SetSource(w!("about:internet"))?;
                    services.Save()
                })();
                if started.is_ok() {
                    CoUninitialize();
                }
                saved.map_err(|error| format!("Windows did not mark the copy: {error}"))
            }
        })
        .join()
        .map_err(|_| "The mark of the copy stopped.".to_owned())??;
        // Attachment Services can return success on a system that does
        // not save zone information. Check the actual file before use.
        use std::io::Read;
        let mut data = Vec::new();
        std::fs::File::open(zone)
            .and_then(|stream| stream.take(4096).read_to_end(&mut data))
            .map_err(|_| "Cannot verify the Windows Internet zone.".to_owned())?;
        if !String::from_utf8_lossy(&data)
            .lines()
            .any(|line| line.trim() == "ZoneId=3")
        {
            return Err("Windows did not store the Internet zone.".into());
        }
        Ok(())
    }
}

/// The quarantine of macOS (`NSURLQuarantinePropertiesKey`), in
/// [`macos::mark`].
#[cfg(target_os = "macos")]
struct Quarantine;

#[cfg(target_os = "macos")]
impl Provenance for Quarantine {
    fn mark(&self, file: &Path) -> Result<(), String> {
        macos::mark(file)
    }
}

/// No mark: the system has none.
#[cfg(not(any(windows, target_os = "macos")))]
struct NoMark;

#[cfg(not(any(windows, target_os = "macos")))]
impl Provenance for NoMark {
    fn mark(&self, _file: &Path) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn a_copy_on_windows_gets_the_internet_zone() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("notes.txt");
        std::fs::write(&file, b"notes").unwrap();
        system().mark(&file).unwrap();
        let zone = std::fs::read_to_string(temp.path().join("notes.txt:Zone.Identifier")).unwrap();
        assert!(zone.contains("ZoneId=3"), "{zone}");
    }
}
