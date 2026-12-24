//! Where a path that a terminal names is (`docs/architecture/terminals.md`,
//! "Links"): an entry of a worktree that the client knows, a file outside
//! them, or no link. The engine expands `~` by the rules of its own system,
//! so a client never needs the home folder of the engine computer, and the
//! answer never holds the absolute path that the engine found.

use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use vvorkflow_protocol::{EngineError, EntryKind, ErrorCode, FileRange};

use crate::{Engine, RealPath, Root, files, is_private_folder, sharing};

/// Where a located path is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Location {
    /// An entry of a worktree that the client knows, with its path in it.
    Worktree {
        worktree: RealPath,
        path: String,
        entry: EntryKind,
    },
    /// A file outside the worktrees of the client, as it is now.
    Loose(LooseFile),
    /// No link.
    Nothing,
}

/// A file outside the worktrees of the client: its path, and its revision
/// when the engine found it, so that a file that changed is another file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LooseFile {
    pub path: RealPath,
    pub revision: String,
    pub name: String,
}

/// The home folder of the user of the engine, by the rules of its system:
/// the profile folder of the known folders on Windows, and `HOME` on Linux
/// and macOS. A missing, empty or relative `HOME` is no home folder.
fn home() -> Option<PathBuf> {
    #[cfg(windows)]
    let home = dirs::home_dir();
    #[cfg(not(windows))]
    let home = home_of(std::env::var_os("HOME"));
    home.filter(|home| home.is_absolute())
}

/// The home folder that a value of `HOME` gives.
#[cfg(not(windows))]
fn home_of(value: Option<std::ffi::OsString>) -> Option<PathBuf> {
    value
        .filter(|home| !home.is_empty())
        .map(PathBuf::from)
        .filter(|home| home.is_absolute())
}

/// The path that `text` names, with `home` as the home folder: an absolute
/// path, or a path in the home folder after `~/`, or `~\` on Windows. A part
/// after `~/` with a root or a drive, which would leave the home folder, and
/// each other text, such as a relative path or `~user`, name no path.
fn expand_in(text: &str, home: Option<&Path>) -> Option<PathBuf> {
    let separators: &[char] = if cfg!(windows) { &['/', '\\'] } else { &['/'] };
    if let Some(rest) = text.strip_prefix('~') {
        let rest = Path::new(rest.strip_prefix(separators)?);
        let leaves = rest
            .components()
            .any(|part| matches!(part, Component::Prefix(_) | Component::RootDir));
        if leaves {
            return None;
        }
        return Some(home?.join(rest));
    }
    let path = Path::new(text);
    path.is_absolute().then(|| path.to_path_buf())
}

/// The path that `text` names, in the home folder as the engine resolved
/// it: the checks by text then use the real form of a linked home folder.
fn expand(text: &str) -> Option<PathBuf> {
    let home = home().and_then(|home| RealPath::resolve(home).ok());
    expand_in(text, home.as_ref().map(RealPath::as_path))
}

