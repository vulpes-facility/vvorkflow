//! The one form of a path of this computer at each boundary
//! (`docs/conventions/engineering.md`, "Normalize paths at each boundary").

use std::io;
use std::path::{Component, Path, PathBuf};

use serde::{Serialize, Serializer};

/// The identity of a path of this computer: the text of
/// `std::fs::canonicalize`, with each link resolved and, on Windows, the
/// verbatim prefix `\\?\`. The text is always UTF-8.
///
/// It is the only form for keys, comparisons and the protocol. Equal values
/// name the same entry, and a value compares only with another value, never
/// with a raw path. [`RealPath::for_external`] gives the form for a shell,
/// another program or a person, which is never compared or stored.
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct RealPath(String);

impl RealPath {
    /// Resolves `path` on the file system, once. Fails when the path does not
    /// exist, and refuses a path that is not UTF-8
    /// (`io::ErrorKind::InvalidData`).
    pub fn resolve(path: impl AsRef<Path>) -> io::Result<RealPath> {
        let real = std::fs::canonicalize(path)?;
        real.into_os_string()
            .into_string()
            .map(RealPath)
            .map_err(|real| {
                io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!(
                        "The path {} is not UTF-8.",
                        external(Path::new(&real)).display()
                    ),
                )
            })
    }

    /// The real path of the deepest part of `path` that exists, `path`
    /// itself included, or none when no part resolves. A check can then tell
    /// that a path is missing only where the part that exists is in reach.
    pub fn resolve_nearest(path: &Path) -> Option<RealPath> {
        path.ancestors()
            .find_map(|part| RealPath::resolve(part).ok())
    }

    /// The value of a text that this code wrote from [`RealPath::as_str`],
    /// such as the base of the linked worktrees or a worktree that the user
    /// approved, with no call to the file system. A link at the path after
    /// it was written is not followed, so it cannot widen any access.
    ///
    /// Refuses a text that is not in that form: a relative path, on Windows
    /// a path without the prefix `\\?\`, a `.` or `..`, a doubled separator,
    /// or a separator at the end of a path other than a root. A text that
    /// someone changed can only match less.
    pub(crate) fn issued(text: &str) -> Option<RealPath> {
        let path = Path::new(text);
        let strict = path.is_absolute()
            && path.components().all(|part| match part {
                Component::Prefix(prefix) => prefix.kind().is_verbatim(),
                Component::RootDir | Component::Normal(_) => true,
                Component::CurDir | Component::ParentDir => false,
            })
            && path.components().collect::<PathBuf>().as_os_str() == path.as_os_str();
        strict.then(|| RealPath(text.to_owned()))
    }

    /// The entry `name` in this folder, with no call to the file system: a
    /// link at that name is not followed. Refuses a name that is not exactly
    /// one plain name, also one with a separator or a `/.` at its end, which
    /// the components of a path leave out.
    pub(crate) fn child(&self, name: &str) -> Option<RealPath> {
        let mut parts = Path::new(name).components();
        let plain = matches!(parts.next(), Some(Component::Normal(part)) if part == name)
            && parts.next().is_none();
        plain.then(|| {
            RealPath(
                self.as_path()
                    .join(name)
                    .into_os_string()
                    .into_string()
                    .expect("a join of UTF-8 texts is UTF-8"),
            )
        })
    }

    /// The text, the form of the keys and of the protocol.
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// The path, for a call to the file system. A comparison uses the value.
    pub fn as_path(&self) -> &Path {
        Path::new(&self.0)
    }

    /// The path for a shell, another program, or a person: on Windows without
    /// `\\?\` where a plain path names the same entry. It is never compared
    /// or stored.
    pub fn for_external(&self) -> &Path {
        external(self.as_path())
    }

    /// Whether this path is `base` or an entry in it.
    pub fn starts_with(&self, base: &RealPath) -> bool {
        self.as_path().starts_with(base.as_path())
    }

    /// The path of this entry in `base`, or none when it is not in it. The
    /// path of `base` itself is empty.
    pub fn relative_to(&self, base: &RealPath) -> Option<&Path> {
        self.as_path().strip_prefix(base.as_path()).ok()
    }

    /// The number of parts of the path, with its root: a deeper folder has
    /// more.
    pub fn depth(&self) -> usize {
        self.as_path().components().count()
    }

    /// The folder of this entry, or none for a root.
    pub fn parent(&self) -> Option<RealPath> {
        self.as_path().parent().map(|parent| {
            RealPath(
                parent
                    .to_str()
                    .expect("a part of a UTF-8 text is UTF-8")
                    .to_owned(),
            )
        })
    }
}

