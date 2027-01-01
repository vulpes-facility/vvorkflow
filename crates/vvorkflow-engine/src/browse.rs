//! The reach of a device that may run terminals, and the folder picker of a
//! window on another computer
//! (`docs/architecture/peers.md`, "Remote engine", rule 5, and "Shared
//! workspaces"): the read of one folder, with the folders that the device of
//! the request reaches and never a file, and the open of the folder that the
//! user picked, which can share it.

use std::path::{Component, Path, PathBuf};

use vvorkflow_protocol::{
    BrowseFolder, EngineError, FolderListing, FolderRow, OpenWorkspace, Workspace,
};

use crate::{Engine, RealPath, paths, sharing};

/// The most folders of one answer: the same count as the rows of a folder
/// that the Explorer opens at once (`docs/architecture/limits.md`).
pub const MAX_FOLDERS: usize = 2_000;

/// The grant of the device of a remote request, which the engine process
/// gives: the engine knows neither the store of the grants nor the
/// connection (`docs/architecture/peers.md`, "Remote engine", rule 5).
pub trait Grant: Send + Sync {
    /// Whether the device may run terminals, and so reach each folder of
    /// this computer from the folder picker, and each file of it that a link
    /// names (`locate.rs`).
    fn terminal(&self) -> bool;
    /// Whether the grant that the connection started with still holds. Any
    /// change of the grant ends the connection, so a change that a request
    /// makes checks it once, under the lock of the changes, just before it
    /// lands.
    fn holds(&self) -> bool;
}

/// The grant of a remote request that the engine process gave no grant for:
/// the reach of a device with no terminal, which refuses more.
struct NoTerminal;

impl Grant for NoTerminal {
    fn terminal(&self) -> bool {
        false
    }

    fn holds(&self) -> bool {
        true
    }
}

/// Who reads a folder of the folder picker or the file of a link, which
/// decides what it reaches.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Reader {
    /// A client on this computer.
    Owner,
    /// A remote device that may run terminals: each entry of a volume of
    /// this computer, except the private folder of the projects root.
    Terminal,
    /// A remote device with no terminal: the reach of each remote request.
    Files,
}

impl Reader {
    /// The reader of the request that this thread runs: a remote one with no
    /// grant has the reach of a device with no terminal, which refuses more.
    pub(crate) fn of_thread(grant: Option<&dyn Grant>, shown: &str) -> Result<Reader, EngineError> {
        Ok(match (sharing::remote_request(shown)?, grant) {
            (false, _) => Reader::Owner,
            (true, Some(grant)) if grant.terminal() => Reader::Terminal,
            (true, _) => Reader::Files,
        })
    }

    /// The reader of a browse: a client on this computer has no grant.
    fn of(grant: Option<&dyn Grant>) -> Reader {
        match grant {
            None => Reader::Owner,
            Some(grant) if grant.terminal() => Reader::Terminal,
            Some(_) => Reader::Files,
        }
    }

    /// The reader of the open of a picked folder: only an open that shares
    /// has the reach of a device that may run terminals, so that any other
    /// open, also after the loss of that permission, has the reach of each
    /// remote open.
    fn of_open(grant: Option<&dyn Grant>, request: &OpenWorkspace) -> Reader {
        match Reader::of(grant) {
            Reader::Terminal if request.approve != Some(true) => Reader::Files,
            reader => reader,
        }
    }
}

/// The refusal of a watch of a picked folder: a picked folder is one open.
pub(crate) fn refuse_picked_watch(request: &OpenWorkspace) -> Result<(), EngineError> {
    if request.picked_folder_version.is_some() && request.watch == Some(true) {
        return Err(EngineError::invalid(
            "A folder of the folder picker opens with no watch.",
        ));
    }
    Ok(())
}

