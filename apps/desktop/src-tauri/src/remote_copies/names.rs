//! The name of a copy of a remote file on this computer. The remote name is
//! never joined to a path: the copy gets a name of its own that keeps the
//! extension exactly, or no copy at all, so that a copy never opens as
//! another type than the one that the classifier saw.

use super::classify::extension;

/// The longest part of the name before its extension, in characters.
const MAX_STEM: usize = 120;

/// The names that Windows keeps for devices, also with an extension.
const RESERVED: &[&str] = &[
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "com¹", "com²", "com³", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8",
    "lpt9", "lpt¹", "lpt²", "lpt³",
];

/// The reason for a name whose extension would change.
pub(crate) const CHANGED_EXTENSION: &str =
    "The name of this file has an extension that a copy cannot keep, so it does not open here.";

/// Whether a character can stay in the name of a copy on each system.
fn kept(character: char) -> bool {
    !character.is_control()
        && !matches!(
            character,
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'
        )
}

/// The name of the copy of a remote file named `name`: the extension stays
/// as it is, after the last dot of the name, also the only dot at its start.
/// In the part before it, the characters that no system allows become `_`, a
/// name of a device and a leading dot get a `_` before them, trailing dots
/// and spaces go, and an empty part becomes `file`. Refuses a name whose
/// extension would change: one with a character out of `[A-Za-z0-9]`, or
/// longer than 16 characters, or empty. So the copy has the extension and
/// the class of the name.
pub(crate) fn copy_name(name: &str) -> Result<String, &'static str> {
    let extension = extension(name);
    if let Some(extension) = extension
        && (extension.is_empty()
            || extension.len() > 16
            || !extension.bytes().all(|byte| byte.is_ascii_alphanumeric()))
    {
        return Err(CHANGED_EXTENSION);
    }
    let stem = match extension {
        Some(extension) => &name[..name.len() - extension.len() - 1],
        None => name,
    };
    let mut clean: String = stem
        .chars()
        .map(|character| if kept(character) { character } else { '_' })
        .take(MAX_STEM)
        .collect();
    let trimmed = clean.trim_end_matches(['.', ' ']).len();
    clean.truncate(trimmed);
    if clean.is_empty() {
        clean.push_str("file");
    }
    let device = clean
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_lowercase();
    if clean.starts_with('.') || RESERVED.contains(&device.as_str()) {
        clean.insert(0, '_');
    }
    Ok(match extension {
        Some(extension) => format!("{clean}.{extension}"),
        None => clean,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_copy_keeps_the_extension_and_drops_what_no_system_allows() {
        for (name, copy) in [
            ("report.pdf", "report.pdf"),
            ("Q1: plan?.PDF", "Q1_ plan_.PDF"),
            ("..\\..\\evil.png", "_.._.._evil.png"),
            ("con.txt", "_con.txt"),
            ("LPT1", "_LPT1"),
            ("nul .tar.gz", "_nul .tar.gz"),
            (".bashrc", "file.bashrc"),
            (".hidden.txt", "_.hidden.txt"),
            ("..exe.txt", "_..exe.txt"),
            ("a..b", "a.b"),
            ("notes. .md", "notes.md"),
            ("tab\there.txt", "tab_here.txt"),
            ("archive.tar.gz", "archive.tar.gz"),
            ("README", "README"),
            ("file:stream.txt", "file_stream.txt"),
        ] {
            assert_eq!(copy_name(name).unwrap(), copy, "{name}");
        }
        let long = format!("{}.txt", "a".repeat(300));
        assert_eq!(
            copy_name(&long).unwrap(),
            format!("{}.txt", "a".repeat(120))
        );
    }

    #[test]
    fn a_name_whose_extension_would_change_has_no_copy() {
        for name in [
            "report.pdf ",
            "report.",
            "report.p df",
            "photo.jpg:stream",
            "notes.verylongextension17",
            "image.pñg",
            ".",
            "...",
            "evil.exe.",
        ] {
            assert_eq!(copy_name(name), Err(CHANGED_EXTENSION), "{name}");
        }
    }
    #[test]
    fn a_copy_has_the_extension_and_the_class_of_its_name() {
        use crate::remote_copies::classify::{classify, extension};
        for name in [
            ".bashrc",
            ".exe",
            "..exe",
            ".docm",
            ".hidden.txt",
            "con.exe",
            "CON",
            "nul.txt",
            "a..b",
            "..\\evil.png",
            "report.pdf",
            "README",
            "Q1: plan?.PDF",
            "x. .md",
            "...txt",
            ".. .bat",
            "tab\there.sh",
            "lpt1.docm",
            "archive.tar.gz",
        ] {
            let Ok(copy) = copy_name(name) else {
                continue;
            };
            assert_eq!(extension(&copy), extension(name), "{name} -> {copy}");
            assert_eq!(
                classify(&copy, b"", None, false),
                classify(name, b"", None, false),
                "{name} -> {copy}"
            );
        }
    }
}
