//! Where a path that a terminal names is (`docs/architecture/terminals.md`,
//! "Links"): an entry of a worktree that the client knows, a file outside
//! them, or no link. The engine expands `~` by the rules of its own system,
//! so a client never needs the home folder of the engine computer, and the
//! answer never holds the absolute path that the engine found.

use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use vvorkflow_protocol::locks;

use vvorkflow_protocol::{EngineError, EntryKind, FileText, FileVersion};

use crate::browse::{Reader, names_a_drive};
use crate::{Engine, Grant, RealPath, Root, files, is_private_folder, lookup, sharing};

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

/// A file outside the worktrees of the client: its path, its entry of the
/// file system, and its revision when the engine found it, so that a file
/// that changed is another file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LooseFile {
    pub path: RealPath,
    pub revision: String,
    pub name: String,
    /// The entry of the file system, which a change of the bytes keeps and a
    /// new file at the path does not.
    pub(crate) entry: files::Entry,
}

impl LooseFile {
    /// Opens the file through its folder, as the engine found it: another
    /// file at its path, or a change since, gives `conflict`, so a read or a
    /// write never reaches another file than the one of its check. A message
    /// names the file only by its name.
    pub(crate) fn open(&self, write: bool) -> Result<cap_std::fs::File, EngineError> {
        let shown = self.name.as_str();
        let gone =
            |detail: String| EngineError::not_found(format!("{shown} is no longer there.{detail}"));
        let parent = self.path.parent().ok_or_else(|| gone(String::new()))?;
        let dir =
            cap_std::fs::Dir::open_ambient_dir(parent.as_path(), cap_std::ambient_authority())
                .map_err(|error| gone(format!(" {error}")))?;
        let file = files::open_file(&dir, Path::new(shown), shown, write)?;
        let (revision, _) = files::revision(&file).map_err(|error| gone(format!(" {error}")))?;
        if revision != self.revision {
            return Err(EngineError::conflict(format!(
                "{shown} changed after the app read it."
            )));
        }
        Ok(file)
    }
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
/// The home folder can be on another computer, so its lookup has the rule of
/// each other one, with the open worktrees `open`.
fn expand(text: &str, open: &[&RealPath]) -> Option<PathBuf> {
    let home = text
        .starts_with('~')
        .then(home)
        .flatten()
        .and_then(|home| lookup::resolve(&home, open));
    expand_in(text, home.as_ref().map(RealPath::as_path))
}

impl Engine {
    /// Finds where `text` is, for a remote request only in the reach that
    /// `grant`, the grant of its device, gives: each file of a volume of this
    /// computer for a device that may run terminals, and else the reach of
    /// each remote request. A path in an open worktree of `worktrees`, the
    /// worktrees that the client knows, is an entry of it when the rules of
    /// an entry allow it; a regular file outside them is a loose file; each
    /// other path, a path with a `.git` name, and a path in the private
    /// folder of the projects root are no link.
    ///
    /// The engine decides from the text before it looks a path up, as the
    /// rules of a remote request say (`sharing.rs`), looks it up with no
    /// access to another computer (`lookup.rs`), and then checks the entry
    /// that the path leads to. It holds no lock of the changes for a lookup,
    /// which can take long.
    pub fn locate_entry(
        &self,
        text: &str,
        worktrees: &[String],
        grant: Option<&dyn Grant>,
    ) -> Location {
        self.located(text, worktrees, grant)
            .unwrap_or(Location::Nothing)
    }

