//! The parts of a file that a client copies to its own computer
//! (`docs/architecture/files.md`, "Copies of remote files"): an entry of an
//! open worktree, or the loose file of a token that `entry.locate` gave the
//! connection. An answer gives the name and the execute bit of the file,
//! for the checks of the client, and never its path.

use std::path::Path;

use vvorkflow_protocol::{CopyRange, EngineError, ErrorCode};

use crate::locate::LooseFile;
use crate::{Engine, files};

/// The file of a part for a copy.
pub enum CopyFile<'a> {
    /// A file of an opened worktree, by the path in it.
    Entry { worktree: &'a str, path: &'a str },
    /// The loose file of a token that holds.
    Loose(&'a LooseFile),
}

/// A part of a file.
pub struct Part<'a> {
    pub offset: u64,
    pub length: u32,
    /// The revision of an earlier read.
    pub revision: Option<&'a str>,
}

impl Engine {
    /// Reads a part of `file` for a copy, as [`Engine::read_range`] reads a
    /// file of a worktree, with its name, its execute bit, and `generation`,
    /// the generation of the connection.
    ///
    /// A loose file MUST still have the revision that the engine found, and
    /// a revision of the request MUST be the same: each other file gives
    /// `conflict`. The caller checks first that the token of a loose file
    /// holds ([`Engine::loose_file_holds`]); the revision then holds the
    /// read to that one file, also when its path leads to another file after
    /// the check. A message names a loose file only by its name.
    pub fn read_copy_range(
        &self,
        file: CopyFile<'_>,
        part: Part<'_>,
        generation: &str,
    ) -> Result<CopyRange, EngineError> {
        files::check_part(part.offset, part.length)?;
        let (mut opened, shown, name, expected) = match file {
            CopyFile::Entry { worktree, path } => {
                let root = self.root(worktree)?;
                let relative = files::file_path(path)?;
                let opened = {
                    let _changes = self.changes()?;
                    root.check_entry(relative, path)?;
                    files::open_file(&root.dir, relative, path, false)?
                };
                let name = path.rsplit('/').next().unwrap_or(path);
                (opened, path, name, part.revision)
            }
            CopyFile::Loose(loose) => {
                let shown = loose.name.as_str();
                if part
                    .revision
                    .is_some_and(|revision| revision != loose.revision)
                {
                    return Err(changed(shown));
                }
                let gone = |detail: String| EngineError {
                    code: ErrorCode::NotFound,
                    message: format!("{shown} is no longer there.{detail}"),
                };
                let parent = loose.path.parent().ok_or_else(|| gone(String::new()))?;
                let opened = {
                    let _changes = self.changes()?;
                    let dir = cap_std::fs::Dir::open_ambient_dir(
                        parent.as_path(),
                        cap_std::ambient_authority(),
                    )
                    .map_err(|error| gone(format!(" {error}")))?;
                    files::open_file(&dir, Path::new(shown), shown, false)?
                };
                (opened, shown, shown, Some(loose.revision.as_str()))
            }
        };
        let range = files::read_range(&mut opened, part.offset, part.length, expected, shown)?;
        Ok(CopyRange {
            data: range.data(),
            size: range.size,
            revision: range.revision,
            name: name.to_owned(),
            executable: range.executable,
            generation: generation.to_owned(),
        })
    }
}

fn changed(shown: &str) -> EngineError {
    EngineError {
        code: ErrorCode::Conflict,
        message: format!("{shown} changed after the app read it."),
    }
}