impl Engine {
    /// Checks the open of the folder that the user picked in the folder
    /// picker, before any read for it: the folder that the browse of the
    /// reader can open, at the path of the request, with the identity of
    /// `pickedFolderVersion`. Refuses a watch and an entry that is not a
    /// folder (`invalidArgument`), a folder out of the reach
    /// (`permissionDenied`), and a folder that changed after the browse
    /// (`conflict`). Returns the folder, the handle that the checks read,
    /// and its identity.
    pub(crate) fn picked_folder(
        &self,
        request: &OpenWorkspace,
        grant: Option<&dyn Grant>,
    ) -> Result<(RealPath, cap_std::fs::Dir, String), EngineError> {
        refuse_picked_watch(request)?;
        let Some(stamp) = &request.picked_folder_version else {
            return Err(EngineError::invalid(
                "The open names no folder of the folder picker.",
            ));
        };
        let reader = Reader::of_open(grant, request);
        let text = crate::absolute(&request.path)?;
        let folder = self.reached_folder(reader, &text, &request.path)?;
        if let (false, _) = self.opens(reader, &folder) {
            return Err(crate::not_shared(&request.path));
        }
        // One handle for the volume and the identity, which the open keeps.
        let dir = crate::open_dir(folder.as_path())?;
        sharing::check_volume(&dir, &request.path)?;
        if sharing::dir_identity(&dir).as_ref() != Some(stamp) {
            return Err(picked_changed(&request.path));
        }
        Ok((folder, dir, stamp.clone()))
    }

    /// Opens the folder that the user picked in the folder picker as a
    /// workspace of one project, and makes it the first of the recent
    /// workspaces. With `approve`, the open of a client on this computer or
    /// of a device that may run terminals shares the folder, as an open of
    /// the owner does. The checks of [`Engine::picked_folder`] run again
    /// under the hold of the lock of the changes, which also checks the
    /// admission. Just before the approval and the recent workspace land,
    /// under the same hold, the path MUST still lead to the handle that the
    /// checks read (`conflict`), and a share MUST have the grant that the
    /// connection started with; the approval takes the identity of that
    /// handle for the folder and for its one project.
    pub(crate) fn open_picked_folder(
        &self,
        request: OpenWorkspace,
        peer: Option<&[u8; 32]>,
        grant: Option<&dyn Grant>,
    ) -> Result<Workspace, EngineError> {
        let share =
            request.approve == Some(true) && Reader::of_open(grant, &request) != Reader::Files;
        let held = self.changes()?;
        let (folder, dir, identity) = self.picked_folder(&request, grant)?;
        let workspace = crate::workspaces::folder_workspace(&folder);
        let state = self.read_state(&workspace.key, peer);
        if !crate::same_folder(&dir, folder.as_path()) {
            return Err(picked_changed(&request.path));
        }
        let approval = share.then(|| (&folder, self.folder_approval(&folder, identity)));
        // The one check of the grant, with no file system work after it.
        if share && grant.is_some_and(|grant| !grant.holds()) {
            return Err(EngineError::denied(
                "The permissions of this device changed. Connect again.",
            ));
        }
        self.remember(held, &workspace, approval)?;
        Ok(Workspace { state, ..workspace })
    }

    /// Reads the folder of `request` for the folder picker: the folder, the
    /// one that holds it, and its folders, as the device reaches them; none
    /// for a client on this computer.
    ///
    /// A folder out of the reach, one that a link leads out of the reach and
    /// one that does not exist out of the reach give one answer
    /// (`permissionDenied`), which the text of the path decides before any
    /// lookup; `notFound` comes only in the reach. Refuses a path that is not
    /// absolute, a `child` that is not one name, and an entry that is not a
    /// folder (`invalidArgument`).
    pub(crate) fn browse_folder(
        &self,
        request: &BrowseFolder,
        grant: Option<&dyn Grant>,
    ) -> Result<FolderListing, EngineError> {
        let reader = Reader::of(grant);
        let mut text = match &request.path {
            Some(path) => crate::absolute(path)?,
            None => self.projects.canonical.as_path().to_path_buf(),
        };
        if let Some(child) = &request.child {
            text.push(child_name(child)?);
        }
        let name = text.to_string_lossy().into_owned();
        let folder = self.reached_folder(reader, &text, &name)?;
        let dir = crate::open_dir(folder.as_path())?;
        // A remote device reads only a folder of a volume of this computer.
        sharing::check_volume(&dir, &name)?;
        let (folders, truncated) = self.folders_of(reader, &folder, &dir);
        let (mut can_open, mut reason) = self.opens(reader, &folder);
        // The stamp is the identity of the handle that gave the rows, and the
        // path still leads to that handle after the read, so the answer never
        // carries the stamp of a folder that replaced it during the read.
        let folder_version = can_open.then(|| sharing::dir_identity(&dir)).flatten();
        if !crate::same_folder(&dir, folder.as_path()) {
            return Err(EngineError::conflict(format!(
                "{} changed while it was read.",
                paths::shown(&name)
            )));
        }
        // An open needs its stamp.
        if can_open && folder_version.is_none() {
            can_open = false;
            reason = Some("The engine cannot read the identity of this folder.".to_owned());
        }
        let parent = folder
            .parent()
            .filter(|parent| self.browses(reader, parent))
            .map(|parent| shown(parent.as_path()));
        Ok(FolderListing {
            key: folder.as_str().to_owned(),
            path: shown(folder.as_path()),
            parent,
            folders,
            truncated,
            can_open,
            // Only an open of a device that may run terminals shares, and a
            // folder of the projects root needs no share.
            shares_on_open: can_open
                && reader == Reader::Terminal
                && !self.in_projects_root(&folder),
            folder_version,
            reason,
        })
    }

