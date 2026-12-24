//! The loose files of one connection (`docs/architecture/terminals.md`,
//! "Links"): each file outside the worktrees of the client that
//! `entry.locate` found, by an opaque token that only this connection holds.
//! A token reaches that one file, never its folder. It holds only under the
//! admission of the connection that it was issued under (`sharing.rs` of the
//! engine), for [`LOOSE_TIME`], while the file is the same, and until the
//! connection ends, which a change of the grants of the device and a
//! contraction of what the engine shares also do. A token that no longer
//! holds goes at its next use.

use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use vvorkflow_engine::locate::{Location, LooseFile};
use vvorkflow_engine::{Admission, Engine};
use vvorkflow_protocol::{Located, Location as Place};

/// The time of a token.
pub(crate) const LOOSE_TIME: Duration = Duration::from_secs(10 * 60);

/// The tokens of one connection at most: a new one ends the oldest.
pub(crate) const LOOSE_LIMIT: usize = 64;

/// What a token is bound to: the admission of its connection, and the
/// worktrees that the client knew, which its file stays outside of.
#[derive(Clone)]
struct Kept {
    token: String,
    at: Instant,
    file: LooseFile,
    admission: Option<Admission>,
    worktrees: Vec<String>,
}

#[derive(Default)]
struct State {
    kept: VecDeque<Kept>,
    /// The connection ended: no token is issued or used.
    closed: bool,
}

#[derive(Default)]
pub(crate) struct LooseFiles {
    state: Mutex<State>,
}

/// The request that a token would be issued for.
pub(crate) struct Issue<'a> {
    pub(crate) engine: &'a Engine,
    pub(crate) admission: Option<Admission>,
    pub(crate) worktrees: Vec<String>,
    pub(crate) now: Instant,
}

