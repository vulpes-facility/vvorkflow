//! Where the path of a link is (`docs/architecture/files.md`, "Paths of
//! links"): an entry of a worktree that the client knows, a file outside
//! them, or no link. This is the one place that reads such a path, of the
//! output of a terminal, of a Markdown document and of a command of an agent.
//! The engine joins and expands it by the rules of its own system, so a
//! client never needs the home folder or the folder of a process of the
//! engine computer, and the answer never holds the absolute path that the
//! engine found.

use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use vvorkflow_protocol::locks;

use vvorkflow_protocol::{EngineError, EntryKind, FileText, FileVersion, LocateBase, LocateEntry};

use crate::browse::{Reader, names_a_drive};
use crate::lookup::{Found, Lookup};
use crate::{Engine, Grant, Opened, RealPath, files, is_private_folder, sharing};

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
    /// A path in a worktree that the client knows where no entry is.
    Missing { worktree: RealPath, path: String },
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

/// The path that `text` names in the home folder `home`, after `~/`, or `~\`
/// on Windows. A part after it with a root or a drive, which would leave the
/// home folder, names no path, and neither does `~user`.
fn in_home(text: &str, home: impl FnOnce() -> Option<PathBuf>) -> Option<PathBuf> {
    let separators: &[char] = if cfg!(windows) { &['/', '\\'] } else { &['/'] };
    let rest = Path::new(text.strip_prefix('~')?.strip_prefix(separators)?);
    let leaves = rest
        .components()
        .any(|part| matches!(part, Component::Prefix(_) | Component::RootDir));
    if leaves {
        return None;
    }
    Some(home()?.join(rest))
}

/// The path of a link of the document `document` of the worktree `root`: from
/// the folder of the document, or from the worktree after a `/` at its start.
/// It is a path of a URL, so `\` also separates names, and each `..` leaves
/// the folder of its text, also one above the worktree. A name that is no
/// plain name of this system, such as `C:`, gives none.
fn in_document(root: &RealPath, document: &str, text: &str) -> Option<PathBuf> {
    let text = text.replace('\\', "/");
    let folder = match document.rsplit_once('/') {
        Some((folder, _)) if !text.starts_with('/') => folder,
        _ => "",
    };
    let mut path = root.as_path().to_owned();
    for name in folder.split('/').chain(text.split('/')) {
        match name {
            "" | "." => {}
            ".." => {
                if !path.pop() {
                    return None;
                }
            }
            name => {
                let mut parts = Path::new(name).components();
                let plain = matches!(parts.next(), Some(Component::Normal(_)));
                if !plain || parts.next().is_some() {
                    return None;
                }
                path.push(name);
            }
        }
    }
    Some(path)
}

/// What the paths of one request are relative to.
enum Base<'a> {
    /// The folders where a relative path can start, in the order to try.
    Terminal(Vec<PathBuf>),
    Document {
        root: &'a RealPath,
        path: &'a str,
    },
    /// A document of no open worktree in the reach, whose paths lead nowhere.
    Nowhere,
}

/// The lookups of one request: its reader, and the open worktrees that the
/// client knows, for a remote client only those in the reach of each of its
/// requests, also when it may run terminals.
struct Finder<'a> {
    engine: &'a Engine,
    reader: Reader,
    open: &'a [Arc<Opened>],
    lookup: Lookup<'a>,
    /// Whether a file outside the worktrees is a link.
    outside: bool,
}