/// The form of any path for a shell, another program, or a person, also of a
/// text that does not resolve, such as the path of a request in a message: on
/// Windows without `\\?\` where a plain path names the same entry. A long
/// path, a name that only the verbatim form allows, and a share in the form
/// `\\?\UNC\` keep their text, which still names the entry. It is never
/// compared or stored.
pub fn external(path: &Path) -> &Path {
    #[cfg(windows)]
    {
        dunce::simplified(path)
    }
    #[cfg(not(windows))]
    {
        path
    }
}

/// The text of [`external`] for a message, from the text of a path.
pub fn shown(path: &str) -> std::path::Display<'_> {
    external(Path::new(path)).display()
}

impl Serialize for RealPath {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.0)
    }
}

#[cfg(test)]
mod tests {
    use super::{RealPath, external};
    use std::path::Path;

    #[test]
    fn two_spellings_of_one_folder_resolve_to_one_value() {
        let base = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(base.path().join("app/src")).unwrap();
        let plain = RealPath::resolve(base.path().join("app/src")).unwrap();
        for other in ["app/./src", "app/src/../src", "app//src"] {
            assert_eq!(RealPath::resolve(base.path().join(other)).unwrap(), plain);
        }
        let app = RealPath::resolve(base.path().join("app")).unwrap();
        assert!(plain.starts_with(&app));
        assert!(!app.starts_with(&plain));
        assert_eq!(plain.relative_to(&app), Some(Path::new("src")));
        assert_eq!(app.relative_to(&app), Some(Path::new("")));
        assert_eq!(plain.parent(), Some(app.clone()));
        assert_eq!(plain.depth(), app.depth() + 1);
        assert!(RealPath::resolve(base.path().join("missing")).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_resolves_to_its_target() {
        let base = tempfile::tempdir().unwrap();
        std::fs::create_dir(base.path().join("target")).unwrap();
        std::os::unix::fs::symlink(base.path().join("target"), base.path().join("link")).unwrap();
        assert_eq!(
            RealPath::resolve(base.path().join("link")).unwrap(),
            RealPath::resolve(base.path().join("target")).unwrap()
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_path_that_is_not_utf8_is_refused() {
        use std::os::unix::ffi::OsStrExt;
        let base = tempfile::tempdir().unwrap();
        let name = std::ffi::OsStr::from_bytes(b"bad\xff");
        std::fs::create_dir(base.path().join(name)).unwrap();
        let error = RealPath::resolve(base.path().join(name)).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::InvalidData);
    }

    /// A case-insensitive file system names one entry in each case. The value
    /// has one case, so it compares, hashes and contains as one entry.
    #[cfg(any(windows, target_os = "macos"))]
    #[test]
    fn each_case_of_a_name_resolves_to_the_name_on_disk() {
        let base = tempfile::tempdir().unwrap();
        std::fs::create_dir(base.path().join("MixedCase")).unwrap();
        std::fs::write(base.path().join("MixedCase/notes.md"), "").unwrap();
        let spellings = ["MixedCase", "mixedcase", "MIXEDCASE"];
        let folders: Vec<RealPath> = spellings
            .iter()
            .map(|name| RealPath::resolve(base.path().join(name)).unwrap())
            .collect();
        assert!(
            folders.iter().all(|folder| folder == &folders[0]),
            "{folders:?}"
        );
        let distinct: std::collections::HashSet<_> = folders.iter().collect();
        assert_eq!(distinct.len(), 1);
        for name in spellings {
            let file = RealPath::resolve(base.path().join(name).join("NOTES.md")).unwrap();
            assert!(file.starts_with(&folders[0]), "{file:?}");
            assert_eq!(file.relative_to(&folders[0]), Some(Path::new("notes.md")));
        }
    }

    #[cfg(windows)]
    #[test]
    fn verbatim_and_plain_text_of_a_folder_resolve_to_one_value() {
        let base = tempfile::tempdir().unwrap();
        let plain = RealPath::resolve(base.path()).unwrap();
        assert!(plain.as_str().starts_with(r"\\?\"), "{plain:?}");
        let verbatim = format!(
            r"\\?\{}",
            std::path::absolute(base.path()).unwrap().display()
        );
        assert_eq!(RealPath::resolve(verbatim).unwrap(), plain);
        let lower = base.path().display().to_string().to_lowercase();
        assert_eq!(RealPath::resolve(lower).unwrap(), plain);
        assert!(!plain.for_external().to_string_lossy().starts_with(r"\\?\"));
    }

    /// A person reads the plain form of a path of a drive of Windows that
    /// names the same entry. A long path, a name that only the verbatim form
    /// allows, and a verbatim share keep their text, which still names the
    /// entry.
    #[cfg(windows)]
    #[test]
    fn a_person_reads_the_plain_form_where_it_names_the_same_entry() {
        for (path, shown) in [
            (r"\\?\C:\work\app", r"C:\work\app"),
            (r"C:\work\app", r"C:\work\app"),
            (r"\\?\UNC\server\share\app", r"\\?\UNC\server\share\app"),
            (r"\\server\share\app", r"\\server\share\app"),
            (r"\\?\C:\work\con", r"\\?\C:\work\con"),
            (r"\\?\C:\work\name.", r"\\?\C:\work\name."),
        ] {
            assert_eq!(external(Path::new(path)), Path::new(shown), "{path}");
        }
        let long = format!(r"\\?\C:\{}", "a".repeat(300));
        assert_eq!(external(Path::new(&long)), Path::new(&long));
        let real = RealPath::issued(r"\\?\UNC\server\share\app").unwrap();
        assert_eq!(real.for_external(), Path::new(r"\\?\UNC\server\share\app"));
        assert_eq!(real.as_str(), r"\\?\UNC\server\share\app");
    }

    #[cfg(unix)]
    #[test]
    fn a_person_reads_a_path_of_unix_as_it_is() {
        assert_eq!(external(Path::new("/work/app")), Path::new("/work/app"));
    }

    #[test]
    fn an_issued_text_is_its_value_and_no_other_text_is() {
        let base = tempfile::tempdir().unwrap();
        let real = RealPath::resolve(base.path()).unwrap();
        assert_eq!(RealPath::issued(real.as_str()), Some(real.clone()));
        let text = real.as_str();
        let separator = std::path::MAIN_SEPARATOR;
        for changed in [
            format!("{text}{separator}"),
            format!("{text}{separator}.{separator}x"),
            format!("{text}{separator}..{separator}x"),
            format!("{text}{separator}{separator}x"),
            "relative".to_owned(),
            String::new(),
        ] {
            assert_eq!(RealPath::issued(&changed), None, "{changed}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_root_and_its_children_keep_one_separator() {
        let root = RealPath::issued("/").unwrap();
        let child = root.child(".worktrees").unwrap();
        assert_eq!(child.as_str(), "/.worktrees");
        assert_eq!(child.parent(), Some(root.clone()));
        assert_eq!(root.parent(), None);
        assert_eq!(root.depth(), 1);
        assert_eq!(RealPath::issued("/a/b").unwrap().depth(), 3);
        for name in ["", ".", "..", "a/b", "/a", "a/", "a/."] {
            assert_eq!(root.child(name), None, "{name}");
        }
        // A backslash is a character of a name on Unix.
        assert_eq!(root.child(r"a\").unwrap().as_str(), r"/a\");
        assert_eq!(root.for_external(), Path::new("/"));
    }

    #[cfg(windows)]
    #[test]
    fn the_root_and_its_children_keep_one_separator() {
        let root = RealPath::issued(r"\\?\C:\").unwrap();
        let folder = root.child("dir").unwrap();
        assert_eq!(folder.as_str(), r"\\?\C:\dir");
        assert_eq!(folder.parent(), Some(root.clone()));
        assert_eq!(root.parent(), None);
        assert_eq!(RealPath::issued(r"\\?\C:\dir").unwrap(), folder);
        assert_eq!(folder.for_external(), Path::new(r"C:\dir"));
        for name in ["", ".", "..", r"a\b", "a/b", r"C:\a", "a/", "a/.", r"a\"] {
            assert_eq!(root.child(name), None, "{name}");
        }
        assert_eq!(RealPath::issued(r"\\?\C:\dir\"), None);
        assert_eq!(RealPath::issued(r"C:/dir"), None);
        // Only `std::fs::canonicalize` writes the text of a value.
        assert_eq!(RealPath::issued(r"C:\dir"), None);
        assert_eq!(RealPath::issued(r"\\server\share\dir"), None);
        assert!(RealPath::issued(r"\\?\UNC\server\share\dir").is_some());
    }

    #[test]
    fn a_value_goes_to_json_as_its_text() {
        let base = tempfile::tempdir().unwrap();
        let real = RealPath::resolve(base.path()).unwrap();
        assert_eq!(
            serde_json::to_string(&real).unwrap(),
            serde_json::to_string(real.as_str()).unwrap()
        );
    }
}