impl LooseFiles {
    fn state(&self, now: Instant) -> std::sync::MutexGuard<'_, State> {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state
            .kept
            .retain(|kept| now.duration_since(kept.at) < LOOSE_TIME);
        state
    }

    /// The answer of a location: a loose file gets a new token while the
    /// connection is open and its admission holds, and is no link after.
    pub(crate) fn answer(&self, location: Location, issue: Issue<'_>) -> Located {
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
                let mut state = self.state(issue.now);
                let holds = issue
                    .admission
                    .is_none_or(|admission| issue.engine.admission_holds(admission));
                if state.closed || !holds {
                    return Located {
                        located: Place::None,
                    };
                }
                let name = file.name.clone();
                let token = uuid::Uuid::new_v4().simple().to_string();
                while state.kept.len() >= LOOSE_LIMIT {
                    state.kept.pop_front();
                }
                state.kept.push_back(Kept {
                    token: token.clone(),
                    at: issue.now,
                    file,
                    admission: issue.admission,
                    worktrees: issue.worktrees,
                });
                Place::Loose { token, name }
            }
            Location::Nothing => Place::None,
        };
        Located { located }
    }

    /// The loose file of `token`, while it holds: the connection is open,
    /// its admission holds, the token is in its time, and the file is the
    /// same, in the reach of the client and outside its worktrees. A token
    /// that does not hold goes.
    #[cfg_attr(
        not(test),
        expect(dead_code, reason = "the external open of a loose file takes it")
    )]
    pub(crate) fn file(&self, token: &str, engine: &Engine, now: Instant) -> Option<LooseFile> {
        let kept = {
            let state = self.state(now);
            if state.closed {
                return None;
            }
            state
                .kept
                .iter()
                .find(|kept| kept.token == token)
                .cloned()?
        };
        let holds = kept
            .admission
            .is_none_or(|admission| engine.admission_holds(admission))
            && crate::connection::admitted(engine, kept.admission, || {
                engine.loose_file_holds(&kept.file, &kept.worktrees)
            });
        if !holds {
            self.state(now).kept.retain(|other| other.token != token);
            return None;
        }
        Some(kept.file)
    }

    /// Ends each token, and each later one, at the end of the connection.
    pub(crate) fn close(&self) {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.closed = true;
        state.kept.clear();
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

    /// The answer of a local location of `path` now.
    fn local(files: &LooseFiles, engine: &Engine, path: &str, now: Instant) -> Located {
        let issue = Issue {
            engine,
            admission: None,
            worktrees: Vec::new(),
            now,
        };
        files.answer(engine.locate_entry(path, &[]), issue)
    }

    #[test]
    fn a_token_names_its_file_until_it_ends_or_the_file_changes() {
        let (_base, engine, path) = place();
        let files = LooseFiles::default();
        let now = Instant::now();
        let first = token(&local(&files, &engine, &path, now));
        assert!(files.file(&first, &engine, now).is_some());
        assert!(files.file("other", &engine, now).is_none());
        assert!(files.file(&first, &engine, now + LOOSE_TIME).is_none());

        let second = token(&local(&files, &engine, &path, now));
        std::thread::sleep(Duration::from_millis(20));
        std::fs::write(&path, "# notes, changed\n").unwrap();
        assert!(files.file(&second, &engine, now).is_none());
        // A token that did not hold is gone, also when the file comes back.
        assert!(
            files
                .state(now)
                .kept
                .iter()
                .all(|kept| kept.token != second)
        );
    }

    #[test]
    fn a_new_token_ends_the_oldest_past_the_limit() {
        let (_base, engine, path) = place();
        let files = LooseFiles::default();
        let now = Instant::now();
        let tokens: Vec<String> = (0..=LOOSE_LIMIT)
            .map(|_| token(&local(&files, &engine, &path, now)))
            .collect();
        assert!(files.file(&tokens[0], &engine, now).is_none());
        assert!(files.file(&tokens[1], &engine, now).is_some());
        assert!(files.file(&tokens[LOOSE_LIMIT], &engine, now).is_some());
    }

    #[test]
    fn a_remote_client_gets_no_token_out_of_its_reach() {
        let (_base, engine, path) = place();
        let files = LooseFiles::default();
        let admission = engine.admission();
        let location = engine.admitted(admission, || engine.locate_entry(&path, &[]));
        let issue = Issue {
            engine: &engine,
            admission: Some(admission),
            worktrees: Vec::new(),
            now: Instant::now(),
        };
        assert_eq!(files.answer(location, issue).located, Place::None);
    }

    /// A token holds only under the admission that it was issued under, and
    /// none comes or holds after the end of the connection.
    #[test]
    fn a_token_ends_with_a_contraction_and_with_its_connection() {
        let (_base, engine, path) = place();
        let outside = std::path::Path::new(&path).parent().unwrap().to_owned();
        let shared = engine
            .open_workspace(vvorkflow_protocol::OpenWorkspace {
                approve: Some(true),
                watch: None,
                path: outside.to_str().unwrap().to_owned(),
            })
            .unwrap();
        let files = LooseFiles::default();
        let now = Instant::now();
        let admission = engine.admission();
        let issue = |files: &LooseFiles| {
            let location = engine.admitted(admission, || engine.locate_entry(&path, &[]));
            let issue = Issue {
                engine: &engine,
                admission: Some(admission),
                worktrees: Vec::new(),
                now,
            };
            files.answer(location, issue)
        };
        let first = token(&issue(&files));
        assert!(files.file(&first, &engine, now).is_some());
        engine
            .forget_workspace(vvorkflow_protocol::ForgetWorkspace { key: shared.key })
            .unwrap();
        assert!(files.file(&first, &engine, now).is_none());
        // A location that a contraction came after gets no token.
        let location = Location::Loose(match engine.locate_entry(&path, &[]) {
            Location::Loose(file) => file,
            other => panic!("{other:?}"),
        });
        let late = Issue {
            engine: &engine,
            admission: Some(admission),
            worktrees: Vec::new(),
            now,
        };
        assert_eq!(files.answer(location, late).located, Place::None);

        let local_token = token(&local(&files, &engine, &path, now));
        files.close();
        assert!(files.file(&local_token, &engine, now).is_none());
        assert_eq!(local(&files, &engine, &path, now).located, Place::None);
    }
}