impl Finder<'_> {
    /// What the paths of a request are relative to. Only a client that may
    /// run terminals names a session, whose process can be in each folder.
    fn base<'b>(&'b self, base: &'b LocateBase) -> Base<'b> {
        match base {
            LocateBase::Terminal {
                reported,
                session,
                started,
            } => {
                let process = session
                    .as_ref()
                    .filter(|_| self.reader != Reader::Files)
                    .and_then(|id| self.engine.sessions().get(id).ok())
                    .and_then(|session| session.foreground_folder());
                let mut folders = Vec::new();
                let known = [
                    reported.as_ref().map(PathBuf::from),
                    process,
                    started.as_ref().map(PathBuf::from),
                ];
                for folder in known.into_iter().flatten() {
                    if folder.is_absolute() && !folders.contains(&folder) {
                        folders.push(folder);
                    }
                }
                Base::Terminal(folders)
            }
            LocateBase::Document { worktree, path } => self
                .open
                .iter()
                .find(|root| root.path.as_str() == worktree)
                .map_or(Base::Nowhere, |root| Base::Document {
                    root: &root.path,
                    path,
                }),
        }
    }

    /// Where `text` is. The first of its places with an entry wins, so a
    /// folder that a shell reported long ago hides no file.
    fn find(&self, base: &Base<'_>, text: &str) -> Location {
        if text.len() > LocateEntry::PATH_BYTES {
            return Location::Nothing;
        }
        let paths = match base {
            Base::Nowhere => Vec::new(),
            Base::Document { root, path } => in_document(root, path, text).into_iter().collect(),
            Base::Terminal(_) if text.starts_with('~') => in_home(text, || {
                // The home folder can be on another computer, so its lookup
                // has the rule of each other one. The checks by text then use
                // its real form.
                Some(self.lookup.resolve(&home()?)?.as_path().to_owned())
            })
            .into_iter()
            .collect(),
            Base::Terminal(folders) => {
                let path = Path::new(text);
                match path.components().next() {
                    Some(_) if path.is_absolute() => vec![path.to_owned()],
                    // `C:name` is relative to a folder of its own process.
                    Some(Component::Prefix(_)) | None => Vec::new(),
                    Some(_) => folders.iter().map(|folder| folder.join(path)).collect(),
                }
            }
        };
        let mut missing = Location::Nothing;
        for path in paths {
            match self.place(&path, text) {
                Some(Location::Missing { .. }) if missing != Location::Nothing => {}
                Some(found @ Location::Missing { .. }) => missing = found,
                Some(found) => return found,
                None => {}
            }
        }
        missing
    }

    /// Where the absolute `path` is.
    ///
    /// The engine decides from the text before it looks a path up, as the
    /// rules of a remote request say (`sharing.rs`), looks it up with no
    /// access to another computer (`lookup.rs`), and then checks the entry
    /// that the path leads to.
    fn place(&self, path: &Path, text: &str) -> Option<Location> {
        let engine = self.engine;
        let reached = match self.reader {
            Reader::Owner => true,
            Reader::Terminal => names_a_drive(path),
            Reader::Files => engine.lexically_reached(path),
        };
        if !reached || engine.lexically_private(path) {
            return None;
        }
        let real = match self.lookup.find(path)? {
            Found::Entry(real) => real,
            Found::Missing { folder, rest } => return self.missing(&folder, &rest, text),
        };
        let private = real
            .relative_to(&engine.projects.canonical)
            .is_some_and(is_private_folder);
        if private || files::refuse_reserved_name(real.as_path(), text).is_err() {
            return None;
        }
        if let Some(root) = deepest_root(self.open, &real) {
            return worktree_entry(root, &real, text);
        }
        if !self.outside || (self.reader == Reader::Files && !engine.reaches(&real)) {
            return None;
        }
        loose_file(&real).map(Location::Loose)
    }

    /// The answer for a path with no entry: only in an open worktree does it
    /// tell so, and only where the part that exists leads into it, so it
    /// never tells whether the target of a link exists.
    fn missing(&self, folder: &RealPath, rest: &Path, text: &str) -> Option<Location> {
        let root = deepest_root(self.open, folder)?;
        let inside = folder.relative_to(&root.path)?;
        if !inside.as_os_str().is_empty() {
            root.root().ok()?.check_entry(inside, text).ok()?;
        }
        files::refuse_reserved_name(rest, text).ok()?;
        Some(Location::Missing {
            worktree: root.path.clone(),
            path: names_of(&inside.join(rest))?,
        })
    }
}

