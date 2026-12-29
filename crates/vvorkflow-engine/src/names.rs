//! The names that no request reaches, by one rule on each system
//! (`docs/conventions/engine.md`, rule 4): `.git`, the data of git, and
//! `.vvorkflow`, the private folder of the projects root. The engine, the
//! engine process and the app core use this rule, and no other copy of it.

use std::ffi::OsStr;

/// The name of the data of git.
pub const GIT: &str = ".git";
/// The name of the private folder of the engine in the projects root.
pub const PRIVATE: &str = ".vvorkflow";

/// Whether two names of the file system name the same entry as Windows reads
/// them: in any letter case of ASCII, and with no dot or space at the end,
/// which Windows drops. Each system takes this rule, as git does for `.git`,
/// so a name that a system can read as another name never passes a check.
pub fn same(name: &OsStr, other: &OsStr) -> bool {
    trimmed(name).eq_ignore_ascii_case(trimmed(other))
}

/// Whether `name` is `.git` by [`same`], such as `.GIT`, `.git.` or `.git `.
pub fn is_git(name: &OsStr) -> bool {
    same(name, OsStr::new(GIT))
}

/// Whether `name` is `.vvorkflow` by [`same`].
pub fn is_private(name: &OsStr) -> bool {
    same(name, OsStr::new(PRIVATE))
}

/// The stage of an entry copy or transfer. Reserve only a complete ID.
/// A user's ".vvorkflow-copy-notes" stays an ordinary name.
const COPY: &str = ".vvorkflow-copy-";

pub(crate) fn copy_name() -> String {
    format!("{COPY}{}", uuid::Uuid::new_v4().simple())
}

pub fn is_copy_stage(name: &OsStr) -> bool {
    let name = trimmed(name);
    name.len() == COPY.len() + 32
        && name[..COPY.len()].eq_ignore_ascii_case(COPY.as_bytes())
        && name[COPY.len()..].iter().all(u8::is_ascii_hexdigit)
}

pub(crate) fn in_stage(path: &std::path::Path) -> bool {
    path.iter().any(is_copy_stage)
}

/// The bytes of `name` without the dots and the spaces at its end.
fn trimmed(name: &OsStr) -> &[u8] {
    let bytes = name.as_encoded_bytes();
    let end = bytes
        .iter()
        .rposition(|byte| !matches!(byte, b'.' | b' '))
        .map_or(0, |last| last + 1);
    &bytes[..end]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_temporary_name_needs_a_whole_id() {
        let name = copy_name();
        assert!(is_copy_stage(name.as_ref()));
        assert!(is_copy_stage(format!("{}. ", name.to_uppercase()).as_ref()));
        assert!(in_stage(
            &std::path::Path::new("a").join(name).join("part-1-2")
        ));
        for name in [
            ".vvorkflow-copy-",
            ".vvorkflow-copy-notes",
            ".vvorkflow-copy-0123456789abcdef0123456789abcdeg",
        ] {
            assert!(!is_copy_stage(name.as_ref()));
        }
    }

    #[test]
    fn a_reserved_name_matches_in_each_letter_case_and_with_a_dot_or_a_space_at_its_end() {
        for name in [
            ".git", ".GIT", ".Git", ".git.", ".git ", ".git. .", ".GIT..",
        ] {
            assert!(is_git(OsStr::new(name)), "{name}");
        }
        for name in [".gitignore", "git", ".git-x", " .git", ".g it", "a.git", ""] {
            assert!(!is_git(OsStr::new(name)), "{name}");
        }
        for name in [".vvorkflow", ".VVorkflow", ".vvorkflow.", ".vvorkflow "] {
            assert!(is_private(OsStr::new(name)), "{name}");
        }
        assert!(!is_private(OsStr::new(".vvorkflow2")));
        assert!(same(OsStr::new("Sub."), OsStr::new("sub")));
        assert!(!same(OsStr::new("sub2"), OsStr::new("sub")));
    }
}
