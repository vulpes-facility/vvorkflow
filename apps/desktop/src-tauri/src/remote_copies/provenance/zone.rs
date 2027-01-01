//! Windows Attachment Manager can be configured to omit the zone. Only
//! accept that omission after a successful Save and an explicit policy.

type Setting = Result<Option<u32>, ()>;

fn omission_allowed(machine: Setting, user: Setting) -> bool {
    // An unreadable or conflicting setting is never permission to proceed.
    matches!(
        (machine, user),
        (Ok(Some(1)), Ok(None | Some(1))) | (Ok(None), Ok(Some(1)))
    )
}

#[cfg(windows)]
fn setting(root: windows_sys::Win32::System::Registry::HKEY) -> Setting {
    use windows_sys::Win32::Foundation::{
        ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND, ERROR_SUCCESS,
    };
    use windows_sys::Win32::System::Registry::{RRF_RT_REG_DWORD, RegGetValueW};
    use windows_sys::core::w;

    let mut value = 0_u32;
    let mut size = size_of::<u32>() as u32;
    // SAFETY: root is a predefined key. The names are terminated. The
    // output is exactly one DWORD and is read only on a matching success.
    let status = unsafe {
        RegGetValueW(
            root,
            w!(r"Software\Microsoft\Windows\CurrentVersion\Policies\Attachments"),
            w!("SaveZoneInformation"),
            RRF_RT_REG_DWORD,
            std::ptr::null_mut(),
            (&raw mut value).cast(),
            &mut size,
        )
    };
    match status {
        ERROR_SUCCESS if size as usize == size_of::<u32>() => Ok(Some(value)),
        ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => Ok(None),
        _ => Err(()),
    }
}

#[cfg(windows)]
pub(crate) fn verify(file: &std::path::Path) -> Result<(), String> {
    use std::io::{ErrorKind, Read};
    use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

    let mut zone = file.as_os_str().to_owned();
    zone.push(":Zone.Identifier");
    let stream = match std::fs::File::open(zone) {
        Ok(stream) => stream,
        Err(error)
            if error.kind() == ErrorKind::NotFound
                && file.is_file()
                && omission_allowed(setting(HKEY_LOCAL_MACHINE), setting(HKEY_CURRENT_USER)) =>
        {
            return Ok(());
        }
        Err(_) => return Err("Cannot verify the Windows Internet zone.".into()),
    };
    let mut data = Vec::new();
    stream
        .take(4096)
        .read_to_end(&mut data)
        .map_err(|_| "Cannot verify the Windows Internet zone.".to_owned())?;
    if !String::from_utf8_lossy(&data)
        .lines()
        .any(|line| line.trim() == "ZoneId=3")
    {
        return Err("Windows did not store the Internet zone.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_explicit_and_uncontested_policy_allows_a_missing_zone() {
        let unset = Ok(None);
        let omit = Ok(Some(1));
        assert!(omission_allowed(omit, unset));
        assert!(omission_allowed(unset, omit));
        assert!(omission_allowed(omit, omit));
        assert!(!omission_allowed(unset, unset));
        for other in [Ok(Some(0)), Ok(Some(2)), Ok(Some(99)), Err(())] {
            for value in [unset, omit, other] {
                assert!(!omission_allowed(value, other));
                assert!(!omission_allowed(other, value));
            }
        }
    }
}