/// A path in a worktree with `/` between its names.
fn names_of(relative: &Path) -> Option<String> {
    let names: Option<Vec<&str>> = relative
        .components()
        .map(|part| part.as_os_str().to_str())
        .collect();
    Some(names?.join("/"))
}

impl Engine {
    /// Finds where each path of `request` is, for a remote request only in
    /// the reach that `grant`, the grant of its device, gives: each file of a
    /// volume of this computer for a device that may run terminals, and else
    /// the reach of each remote request. A path in an open worktree of the
    /// request is an entry of it when the rules of an entry allow it, or is
    /// missing; a regular file outside them is a loose file; each other path,
    /// a path with a `.git` name, and a path in the private folder of the
    /// projects root are no link.
    pub fn locate_entries(
        &self,
        request: &LocateEntry,
        grant: Option<&dyn Grant>,
    ) -> Result<Vec<Location>, EngineError> {
        let mut located = vec![Location::Nothing; request.paths.len()];
        self.locate_each(request, grant, 0..request.paths.len(), |index, found| {
            located[index] = found;
        })?;
        Ok(located)
    }

    /// Finds the paths of `request` at the places that `next` gives, one
    /// after the other, as [`Engine::locate_entries`] does, and gives each
    /// answer to `found` at once. So two threads can share the paths of one
    /// request, and a path that takes long holds only its own thread.
    ///
    /// It holds no lock of the changes, because a lookup can take long.
    pub fn locate_each(
        &self,
        request: &LocateEntry,
        grant: Option<&dyn Grant>,
        next: impl IntoIterator<Item = usize>,
        mut found: impl FnMut(usize, Location),
    ) -> Result<(), EngineError> {
        let paths = &request.paths;
        if paths.len() > LocateEntry::PATHS {
            return Err(EngineError::invalid(format!(
                "A request finds at most {} paths.",
                LocateEntry::PATHS
            )));
        }
        let mut next = next.into_iter();
        let looked = self.with_finder(&request.worktrees, grant, request.outside, |finder| {
            let base = finder.base(&request.base);
            for index in &mut next {
                found(index, finder.find(&base, &paths[index]));
            }
        });
        if looked.is_none() {
            next.for_each(|index| found(index, Location::Nothing));
        }
        Ok(())
    }

    /// Runs `find` with the lookups of a client that knows `worktrees`. None
    /// on a thread with no reach, and when the volumes cannot be read.
    fn with_finder<T>(
        &self,
        worktrees: &[String],
        grant: Option<&dyn Grant>,
        outside: bool,
        find: impl FnOnce(&Finder<'_>) -> T,
    ) -> Option<T> {
        let _reach = crate::sharing::local();
        let reader = Reader::of_thread(grant, "The path").ok()?;
        let mut open = self.known_roots(worktrees);
        open.retain(|root| reader == Reader::Owner || self.reaches(&root.path));
        let lookup = Lookup::new(open.iter().map(|root| &root.path).collect())?;
        Some(find(&Finder {
            engine: self,
            reader,
            open: &open,
            lookup,
            outside,
        }))
    }

    /// The loose file that is at the path of `file` now, in the reach of the
    /// request and outside the worktrees of the client.
    fn loose_at(
        &self,
        file: &LooseFile,
        worktrees: &[String],
        grant: Option<&dyn Grant>,
    ) -> Option<LooseFile> {
        let place = self.with_finder(worktrees, grant, true, |finder| {
            finder.place(file.path.as_path(), file.path.as_str())
        });
        match place?? {
            Location::Loose(now) => Some(now),
            _ => None,
        }
    }

    /// Whether `file` is still the loose file that the engine found, in the
    /// reach of the request and outside the worktrees of the client.
    pub fn loose_file_holds(
        &self,
        file: &LooseFile,
        worktrees: &[String],
        grant: Option<&dyn Grant>,
    ) -> bool {
        self.loose_at(file, worktrees, grant).as_ref() == Some(file)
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
        self.loose_at(file, worktrees, grant)
            .filter(|now| now.path == file.path && now.entry == file.entry)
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
    fn known_roots(&self, worktrees: &[String]) -> Vec<Arc<Opened>> {
        let roots = locks::lock(&self.roots);
        worktrees
            .iter()
            .filter_map(|worktree| RealPath::issued(worktree))
            .filter_map(|worktree| roots.get(&worktree).cloned())
            .collect()
    }
}

/// The deepest of the open roots `open` that holds `real`.
fn deepest_root<'a>(open: &'a [Arc<Opened>], real: &RealPath) -> Option<&'a Arc<Opened>> {
    open.iter()
        .filter(|root| real.starts_with(&root.path))
        .max_by_key(|root| root.path.depth())
}