impl Engine {
    /// Finds where `text` is, for a remote request only in its reach. A path
    /// in an open worktree of `worktrees`, the worktrees that the client
    /// knows, is an entry of it when the rules of an entry allow it; a
    /// regular file outside them is a loose file; each other path, a path
    /// with a `.git` name, and a path in the private folder of the projects
    /// root are no link.
    ///
    /// The engine decides from the text before it looks a path up, as the
    /// rules of a remote request say (`sharing.rs`), and then checks the
    /// entry that the path leads to.
    pub fn locate_entry(&self, text: &str, worktrees: &[String]) -> Location {
        let remote = sharing::remote_request();
        let _reads = self.reads();
        let Some(path) = expand(text) else {
            return Location::Nothing;
        };
        if self.lexically_private(&path) || (remote && !self.lexically_reached(&path)) {
            return Location::Nothing;
        }
        let Ok(real) = RealPath::resolve(&path) else {
            return Location::Nothing;
        };
        let private = real
            .relative_to(&self.projects.canonical)
            .is_some_and(is_private_folder);
        if private || files::refuse_git_name(real.as_path(), text).is_err() {
            return Location::Nothing;
        }
        if let Some(root) = self.known_root(&real, worktrees) {
            if remote && self.remote_project(&root.path, text).is_err() {
                return Location::Nothing;
            }
            return worktree_entry(&root, &real, text).unwrap_or(Location::Nothing);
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
    /// reach of the request and outside the worktrees of the client.
    pub fn loose_file_holds(&self, file: &LooseFile, worktrees: &[String]) -> bool {
        matches!(
            self.locate_entry(file.path.as_str(), worktrees),
            Location::Loose(now) if now == *file
        )
    }

    /// Reads a part of the loose file `file`, as [`Engine::read_range`]
    /// reads a file of a worktree, with the name of the file. The file MUST
    /// still have the revision that the engine found, and `revision`, when
    /// the client gives one, MUST be the same: each other file gives
    /// `conflict`. A message names the file only by its name.
    ///
    /// The caller checks first that the token of the file holds
    /// ([`Engine::loose_file_holds`]); the revision then holds the read to
    /// that one file, also when its path leads to another file after the
    /// check.
    pub fn read_loose(
        &self,
        file: &LooseFile,
        offset: u64,
        length: u32,
        revision: Option<&str>,
    ) -> Result<FileRange, EngineError> {
        let _reads = self.reads();
        let shown = &file.name;
        files::check_part(offset, length)?;
        if revision.is_some_and(|revision| revision != file.revision) {
            return Err(EngineError {
                code: ErrorCode::Conflict,
                message: format!("{shown} changed after the app read it."),
            });
        }
        let parent = file.path.parent().ok_or_else(|| EngineError {
            code: ErrorCode::NotFound,
            message: format!("{shown} is no longer there."),
        })?;
        let dir =
            cap_std::fs::Dir::open_ambient_dir(parent.as_path(), cap_std::ambient_authority())
                .map_err(|error| EngineError {
                    code: ErrorCode::NotFound,
                    message: format!("{shown} is no longer there: {error}"),
                })?;
        let mut opened = files::open_file(&dir, Path::new(shown), shown, false)?;
        let range = files::read_range(&mut opened, offset, length, Some(&file.revision), shown)?;
        Ok(range.answer(Some(file.name.clone())))
    }

    /// The deepest open root of `worktrees` that holds `real`.
    fn known_root(&self, real: &RealPath, worktrees: &[String]) -> Option<Arc<Root>> {
        let roots = self.roots.lock().expect("the roots lock is never poisoned");
        worktrees
            .iter()
            .filter_map(|worktree| RealPath::issued(worktree))
            .filter_map(|worktree| roots.get(&worktree).cloned())
            .filter(|root| real.starts_with(&root.path))
            .max_by_key(|root| root.path.depth())
    }
}

/// The entry of `root` at `real`, when the rules of an entry allow it: a
/// file or a folder, also the root itself.
fn worktree_entry(root: &Root, real: &RealPath, text: &str) -> Option<Location> {
    let relative = real.relative_to(&root.path)?;
    let data = if relative.as_os_str().is_empty() {
        root.dir.dir_metadata().ok()?
    } else {
        root.check_entry(relative, text).ok()?;
        root.dir.metadata(relative).ok()?
    };
    let entry = if data.is_file() {
        EntryKind::File
    } else if data.is_dir() {
        EntryKind::Folder
    } else {
        return None;
    };
    let names: Vec<&str> = relative
        .components()
        .map(|part| part.as_os_str().to_str())
        .collect::<Option<_>>()?;
    Some(Location::Worktree {
        worktree: root.path.clone(),
        path: names.join("/"),
        entry,
    })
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
    fn only_an_absolute_path_or_a_plain_path_in_the_home_folder_is_a_path() {
        let home = std::env::temp_dir();
        let expand = |text: &str| expand_in(text, Some(&home));
        assert_eq!(expand("~/notes.md"), Some(home.join("notes.md")));
        assert_eq!(expand("~/"), Some(home.join("")));
        for text in [
            "~",
            "~user/notes.md",
            "src/main.rs",
            "./main.rs",
            "~//etc/hosts",
        ] {
            assert_eq!(expand(text), None, "{text}");
        }
        // With no home folder, a path in it is no path.
        assert_eq!(expand_in("~/notes.md", None), None);
        #[cfg(windows)]
        {
            assert_eq!(expand(r"~\notes.md"), Some(home.join("notes.md")));
            for text in [
                r"~\C:\Windows\win.ini",
                r"~/C:x",
                r"~\\server\share\a",
                r"~/\a",
            ] {
                assert_eq!(expand(text), None, "{text}");
            }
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

    /// A missing, empty or relative `HOME` is no home folder.
    #[cfg(not(windows))]
    #[test]
    fn only_an_absolute_home_is_a_home_folder() {
        assert_eq!(home_of(None), None);
        assert_eq!(home_of(Some("".into())), None);
        assert_eq!(home_of(Some("me".into())), None);
        assert_eq!(
            home_of(Some("/home/me".into())),
            Some(PathBuf::from("/home/me"))
        );
    }
}
