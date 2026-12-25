//! The device names of Windows, shared by the engine and the clients that
//! name a project or a local copy of a file. The check uses only the text
//! of a name, so it is the same on each system.

/// Whether a file, project or copy has the name of a Windows device.
/// This check ignores all whitespace at the end of the stem.
pub fn is_device_name(name: &str) -> bool {
    device_stem(stem(name).trim_end())
}

/// Whether a name in a verbatim path would name a device in a plain
/// Windows path. This check ignores only ASCII spaces at the end of the stem.
pub fn is_device_in_plain_path(name: &str) -> bool {
    device_stem(stem(name).trim_end_matches(' '))
}

/// A device keeps its meaning with one or more extensions: `NUL.tar.gz`
/// is `NUL`.
fn stem(name: &str) -> &str {
    name.split('.').next().unwrap_or(name)
}

fn device_stem(stem: &str) -> bool {
    let upper = stem.to_uppercase();
    let mut chars = upper.chars();
    let head: String = chars.by_ref().take(3).collect();
    let numbered = matches!(head.as_str(), "COM" | "LPT")
        && matches!(
            (chars.next(), chars.next()),
            (Some('0'..='9' | '¹' | '²' | '³'), None)
        );
    numbered
        || matches!(
            upper.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_checks_use_the_same_devices_with_each_extension() {
        for name in ["COM0", "Lpt0", "CONIN$", "conout$", "PRN", "com¹", "lpt³"] {
            for suffix in ["", ".txt", " .tar.gz"] {
                let file = format!("{name}{suffix}");
                assert!(is_device_name(&file), "{file}");
                assert!(is_device_in_plain_path(&file), "{file}");
            }
        }
        for name in ["CONIN", "console", "COM10.txt", "LPT00", "COM⁴"] {
            assert!(!is_device_name(name), "{name}");
            assert!(!is_device_in_plain_path(name), "{name}");
        }
        assert!(is_device_name("nul\u{a0}.txt"));
        assert!(!is_device_in_plain_path("nul\u{a0}.txt"));
    }
}
