//! The kind of a file of an engine on another computer, by its original name
//! and its first bytes (`docs/architecture/files.md`, "Copies of remote
//! files"). A program never opens from another computer, and a document with
//! macros opens only with the mark of its origin where the system has one.

/// What a remote file is for an open on this computer.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Class {
    /// A program, a script, a shortcut, an installer, a package or a folder:
    /// it never opens from another computer.
    Executable,
    /// An office document that can hold macros. It opens as [`Class::Other`]
    /// does, with the mark of its origin.
    MacroOffice,
    /// Each other file: a copy of it opens.
    Other,
}

/// The reason that the menus give for a program of another computer.
pub(crate) const PROGRAMS: &str = "Programs from another computer do not open here";

/// The last extensions of programs, scripts, shortcuts, installers and
/// packages of Windows, macOS and Linux, in lower case.
const EXECUTABLE: &[&str] = &[
    "exe",
    "com",
    "scr",
    "pif",
    "cpl",
    "msi",
    "msp",
    "msix",
    "msixbundle",
    "appx",
    "appxbundle",
    "appinstaller",
    "application",
    "bat",
    "cmd",
    "ps1",
    "psm1",
    "psd1",
    "ps1xml",
    "vbs",
    "vbe",
    "js",
    "jse",
    "wsf",
    "wsh",
    "wsc",
    "hta",
    "sct",
    "lnk",
    "url",
    "scf",
    "reg",
    "inf",
    "gadget",
    "xbap",
    "jar",
    "app",
    "command",
    "tool",
    "pkg",
    "mpkg",
    "workflow",
    "action",
    "terminal",
    "scpt",
    "applescript",
    "prefpane",
    "kext",
    "sh",
    "bash",
    "zsh",
    "fish",
    "csh",
    "ksh",
    "run",
    "bin",
    "appimage",
    "desktop",
    "deb",
    "rpm",
    "snap",
    "flatpak",
    "flatpakref",
    "apk",
    "apks",
    "aab",
    "xapk",
    "py",
    "pyw",
    "pl",
    "rb",
    "lua",
    "php",
];

/// The last extensions of office documents that can hold macros.
const MACRO_OFFICE: &[&str] = &[
    "doc", "dot", "docm", "dotm", "xls", "xlt", "xlm", "xlsm", "xltm", "xlsb", "xla", "xlam",
    "ppt", "pot", "pps", "pptm", "potm", "ppsm", "ppam", "sldm", "odt", "ods", "odp", "odg",
];

/// The last extension of a name, after its last dot, also for a name that
/// starts with its only dot, such as `.bashrc` or `.exe`: Windows reads the
/// extension so, and a copy keeps it with a stem in front of it. A name with
/// no dot has none.
pub(crate) fn extension(name: &str) -> Option<&str> {
    name.rsplit_once('.').map(|(_, extension)| extension)
}

/// The class of a name alone, as Windows reads it, with no trailing dots and
/// spaces: `evil.exe.` runs as `evil.exe`.
fn classify_name(name: &str) -> Class {
    match extension(name.trim_end_matches(['.', ' '])).map(str::to_ascii_lowercase) {
        Some(extension) if EXECUTABLE.contains(&extension.as_str()) => Class::Executable,
        Some(extension) if MACRO_OFFICE.contains(&extension.as_str()) => Class::MacroOffice,
        _ => Class::Other,
    }
}

/// Whether the first bytes of a file start a program: a Windows program
/// (`MZ`), an ELF file, a Mach-O file, a universal Mach-O file with a
/// plausible count of architectures, or a script (`#!`).
fn program_bytes(head: &[u8]) -> bool {
    const MACH_O: [[u8; 4]; 4] = [
        [0xFE, 0xED, 0xFA, 0xCE],
        [0xFE, 0xED, 0xFA, 0xCF],
        [0xCE, 0xFA, 0xED, 0xFE],
        [0xCF, 0xFA, 0xED, 0xFE],
    ];
    if head.starts_with(b"MZ") || head.starts_with(b"\x7FELF") || head.starts_with(b"#!") {
        return true;
    }
    if head.len() >= 4 && MACH_O.contains(&[head[0], head[1], head[2], head[3]]) {
        return true;
    }
    // A Java class file starts with the same bytes, with its version where a
    // universal file has its count of architectures, which is small.
    if head.len() >= 8
        && (head.starts_with(&[0xCA, 0xFE, 0xBA, 0xBE])
            || head.starts_with(&[0xCA, 0xFE, 0xBA, 0xBF]))
    {
        let count = u32::from_be_bytes([head[4], head[5], head[6], head[7]]);
        return (1..=20).contains(&count);
    }
    false
}