    /// The real folder at `text` that `reader` reaches. The text decides
    /// first, so the engine looks up no path out of the reach. A missing path
    /// is not found only where the deepest entry of it that exists leads,
    /// after its links, into the reach: a link that leads nowhere gives the
    /// answer of a path out of the reach, because its target cannot be shown
    /// in the reach. Refuses an entry that is not a folder
    /// (`invalidArgument`).
    fn reached_folder(
        &self,
        reader: Reader,
        text: &Path,
        name: &str,
    ) -> Result<RealPath, EngineError> {
        let refused = || crate::not_shared(name);
        if reader != Reader::Owner && !names_a_drive(text) {
            return Err(refused());
        }
        match reader {
            Reader::Terminal if self.lexically_private(text) => return Err(refused()),
            Reader::Files if !self.lexically_reached(text) => return Err(refused()),
            _ => {}
        }
        let folder = crate::resolved(text, name).map_err(|failed| {
            let reached = reader == Reader::Owner
                || RealPath::resolve_nearest(text).is_some_and(|real| self.browses(reader, &real));
            if reached { failed } else { refused() }
        })?;
        if !self.browses(reader, &folder) {
            return Err(refused());
        }
        if !folder.as_path().is_dir() {
            return Err(EngineError::invalid(format!(
                "{} is not a folder.",
                paths::shown(name)
            )));
        }
        Ok(folder)
    }

    /// Whether the reader of a folder picker reaches the real folder
    /// `folder`: each folder for a client of this computer, each one out of
    /// the private folder for a device that may run terminals, and the reach
    /// of each remote request for another device.
    fn browses(&self, reader: Reader, folder: &RealPath) -> bool {
        if crate::names::in_stage(folder.as_path()) {
            return false;
        }
        let private = folder
            .relative_to(&self.projects.canonical)
            .is_some_and(crate::is_private_folder);
        match reader {
            Reader::Owner => true,
            Reader::Terminal => !private,
            Reader::Files => !private && self.reaches(folder),
        }
    }

