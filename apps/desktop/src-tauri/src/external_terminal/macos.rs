use super::{ExternalTerminal, Found};
use std::path::Path;
use std::process::Command;

pub(super) struct Launch(String);
impl Launch {
    pub(super) fn command(&self, folder: &Path) -> Command {
        let mut command = vvorkflow_engine::process::visible("/usr/bin/open");
        command.arg("-b").arg(&self.0).arg(folder);
        command
    }
}

/// macOS: the apps that Launch Services names to run a program
/// (`public.unix-executable` in the shell role), and its default one, which
/// the user picks, for example with the default terminal setting of iTerm2.
pub(super) fn found() -> Vec<Found> {
    let (ids, default) = launch_services::shell_handlers();
    ids.into_iter()
        .filter_map(|id| {
            let path = launch_services::application(&id)?;
            let name = path.file_stem()?.to_string_lossy().into_owned();
            Some(Found {
                terminal: ExternalTerminal {
                    default: default.as_deref() == Some(id.as_str()),
                    id: id.clone(),
                    name,
                },
                launch: Launch(id),
            })
        })
        .collect()
}

mod launch_services {
    use std::path::PathBuf;

    use core_foundation::array::{CFArray, CFArrayRef};
    use core_foundation::base::TCFType;
    use core_foundation::error::CFErrorRef;
    use core_foundation::string::{CFString, CFStringRef};
    use core_foundation::url::CFURL;

    /// `kLSRolesShell`: the role of an app that runs a program in a
    /// terminal.
    const ROLE_SHELL: u32 = 0x0000_0008;

    #[link(name = "CoreServices", kind = "framework")]
    unsafe extern "C" {
        fn LSCopyAllRoleHandlersForContentType(content: CFStringRef, role: u32) -> CFArrayRef;
        fn LSCopyDefaultRoleHandlerForContentType(content: CFStringRef, role: u32) -> CFStringRef;
        fn LSCopyApplicationURLsForBundleIdentifier(
            bundle: CFStringRef,
            error: *mut CFErrorRef,
        ) -> CFArrayRef;
    }

    /// The bundle ids of the apps that run a program, and the id of the
    /// default one.
    pub fn shell_handlers() -> (Vec<String>, Option<String>) {
        let content = CFString::new("public.unix-executable");
        // SAFETY: `content` is a live string; each function returns an
        // object that the caller owns, or null.
        let all = unsafe {
            LSCopyAllRoleHandlersForContentType(content.as_concrete_TypeRef(), ROLE_SHELL)
        };
        let ids = if all.is_null() {
            Vec::new()
        } else {
            // SAFETY: `all` is an owned array of strings.
            let all: CFArray<CFString> = unsafe { CFArray::wrap_under_create_rule(all) };
            all.iter().map(|id| id.to_string()).collect()
        };
        // SAFETY: as above.
        let default = unsafe {
            LSCopyDefaultRoleHandlerForContentType(content.as_concrete_TypeRef(), ROLE_SHELL)
        };
        // SAFETY: `default` is an owned string.
        let default = (!default.is_null())
            .then(|| unsafe { CFString::wrap_under_create_rule(default) }.to_string());
        (ids, default)
    }

    /// The path of the app with this bundle id, as Launch Services knows it.
    pub fn application(id: &str) -> Option<PathBuf> {
        let id = CFString::new(id);
        // SAFETY: `id` is a live string, and a null error pointer asks for
        // no error object. The array is owned, or null.
        let urls = unsafe {
            LSCopyApplicationURLsForBundleIdentifier(id.as_concrete_TypeRef(), std::ptr::null_mut())
        };
        if urls.is_null() {
            return None;
        }
        // SAFETY: `urls` is an owned array of URLs.
        let urls: CFArray<CFURL> = unsafe { CFArray::wrap_under_create_rule(urls) };
        urls.iter().next().and_then(|url| url.to_path())
    }
}