/// The class of a remote file by its original name, before any change of
/// it, its first bytes, the execute bit of Unix that its engine reports, and
/// whether it is a folder. The desktop menu and the Android sheet call it
/// before a download, also with the name alone; the copy calls it again with
/// what it read. No bit, as on Windows, or no known bit sets nothing.
pub(crate) fn classify(name: &str, head: &[u8], executable: Option<bool>, folder: bool) -> Class {
    let by_name = classify_name(name);
    if folder || executable == Some(true) || by_name == Class::Executable || program_bytes(head) {
        return Class::Executable;
    }
    by_name
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_last_extension_decides_in_any_case() {
        for (name, class) in [
            ("report.pdf", Class::Other),
            ("report.pdf.exe", Class::Executable),
            ("REPORT.PDF.EXE", Class::Executable),
            ("setup.MsI", Class::Executable),
            ("run.sh", Class::Executable),
            ("tool.AppImage", Class::Executable),
            ("notes.exe.txt", Class::Other),
            (".exe", Class::Executable),
            ("..exe", Class::Executable),
            ("evil.exe.", Class::Executable),
            ("evil.exe . ", Class::Executable),
            (".docm", Class::MacroOffice),
            ("budget.xlsm", Class::MacroOffice),
            ("Budget.XLS", Class::MacroOffice),
            ("slides.odp", Class::MacroOffice),
            ("letter.docx", Class::Other),
            ("README", Class::Other),
            (".bashrc", Class::Other),
            ("archive.tar.gz", Class::Other),
            ("trailing.", Class::Other),
        ] {
            assert_eq!(classify(name, b"", Some(false), false), class, "{name}");
        }
    }

    #[test]
    fn the_first_bytes_reveal_a_program_with_any_name() {
        for head in [
            &b"MZ\x90\x00"[..],
            b"\x7FELF\x02\x01",
            b"\xFE\xED\xFA\xCE\x00",
            b"\xFE\xED\xFA\xCF\x00",
            b"\xCE\xFA\xED\xFE\x00",
            b"\xCF\xFA\xED\xFE\x00",
            b"\xCA\xFE\xBA\xBE\x00\x00\x00\x02",
            b"#!/bin/sh\n",
        ] {
            assert_eq!(
                classify("photo.jpg", head, Some(false), false),
                Class::Executable,
                "{head:?}"
            );
        }
        // A Java class file has its version where a universal file has its
        // count of architectures.
        assert_eq!(
            classify(
                "data.bin.txt",
                b"\xCA\xFE\xBA\xBE\x00\x00\x00\x34",
                Some(false),
                false
            ),
            Class::Other
        );
        assert_eq!(
            classify("photo.jpg", b"\xFF\xD8\xFF", Some(false), false),
            Class::Other
        );
    }

    #[test]
    fn an_execute_bit_or_a_folder_is_a_program() {
        assert_eq!(
            classify("notes.md", b"# Notes", Some(true), false),
            Class::Executable
        );
        // Windows has no execute bit.
        assert_eq!(classify("notes.md", b"# Notes", None, false), Class::Other);
        assert_eq!(classify("notes", b"", Some(false), true), Class::Executable);
        assert_eq!(
            classify("notes.md", b"# Notes", Some(false), false),
            Class::Other
        );
    }

    #[test]
    fn a_name_alone_gives_the_class_of_the_menus() {
        assert_eq!(classify_name("Setup.EXE"), Class::Executable);
        assert_eq!(classify_name("budget.xlsm"), Class::MacroOffice);
        assert_eq!(classify_name("photo.png"), Class::Other);
        assert_eq!(extension(".bashrc"), Some("bashrc"));
        assert_eq!(extension("a.tar.gz"), Some("gz"));
        assert_eq!(extension("noext"), None);
    }
}