    /// The folders of `folder`, which `dir` opened, by name, and whether it
    /// has more of them than [`MAX_FOLDERS`]. A link counts only when it
    /// leads to a folder that the reader reaches, on a volume of this
    /// computer for a remote reader; a name that is not UTF-8 never counts.
    fn folders_of(
        &self,
        reader: Reader,
        folder: &RealPath,
        dir: &cap_std::fs::Dir,
    ) -> (Vec<FolderRow>, bool) {
        let mut found: Vec<(String, bool)> = dir
            .entries()
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| {
                let kind = entry.file_type().ok()?;
                let name = entry.file_name().into_string().ok()?;
                if crate::names::is_copy_stage(name.as_ref()) {
                    return None;
                }
                let link = kind.is_symlink();
                (kind.is_dir() || link).then_some((name, link))
            })
            .filter(|(name, _)| !self.lexically_private(&folder.as_path().join(name)))
            .collect();
        found.sort_by_cached_key(|(name, _)| (name.to_lowercase(), name.clone()));
        let device = volume_of(folder.as_path());
        let mut folders = Vec::new();
        for (name, link) in found {
            let path = folder.as_path().join(&name);
            // A link, or a folder where another volume is mounted, counts
            // only when the reader may go there.
            let elsewhere = link || volume_of(&path) != device;
            if elsewhere && !self.follows(reader, &path) {
                continue;
            }
            // One more folder that counts tells that the folder has more.
            if folders.len() == MAX_FOLDERS {
                return (folders, true);
            }
            folders.push(FolderRow {
                path: shown(&path),
                name,
                link,
            });
        }
        (folders, false)
    }

    /// Whether a link of a listing leads to a folder that the reader
    /// reaches, so that the answer never names a link that leads out.
    fn follows(&self, reader: Reader, link: &Path) -> bool {
        let Ok(target) = RealPath::resolve(link) else {
            return false;
        };
        target.as_path().is_dir()
            && self.browses(reader, &target)
            && (reader == Reader::Owner || self.volume_local(&target))
    }

    /// Whether the reader can open the folder as a workspace, and why not.
    fn opens(&self, reader: Reader, folder: &RealPath) -> (bool, Option<String>) {
        let hidden = self.sharing_policy().hides(folder.as_path());
        let refusal = match reader {
            Reader::Owner => None,
            _ if hidden => Some("The owner hid this workspace from other devices."),
            Reader::Terminal => None,
            Reader::Files
                if self.lexically_named(folder.as_path()) && self.shows_workspace(folder) =>
            {
                None
            }
            Reader::Files => Some(
                "This device opens only a folder of the projects root or a workspace that the owner shares.",
            ),
        };
        (refusal.is_none(), refusal.map(str::to_owned))
    }
}

/// The answer of the open of a picked folder that is no longer the folder
/// that the folder picker read.
fn picked_changed(path: &str) -> EngineError {
    EngineError::conflict(format!(
        "{} changed after the folder picker read it. Read it again.",
        paths::shown(path)
    ))
}

/// The one name of a folder that a browse joins to its path: no separator,
/// no `.` or `..`, no NUL, which no system takes in a name, and on Windows
/// no drive, no stream and no name that ends with a dot or a space, which
/// Windows would read as another name.
fn child_name(name: &str) -> Result<PathBuf, EngineError> {
    let path = Path::new(name);
    let mut parts = path.components();
    let one = matches!(
        (parts.next(), parts.next()),
        (Some(Component::Normal(part)), None) if part == path.as_os_str()
    );
    let windows = cfg!(windows)
        && (name.contains(':')
            || name.ends_with(['.', ' '])
            || vvorkflow_protocol::windows_names::is_device_name(name));
    if !one || windows || name.contains('\0') {
        return Err(EngineError::invalid(format!(
            "{name} is not the name of one folder."
        )));
    }
    Ok(path.to_path_buf())
}

/// Whether the text of a path names a drive of Windows, as `C:\` or
/// `\\?\C:\`: a remote browse looks up no share, device or volume with no
/// letter, so it never opens a connection to another computer. Each
/// absolute path of Unix passes.
pub(crate) fn names_a_drive(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::path::Prefix;
        matches!(
            path.components().next(),
            Some(Component::Prefix(prefix))
                if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
        )
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        true
    }
}

/// The path of an answer, which a person reads and the client sends back:
/// on Windows the plain form when it names the same entry
/// ([`paths::external`]). The folder is a real path and each name is UTF-8,
/// so the text is whole.
fn shown(path: &Path) -> String {
    paths::external(path).to_string_lossy().into_owned()
}

/// The volume of an entry, after no link: the device of its metadata on
/// Unix. Windows mounts a volume in a folder with a reparse point, which a
/// listing reads as a link, so each folder there counts as the same volume.
#[cfg(unix)]
fn volume_of(path: &Path) -> Option<u64> {
    use std::os::unix::fs::MetadataExt;
    std::fs::symlink_metadata(path).ok().map(|meta| meta.dev())
}

#[cfg(not(unix))]
fn volume_of(_: &Path) -> Option<u64> {
    None
}

/// The reach of a remote browse that the engine process gave no grant for.
pub(crate) fn no_terminal() -> &'static dyn Grant {
    &NoTerminal
}
