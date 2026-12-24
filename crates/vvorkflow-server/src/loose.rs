//! The loose files of one connection (`docs/architecture/terminals.md`,
//! "Links"): each file outside the open worktrees that `entry.locate` found,
//! by an opaque token that only this connection holds. A token reaches that
//! one file, never its folder. It ends after [`LOOSE_TIME`], when the file
//! changes, and with the connection, which a change of the grants of the
//! device and a contraction of what the engine shares also end.

use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use vvorkflow_engine::Engine;
use vvorkflow_engine::locate::{Location, LooseFile};
use vvorkflow_protocol::{Located, Location as Place};

/// The time of a token.
pub(crate) const LOOSE_TIME: Duration = Duration::from_secs(10 * 60);

/// The tokens of one connection at most: a new one ends the oldest.
pub(crate) const LOOSE_LIMIT: usize = 64;

struct Kept {
    token: String,
    at: Instant,
    file: LooseFile,
}

#[derive(Default)]
pub(crate) struct LooseFiles {
    kept: Mutex<VecDeque<Kept>>,
}

impl LooseFiles {
    fn kept(&self, now: Instant) -> std::sync::MutexGuard<'_, VecDeque<Kept>> {
        let mut kept = self
            .kept
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        kept.retain(|file| now.duration_since(file.at) < LOOSE_TIME);
        kept
    }

    /// The answer of a location: a loose file gets a new token.
    pub(crate) fn answer(&self, location: Location, now: Instant) -> Located {
        let located = match location {
            Location::Worktree {
                worktree,
                path,
                entry,
            } => Place::Worktree {
                worktree: worktree.as_str().to_owned(),
                path,
                entry,
            },
            Location::Loose(file) => {
                let name = file.name.clone();
                let token = uuid::Uuid::new_v4().simple().to_string();
                let mut kept = self.kept(now);
                while kept.len() >= LOOSE_LIMIT {
                    kept.pop_front();
                }
                kept.push_back(Kept {
                    token: token.clone(),
                    at: now,
                    file,
                });
                Place::Loose { token, name }
            }
            Location::Nothing => Place::None,
        };
        Located { located }
    }

    /// The loose file of `token`, while it holds: in its time, and still the
    /// same file, in the reach of the client and outside the open worktrees.
    #[cfg_attr(
        not(test),
        expect(dead_code, reason = "the external open of a loose file takes it")
    )]
    pub(crate) fn file(
        &self,
        token: &str,
        engine: &Engine,
        remote: bool,
        now: Instant,
    ) -> Option<LooseFile> {
        let file = self
            .kept(now)
            .iter()
            .find(|kept| kept.token == token)
            .map(|kept| kept.file.clone())?;
        engine.loose_file_holds(&file, remote).then_some(file)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A projects root, and a file outside it.
    fn place() -> (tempfile::TempDir, Engine, String) {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().canonicalize().unwrap().join("projects");
        std::fs::create_dir_all(&root).unwrap();
        let file = root.parent().unwrap().join("notes.md");
        std::fs::write(&file, "# notes\n").unwrap();
        let engine = Engine::new(&root).unwrap();
        (base, engine, file.to_str().unwrap().to_owned())
    }

    fn token(located: &Located) -> String {
        match &located.located {
            Place::Loose { token, name } => {
                assert_eq!(name, "notes.md");
                token.clone()
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn a_token_names_its_file_until_it_ends_or_the_file_changes() {
        let (_base, engine, path) = place();
        let files = LooseFiles::default();
        let now = Instant::now();
        let first = token(&files.answer(engine.locate_entry(&path, false), now));
        assert!(files.file(&first, &engine, false, now).is_some());
        assert!(files.file("other", &engine, false, now).is_none());
        assert!(
            files
                .file(&first, &engine, false, now + LOOSE_TIME)
                .is_none()
        );

        let second = token(&files.answer(engine.locate_entry(&path, false), now));
        std::thread::sleep(Duration::from_millis(20));
        std::fs::write(&path, "# notes, changed\n").unwrap();
        assert!(files.file(&second, &engine, false, now).is_none());
    }

    #[test]
    fn a_new_token_ends_the_oldest_past_the_limit() {
        let (_base, engine, path) = place();
        let files = LooseFiles::default();
        let now = Instant::now();
        let tokens: Vec<String> = (0..=LOOSE_LIMIT)
            .map(|_| token(&files.answer(engine.locate_entry(&path, false), now)))
            .collect();
        assert!(files.file(&tokens[0], &engine, false, now).is_none());
        assert!(files.file(&tokens[1], &engine, false, now).is_some());
        assert!(
            files
                .file(&tokens[LOOSE_LIMIT], &engine, false, now)
                .is_some()
        );
    }

    #[test]
    fn a_remote_client_gets_no_token_out_of_its_reach() {
        let (_base, engine, path) = place();
        let files = LooseFiles::default();
        let located = files.answer(engine.locate_entry(&path, true), Instant::now());
        assert_eq!(located.located, Place::None);
    }
}