    fn located(
        &self,
        text: &str,
        worktrees: &[String],
        grant: Option<&dyn Grant>,
    ) -> Option<Location> {
        let _reach = crate::sharing::local();
        let reader = Reader::of_thread(grant, text).ok()?;
        let mut open = self.known_roots(worktrees);
        // A remote client uses only the worktrees in the reach of each of
        // its requests, also when it may run terminals.
        open.retain(|root| reader == Reader::Owner || self.reaches(&root.path));
        let known: Vec<&RealPath> = open.iter().map(|root| &root.path).collect();
        let path = expand(text, &known)?;
        let reached = match reader {
            Reader::Owner => true,
            Reader::Terminal => names_a_drive(&path),
            Reader::Files => self.lexically_reached(&path),
        };
        if !reached || self.lexically_private(&path) {
            return None;
        }
        let real = lookup::resolve(&path, &known)?;
        let private = real
            .relative_to(&self.projects.canonical)
            .is_some_and(is_private_folder);
        if private || files::refuse_reserved_name(real.as_path(), text).is_err() {
            return None;
        }
        if let Some(root) = deepest_root(&open, &real) {
            return worktree_entry(root, &real, text);
        }
        if reader == Reader::Files && !self.reaches(&real) {
            return None;
        }
        loose_file(&real).map(Location::Loose)
    }

    /// Whether `file` is still the loose file that the engine found, in the
    /// reach of the request and outside the worktrees of the client.
    pub fn loose_file_holds(
        &self,
        file: &LooseFile,
        worktrees: &[String],
        grant: Option<&dyn Grant>,
    ) -> bool {
        let _reach = crate::sharing::local();
        matches!(
            self.locate_entry(file.path.as_str(), worktrees, grant),
            Location::Loose(now) if now == *file
        )
    }

    /// `file` as it is now, while its path still leads to the same entry of
    /// the file system, in the reach of the request and outside the
    /// worktrees of the client: a token that a tab keeps follows a change of
    /// the bytes of its file, and ends with a new file at its path.
    pub fn loose_file_now(
        &self,
        file: &LooseFile,
        worktrees: &[String],
        grant: Option<&dyn Grant>,
    ) -> Option<LooseFile> {
        let _reach = crate::sharing::local();
        match self.locate_entry(file.path.as_str(), worktrees, grant) {
            Location::Loose(now) if now.path == file.path && now.entry == file.entry => Some(now),
            _ => None,
        }
    }

    /// Reads the text of a loose file whose token holds, and its version, as
    /// [`Engine::read_file`] reads a file of a worktree, with its limits and
    /// its errors. A file that is not the one of the token gives `conflict`.
    pub fn read_loose(&self, file: &LooseFile) -> Result<FileText, EngineError> {
        let _reach = crate::sharing::local();
        let shown = file.name.as_str();
        let mut opened = {
            let _changes = self.changes()?;
            file.open(false)?
        };
        let bytes = files::read_limited(&mut opened, shown)?;
        let version = files::version(&bytes);
        Ok(FileText {
            text: files::text(bytes, shown)?,
            version,
        })
    }

    /// Writes the text of a loose file whose token holds, as
    /// [`Engine::write_file`] writes over a file of a worktree: only when the
    /// file has the version `expected`, into the file that is there, and
    /// never over a file with more than one name. A file that is not the one
    /// of the token gives `conflict`. A refused write changes nothing.
    pub fn write_loose(
        &self,
        file: &LooseFile,
        text: &str,
        expected: &str,
    ) -> Result<FileVersion, EngineError> {
        let _reach = crate::sharing::local();
        let text = text.as_bytes();
        if text.len() > files::TEXT_LIMIT {
            return Err(files::too_large("The text"));
        }
        let _changes = self.changes()?;
        let mut opened = file.open(true)?;
        files::write_over(&mut opened, text, expected, &file.name)?;
        Ok(FileVersion {
            version: files::version(text),
        })
    }

