//! Where a path that a terminal names is (`docs/architecture/terminals.md`,
//! "Links"): an entry of an open worktree, a file outside them, or no link.
//! The engine expands `~` by the rules of its own system, so a client never
//! needs the home folder of the engine computer, and the answer never holds
//! the absolute path that the engine found.

use std::path::{Path, PathBuf};

use vvorkflow_protocol::EntryKind;

use crate::{Engine, RealPath, files};

/// Where a located path is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Location {
    /// An entry of an open worktree, with its path in the worktree.
    Worktree {
        worktree: RealPath,
        path: String,
        entry: EntryKind,
    },
    /// A file outside the open worktrees, as it is now.
    Loose(LooseFile),
    /// No link.
    Nothing,
}

/// A file outside the open worktrees: its path, and its revision when the
/// engine found it, so that a file that changed is another file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LooseFile {
    pub path: RealPath,
    pub revision: String,
    pub name: String,
}

/// The home folder of the user of the engine, by the rules of its system.
fn home() -> Option<PathBuf> {
    #[cfg(windows)]
    let home = dirs::home_dir();
    #[cfg(not(windows))]
    let home = std::env::var_os("HOME")
        .filter(|home| !home.is_empty())
        .map(PathBuf::from);
    home.filter(|home| home.is_absolute())
}

/// The path that `text` names: an absolute path, or a path in the home
/// folder after `~/`, or `~\` on Windows. Each other text, such as a
/// relative path or `~user`, names no path.
fn expand(text: &str) -> Option<PathBuf> {
    let separators: &[char] = if cfg!(windows) { &['/', '\\'] } else { &['/'] };
    if let Some(rest) = text.strip_prefix('~') {
        let rest = rest.strip_prefix(separators)?;
        return Some(home()?.join(rest));
    }
    let path = Path::new(text);
    path.is_absolute().then(|| path.to_path_buf())
}

impl Engine {
    /// Finds where `text` is, for a remote client only in its reach. A path
    /// in an open worktree is an entry of it when the rules of an entry
    /// allow it; a regular file outside them is a loose file; each other
    /// path, and a path with a `.git` name, is no link.
    pub fn locate_entry(&self, text: &str, remote: bool) -> Location {
        let Some(path) = expand(text) else {
            return Location::Nothing;
        };
        let Ok(real) = RealPath::resolve(&path) else {
            return Location::Nothing;
        };
        if files::refuse_git_name(real.as_path(), text).is_err() {
            return Location::Nothing;
        }
        let _reads = self.reads();
        let root = {
            let roots = self.roots.lock().expect("the roots lock is never poisoned");
            roots
                .values()
                .filter(|root| real.starts_with(&root.path))
                .max_by_key(|root| root.path.depth())
                .cloned()
        };
        if let Some(root) = root {
            if remote && self.remote_project(&root.path, text).is_err() {
                return Location::Nothing;
            }
            let Some(relative) = real.relative_to(&root.path) else {
                return Location::Nothing;
            };
            if !relative.as_os_str().is_empty() && root.check_entry(relative, text).is_err() {
                return Location::Nothing;
            }
            let Ok(data) = root.dir.metadata(relative) else {
                return Location::Nothing;
            };
            let entry = if data.is_file() {
                EntryKind::File
            } else if data.is_dir() {
                EntryKind::Folder
            } else {
                return Location::Nothing;
            };
            let names: Option<Vec<&str>> = relative
                .components()
                .map(|part| part.as_os_str().to_str())
                .collect();
            return match names {
                Some(names) => Location::Worktree {
                    worktree: root.path.clone(),
                    path: names.join("/"),
                    entry,
                },
                None => Location::Nothing,
            };
        }
        if remote && self.remote_project(&real, text).is_err() {
            return Location::Nothing;
        }
        match loose_file(&real) {
            Some(file) => Location::Loose(file),
            None => Location::Nothing,
        }
    }

    /// Whether `file` is still the loose file that the engine found, in the
    /// reach of the client and outside the open worktrees.
    pub fn loose_file_holds(&self, file: &LooseFile, remote: bool) -> bool {
        matches!(
            self.locate_entry(file.path.as_str(), remote),
            Location::Loose(now) if now == *file
        )
    }
}

/// The loose file at `path` as it is now: a regular file, which the engine
/// opens with no wait for a pipe, and its revision.
fn loose_file(path: &RealPath) -> Option<LooseFile> {
    let parent = path.parent()?;
    let name = path.as_path().file_name()?.to_str()?.to_owned();
    let dir =
        cap_std::fs::Dir::open_ambient_dir(parent.as_path(), cap_std::ambient_authority()).ok()?;
    let file = files::open_file(&dir, Path::new(&name), &name, false).ok()?;
    let (revision, _) = files::revision(&file).ok()?;
    Some(LooseFile {
        path: path.clone(),
        revision,
        name,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_absolute_path_or_a_path_in_the_home_folder_is_a_path() {
        let home = home().unwrap();
        assert_eq!(expand("~/notes.md"), Some(home.join("notes.md")));
        assert_eq!(expand("~"), None);
        assert_eq!(expand("~user/notes.md"), None);
        assert_eq!(expand("src/main.rs"), None);
        assert_eq!(expand("./main.rs"), None);
        #[cfg(windows)]
        {
            assert_eq!(expand(r"~\notes.md"), Some(home.join("notes.md")));
            assert_eq!(
                expand(r"C:\work\a.rs"),
                Some(PathBuf::from(r"C:\work\a.rs"))
            );
        }
        #[cfg(not(windows))]
        {
            assert_eq!(expand(r"~\notes.md"), None);
            assert_eq!(expand("/work/a.rs"), Some(PathBuf::from("/work/a.rs")));
        }
    }
}