/// The entry of `root` at `real`, when the rules of an entry allow it: a
/// file or a folder, also the root itself.
fn worktree_entry(opened: &Arc<Opened>, real: &RealPath, text: &str) -> Option<Location> {
    let root = opened.root().ok()?;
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
    Some(Location::Worktree {
        worktree: root.path.clone(),
        path: names_of(relative)?,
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
    fn only_a_plain_path_after_the_tilde_is_in_the_home_folder() {
        let home = std::env::temp_dir();
        let find = |text: &str| in_home(text, || Some(home.clone()));
        assert_eq!(find("~/notes.md"), Some(home.join("notes.md")));
        assert_eq!(find("~/"), Some(home.join("")));
        for text in ["~", "~user/notes.md", "src/main.rs", "~//etc/hosts"] {
            assert_eq!(find(text), None, "{text}");
        }
        // With no home folder, a path in it is no path.
        assert_eq!(in_home("~/notes.md", || None), None);
        #[cfg(windows)]
        {
            assert_eq!(find(r"~\notes.md"), Some(home.join("notes.md")));
            for text in [
                r"~\C:\Windows\win.ini",
                r"~/C:x",
                r"~\\server\share\a",
                r"~/\a",
            ] {
                assert_eq!(find(text), None, "{text}");
            }
        }
        #[cfg(not(windows))]
        assert_eq!(find(r"~\notes.md"), None);
    }

    /// The path of a link in a document is a path of a URL: its names are the
    /// same on each system, and `..` can leave the worktree.
    #[test]
    fn the_path_of_a_document_starts_from_its_folder_or_its_worktree() {
        let base = tempfile::tempdir().unwrap();
        let root = RealPath::resolve(base.path()).unwrap();
        let find = |document: &str, text: &str| in_document(&root, document, text);
        let at = |names: &[&str]| {
            let mut path = root.as_path().to_owned();
            path.extend(names);
            Some(path)
        };
        for (document, text, names) in [
            ("docs/guide.md", "img/a.png", &["docs", "img", "a.png"][..]),
            ("docs/guide.md", "./img/../b.png", &["docs", "b.png"]),
            ("docs/guide.md", "../c d.png", &["c d.png"]),
            ("docs/guide.md", "/assets/logo.svg", &["assets", "logo.svg"]),
            ("docs/guide.md", "..", &[]),
            ("README.md", r"img\e.png", &["img", "e.png"]),
        ] {
            assert_eq!(find(document, text), at(names), "{document} {text}");
        }
        let beside = root.parent().unwrap().as_path().join("web").join("a.md");
        assert_eq!(find("docs/guide.md", "../../web/a.md"), Some(beside));
        assert_eq!(find("README.md", &"../".repeat(40)), None);
        #[cfg(windows)]
        for text in ["C:/Windows/win.ini", "a/C:/b", "C:"] {
            assert_eq!(find("README.md", text), None, "{text}");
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