    /// Makes the new file `path`, an absolute path that the user chose in a
    /// save dialog of the system, with `text`, and gives it as a loose file
    /// for a tab of a local desktop, with its version. The file is outside `worktrees`, the
    /// worktrees that the client knows, whose files it writes with
    /// [`Engine::write_file`].
    ///
    /// Refuses a path that is not absolute or not of a file, a name that the
    /// engine does not take, a `.git` name, a folder that does not exist,
    /// the private folder of the projects root, a folder that is not on a
    /// drive of this computer, a path in one of `worktrees`, and a file
    /// that is there already (`conflict`), with the limits of a write.
    pub fn create_loose(
        &self,
        path: &str,
        text: &str,
        worktrees: &[String],
    ) -> Result<(LooseFile, FileVersion), EngineError> {
        let _reach = crate::sharing::local();
        use crate::sharing::Volumes;
        let chosen = Path::new(path);
        let name = chosen.file_name().and_then(|name| name.to_str());
        let (Some(parent), Some(name)) = (chosen.parent(), name) else {
            return Err(EngineError::invalid(format!(
                "{} is not the path of a file.",
                crate::paths::shown(path)
            )));
        };
        if !chosen.is_absolute() {
            return Err(EngineError::invalid(format!(
                "{} is not an absolute path.",
                crate::paths::shown(path)
            )));
        }
        let bytes = text.as_bytes();
        if bytes.len() > files::TEXT_LIMIT {
            return Err(files::too_large("The text"));
        }
        files::file_path(name)?;
        files::refuse_reserved_name(chosen, name)?;
        let folder = RealPath::resolve(parent).map_err(|failed| crate::io_error(failed, name))?;
        let real = folder.child(name).ok_or_else(|| {
            EngineError::invalid(format!("{name} is not a name that the engine takes."))
        })?;
        let private = real
            .relative_to(&self.projects.canonical)
            .is_some_and(is_private_folder);
        if private || self.lexically_private(real.as_path()) {
            return Err(EngineError::denied(format!(
                "The engine keeps its own files in the folder of {name}."
            )));
        }
        if !sharing::SystemVolumes.local(&folder) {
            return Err(EngineError::denied(format!(
                "Save {name} on a drive of this computer."
            )));
        }
        if deepest_root(&self.known_roots(worktrees), &real).is_some() {
            return Err(EngineError::invalid(format!(
                "{name} is in an open folder of the workspace."
            )));
        }
        let _changes = self.changes()?;
        let dir =
            cap_std::fs::Dir::open_ambient_dir(folder.as_path(), cap_std::ambient_authority())
                .map_err(|failed| crate::io_error(failed, name))?;
        files::write_new(&dir, Path::new(name), bytes, name)?;
        let file = loose_file(&real).ok_or_else(|| {
            EngineError::not_found(format!("{name} is gone since the engine made it."))
        })?;
        let version = FileVersion {
            version: files::version(bytes),
        };
        Ok((file, version))
    }

    /// The open roots of `worktrees`.
    fn known_roots(&self, worktrees: &[String]) -> Vec<Arc<Root>> {
        let roots = locks::lock(&self.roots);
        worktrees
            .iter()
            .filter_map(|worktree| RealPath::issued(worktree))
            .filter_map(|worktree| roots.get(&worktree).cloned())
            .collect()
    }
}

/// The deepest of the open roots `open` that holds `real`.
fn deepest_root<'a>(open: &'a [Arc<Root>], real: &RealPath) -> Option<&'a Root> {
    open.iter()
        .map(Arc::as_ref)
        .filter(|root| real.starts_with(&root.path))
        .max_by_key(|root| root.path.depth())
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

/// The loose file at `path` as it is now, and its revision. The kind of the
/// entry comes before its open, because the open of a device can already
/// change it.
fn loose_file(path: &RealPath) -> Option<LooseFile> {
    if !std::fs::symlink_metadata(path.as_path()).ok()?.is_file() {
        return None;
    }
    let parent = path.parent()?;
    let name = path.as_path().file_name()?.to_str()?.to_owned();
    let dir =
        cap_std::fs::Dir::open_ambient_dir(parent.as_path(), cap_std::ambient_authority()).ok()?;
    let file = files::open_file(&dir, Path::new(&name), &name, false).ok()?;
    let (revision, _) = files::revision(&file).ok()?;
    let entry = files::file_entry(&file).ok()?;
    Some(LooseFile {
        path: path.clone(),
        revision,
        name,
        entry,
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
