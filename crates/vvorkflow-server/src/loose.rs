//! The loose files of one connection (`docs/architecture/files.md`, "Paths of
//! links"): each file outside the worktrees of the client that
//! `entry.locate` found, by an opaque token that only this connection holds.
//! A token reaches that one file, never its folder. It holds only under the
//! admission of the connection that it was issued under (`sharing.rs` of the
//! engine) and the grant of its device, for [`LOOSE_TIME`], while the file is
//! the same, and until the connection ends, which a change of the grant and a
//! contraction of what the engine shares also do. A token that no longer
//! holds goes at its next use.
//!
//! A token that a tab opens (`entry.openLoose`;
//! `docs/architecture/files.md`, "Files outside the worktrees") has no time,
//! and holds while the path of its file leads to the same entry of the file
//! system, so the tab follows a change of the bytes; it ends at
//! `entry.closeLoose`, with a new file at the path, and with the connection.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use vvorkflow_protocol::locks;

use vvorkflow_engine::locate::{Location, LooseFile};
use vvorkflow_engine::{Admission, Engine, Grant};
use vvorkflow_protocol::Location as Place;

/// The time of a token.
pub(crate) const LOOSE_TIME: Duration = Duration::from_secs(10 * 60);

/// The tokens of one connection at most: a new one ends the oldest.
pub(crate) const LOOSE_LIMIT: usize = 64;

/// The opened tokens of one connection at most, besides the others: a new
/// one ends the oldest opened one.
pub(crate) const OPEN_LIMIT: usize = 64;

/// What a token is bound to: the admission of its connection, the grant of
/// its device, and the worktrees that the client knew, which its file stays
/// outside of.
#[derive(Clone)]
pub(crate) struct Holder {
    pub(crate) admission: Option<Admission>,
    pub(crate) grant: Arc<dyn Grant>,
    pub(crate) worktrees: Vec<String>,
}

impl Holder {
    /// Whether the client still has what it had at the lookup of the file.
    fn holds(&self, engine: &Engine) -> bool {
        self.grant.holds()
            && self
                .admission
                .is_none_or(|admission| engine.admission_holds(admission))
    }
}

#[derive(Clone)]
struct Kept {
    token: String,
    at: Instant,
    file: LooseFile,
    holder: Holder,
    /// A tab keeps the token ([`LooseFiles::open`]).
    opened: bool,
}

/// Ends the oldest tokens of one kind, opened or not, until the kind has
/// room for one more under `limit`.
fn make_room(kept: &mut VecDeque<Kept>, opened: bool, limit: usize) {
    while kept.iter().filter(|kept| kept.opened == opened).count() >= limit {
        let Some(oldest) = kept.iter().position(|kept| kept.opened == opened) else {
            return;
        };
        kept.remove(oldest);
    }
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
    pub(crate) holder: Holder,
    pub(crate) now: Instant,
}

impl LooseFiles {
    fn state(&self, now: Instant) -> std::sync::MutexGuard<'_, State> {
        let mut state = locks::lock(&self.state);
        state
            .kept
            .retain(|kept| kept.opened || now.duration_since(kept.at) < LOOSE_TIME);
        state
    }

    /// The answer of a location: a loose file gets a new token while the
    /// connection is open and its holder holds, and is no link after.
    pub(crate) fn answer(&self, location: Location, issue: &Issue<'_>) -> Place {
        match location {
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
                if state.closed || !issue.holder.holds(issue.engine) {
                    return Place::None;
                }
                let name = file.name.clone();
                let token = uuid::Uuid::new_v4().simple().to_string();
                make_room(&mut state.kept, false, LOOSE_LIMIT);
                state.kept.push_back(Kept {
                    token: token.clone(),
                    at: issue.now,
                    file,
                    holder: issue.holder.clone(),
                    opened: false,
                });
                Place::Loose { token, name }
            }
            Location::Missing { worktree, path } => Place::Missing {
                worktree: worktree.as_str().to_owned(),
                path,
            },
            Location::Nothing => Place::None,
        }
    }

    /// The loose file of `token`, while it holds: the connection is open,
    /// its holder holds, the token is in its time, and the file is the
    /// same, in the reach of the client and outside its worktrees. For an
    /// opened token, the file is the same entry of the file system, and the
    /// token takes the file as it is now. A token that does not hold goes.
    ///
    /// The check of the file runs with no lock held, so the state is read
    /// again after it, at a time no earlier than `now`: a close, an expiry,
    /// an eviction or a contraction during the check gives none.
    ///
    /// The caller MUST NOT hold the lifetime of its connection, because the
    /// check of the file can take long. It uses the file only inside that
    /// lifetime, because the cleanup of a connection runs after its end.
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
        let holder = &kept.holder;
        let found = if holder.holds(engine) {
            crate::connection::admitted(engine, holder.admission, || {
                let grant = Some(&*holder.grant);
                if kept.opened {
                    engine.loose_file_now(&kept.file, &holder.worktrees, grant)
                } else {
                    engine
                        .loose_file_holds(&kept.file, &holder.worktrees, grant)
                        .then(|| kept.file.clone())
                }
            })
        } else {
            None
        };
        let mut state = self.state(now.max(Instant::now()));
        let Some(file) = found else {
            state.kept.retain(|other| other.token != token);
            return None;
        };
        if state.closed || !holder.holds(engine) {
            return None;
        }
        let current = state.kept.iter_mut().find(|other| other.token == token)?;
        if current.opened {
            current.file = file.clone();
        }
        Some(file)
    }

    /// Keeps the token of a loose file that holds for a tab: it then has no
    /// time, and ends only at [`LooseFiles::end`], with a new file at its
    /// path, and with the connection. A new opened token past
    /// [`OPEN_LIMIT`] ends the oldest opened one.
    ///
    /// The open of a token checks its file as [`LooseFiles::file`] does, so
    /// a token whose file changed since the link opens nothing.
    pub(crate) fn open(&self, token: &str, engine: &Engine, now: Instant) -> Option<LooseFile> {
        let file = self.file(token, engine, now)?;
        let mut state = self.state(now.max(Instant::now()));
        let index = state.kept.iter().position(|kept| kept.token == token)?;
        if !state.kept[index].opened {
            let mut kept = state.kept.remove(index)?;
            kept.opened = true;
            make_room(&mut state.kept, true, OPEN_LIMIT);
            state.kept.push_back(kept);
        }
        Some(file)
    }

    /// Keeps a new file that the engine made for a tab
    /// (`file.createLoose`) with a new token, as [`LooseFiles::open`] keeps
    /// one: it has no time, and a new opened token past [`OPEN_LIMIT`] ends
    /// the oldest opened one. None after the end of the connection.
    pub(crate) fn keep_created(
        &self,
        file: LooseFile,
        holder: Holder,
        now: Instant,
    ) -> Option<String> {
        let mut state = self.state(now);
        if state.closed {
            return None;
        }
        let token = uuid::Uuid::new_v4().simple().to_string();
        make_room(&mut state.kept, true, OPEN_LIMIT);
        state.kept.push_back(Kept {
            token: token.clone(),
            at: now,
            file,
            holder,
            opened: true,
        });
        Some(token)
    }

    /// The loose file of a token that a tab keeps ([`LooseFiles::open`]),
    /// while it holds, as [`LooseFiles::file`] gives it; none for each other
    /// token.
    pub(crate) fn opened(&self, token: &str, engine: &Engine, now: Instant) -> Option<LooseFile> {
        let opened = self
            .state(now)
            .kept
            .iter()
            .any(|kept| kept.token == token && kept.opened);
        if opened {
            self.file(token, engine, now)
        } else {
            None
        }
    }

    /// Ends a token, opened or not. An unknown token changes nothing.
    pub(crate) fn end(&self, token: &str) {
        let mut state = locks::lock(&self.state);
        state.kept.retain(|kept| kept.token != token);
    }

    /// Ends each token, and each later one, at the end of the connection.
    pub(crate) fn close(&self) {
        let mut state = locks::lock(&self.state);
        state.closed = true;
        state.kept.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vvorkflow_protocol::{LocateBase, LocateEntry};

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

    fn token(located: &Place) -> String {
        match located {
            Place::Loose { token, name } => {
                assert_eq!(name, "notes.md");
                token.clone()
            }
            other => panic!("{other:?}"),
        }
    }

    /// The grant of a test device, which can change.
    struct Device {
        terminal: bool,
        changed: std::sync::atomic::AtomicBool,
    }

    impl Device {
        fn new(terminal: bool) -> Arc<Device> {
            Arc::new(Device {
                terminal,
                changed: false.into(),
            })
        }
    }

    impl Grant for Device {
        fn terminal(&self) -> bool {
            self.terminal
        }

        fn holds(&self) -> bool {
            !self.changed.load(std::sync::atomic::Ordering::SeqCst)
        }
    }

    /// The holder of a client with no worktree: the local app, or a remote
    /// device with no terminal.
    fn holder(admission: Option<Admission>) -> Holder {
        Holder {
            admission,
            grant: Device::new(false),
            worktrees: Vec::new(),
        }
    }

    /// Locates `path` for the client of `holder`.
    fn locate(engine: &Engine, path: &str, holder: &Holder) -> Location {
        let request = LocateEntry {
            base: LocateBase::Terminal {
                reported: None,
                session: None,
                started: None,
            },
            paths: vec![path.to_owned()],
            worktrees: holder.worktrees.clone(),
            outside: true,
        };
        let found = crate::connection::admitted(engine, holder.admission, || {
            engine.locate_entries(&request, Some(&*holder.grant))
        });
        found.unwrap().remove(0)
    }

    /// The answer of a location of `path` now for the client of `holder`.
    fn answer(
        files: &LooseFiles,
        engine: &Engine,
        path: &str,
        holder: Holder,
        now: Instant,
    ) -> Place {
        let location = locate(engine, path, &holder);
        let issue = Issue {
            engine,
            holder,
            now,
        };
        files.answer(location, &issue)
    }

    /// The answer of a local location of `path` now.
    fn local(files: &LooseFiles, engine: &Engine, path: &str, now: Instant) -> Place {
        answer(files, engine, path, holder(None), now)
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

    /// A token that a tab opens has no time and is not one of the located
    /// tokens; it follows a change of the bytes of its file, reads and
    /// writes its text, and ends with a new file at its path.
    #[test]
    fn an_opened_token_follows_its_file_until_another_file_takes_its_path() {
        let (_base, engine, path) = place();
        let files = LooseFiles::default();
        let now = Instant::now();
        let first = token(&local(&files, &engine, &path, now));
        // Only an opened token reads and writes text.
        assert!(files.opened(&first, &engine, now).is_none());
        assert!(files.open(&first, &engine, now).is_some());
        for _ in 0..LOOSE_LIMIT {
            local(&files, &engine, &path, now);
        }
        let later = now + LOOSE_TIME * 3;
        let file = files.opened(&first, &engine, later).unwrap();
        let read = engine.read_loose(&file).unwrap();
        assert_eq!(read.text, "# notes\n");

        let written = engine
            .write_loose(&file, "# notes, saved\n", &read.version)
            .unwrap();
        // The write changed the bytes: the token takes the file as it is now.
        let file = files.opened(&first, &engine, later).unwrap();
        let read = engine.read_loose(&file).unwrap();
        assert_eq!(
            (read.text.as_str(), read.version.as_str()),
            ("# notes, saved\n", written.version.as_str())
        );
        let stale = engine.write_loose(&file, "lost\n", "0".repeat(64).as_str());
        assert_eq!(
            stale.unwrap_err().code,
            vvorkflow_protocol::ErrorCode::Conflict
        );

        // Another program changes the bytes, and the token stays.
        std::thread::sleep(Duration::from_millis(20));
        std::fs::write(&path, "# notes, outside\n").unwrap();
        let file = files.opened(&first, &engine, later).unwrap();
        assert_eq!(engine.read_loose(&file).unwrap().text, "# notes, outside\n");

        // A new file at the path ends the token, also when it comes back.
        let moved = format!("{path}.old");
        std::fs::rename(&path, &moved).unwrap();
        std::fs::write(&path, "# another file\n").unwrap();
        assert!(files.opened(&first, &engine, later).is_none());
        std::fs::remove_file(&path).unwrap();
        std::fs::rename(&moved, &path).unwrap();
        assert!(files.opened(&first, &engine, later).is_none());
    }

    #[test]
    fn a_closed_token_and_the_oldest_opened_token_past_the_limit_end() {
        let (_base, engine, path) = place();
        let files = LooseFiles::default();
        let now = Instant::now();
        let tokens: Vec<String> = (0..=OPEN_LIMIT)
            .map(|_| {
                let opened = token(&local(&files, &engine, &path, now));
                assert!(files.open(&opened, &engine, now).is_some());
                opened
            })
            .collect();
        assert!(files.opened(&tokens[0], &engine, now).is_none());
        assert!(files.opened(&tokens[1], &engine, now).is_some());
        files.end(&tokens[1]);
        assert!(files.opened(&tokens[1], &engine, now).is_none());
        assert!(files.file(&tokens[1], &engine, now).is_none());
        // A token whose file changed since the link opens nothing.
        let late = token(&local(&files, &engine, &path, now));
        std::thread::sleep(Duration::from_millis(20));
        std::fs::write(&path, "# notes, changed\n").unwrap();
        assert!(files.open(&late, &engine, now).is_none());
        files.close();
        assert!(files.opened(&tokens[OPEN_LIMIT], &engine, now).is_none());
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
        let remote = holder(Some(engine.admission()));
        let located = answer(&files, &engine, &path, remote, Instant::now());
        assert_eq!(located, Place::None);
    }

    /// A token of a device that may run terminals holds only while the grant
    /// of the device does, also when the grant changes after the lookup.
    #[test]
    fn a_token_ends_with_a_change_of_the_grant_of_its_device() {
        let (_base, engine, path) = place();
        let files = LooseFiles::default();
        let now = Instant::now();
        let device = Device::new(true);
        let remote = Holder {
            grant: device.clone(),
            ..holder(Some(engine.admission()))
        };
        let opened = token(&answer(&files, &engine, &path, remote.clone(), now));
        assert!(files.open(&opened, &engine, now).is_some());
        let located = token(&answer(&files, &engine, &path, remote.clone(), now));
        let late = locate(&engine, &path, &remote);

        device
            .changed
            .store(true, std::sync::atomic::Ordering::SeqCst);
        assert!(files.opened(&opened, &engine, now).is_none());
        assert!(files.file(&located, &engine, now).is_none());
        let issue = Issue {
            engine: &engine,
            holder: remote,
            now,
        };
        assert_eq!(files.answer(late, &issue), Place::None);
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
                picked_folder_version: None,
            })
            .unwrap();
        let files = LooseFiles::default();
        let now = Instant::now();
        let remote = holder(Some(engine.admission()));
        let first = token(&answer(&files, &engine, &path, remote.clone(), now));
        assert!(files.file(&first, &engine, now).is_some());
        engine
            .forget_workspace(vvorkflow_protocol::ForgetWorkspace { key: shared.key })
            .unwrap();
        assert!(files.file(&first, &engine, now).is_none());
        // A location that a contraction came after gets no token.
        let location = locate(&engine, &path, &holder(None));
        assert!(matches!(location, Location::Loose(_)));
        let late = Issue {
            engine: &engine,
            holder: remote,
            now,
        };
        assert_eq!(files.answer(location, &late), Place::None);

        let local_token = token(&local(&files, &engine, &path, now));
        files.close();
        assert!(files.file(&local_token, &engine, now).is_none());
        assert_eq!(local(&files, &engine, &path, now), Place::None);
    }

    /// Local volumes that stop the next check of an open entry until the
    /// test lets it go on.
    struct Gate {
        armed: std::sync::atomic::AtomicBool,
        reached: std::sync::Barrier,
    }

    impl vvorkflow_engine::Volumes for Gate {
        fn local(&self, _path: &vvorkflow_engine::RealPath) -> bool {
            true
        }

        fn local_handle(&self, _handle: vvorkflow_engine::Handle<'_>) -> bool {
            if self.armed.swap(false, std::sync::atomic::Ordering::SeqCst) {
                self.reached.wait();
                self.reached.wait();
            }
            true
        }
    }

    /// A close of the connection while a use of a token checks its file,
    /// with no lock held, gives no file.
    #[test]
    fn a_close_during_the_check_of_a_token_gives_no_file() {
        let (_base, engine, path) = place();
        let outside = std::path::Path::new(&path).parent().unwrap().to_owned();
        engine
            .open_workspace(vvorkflow_protocol::OpenWorkspace {
                approve: Some(true),
                watch: None,
                path: outside.to_str().unwrap().to_owned(),
                picked_folder_version: None,
            })
            .unwrap();
        let gate = std::sync::Arc::new(Gate {
            armed: std::sync::atomic::AtomicBool::new(false),
            reached: std::sync::Barrier::new(2),
        });
        engine.set_volumes(gate.clone());
        let files = LooseFiles::default();
        let now = Instant::now();
        let remote = holder(Some(engine.admission()));
        let token = token(&answer(&files, &engine, &path, remote, now));
        assert!(files.file(&token, &engine, now).is_some());

        gate.armed.store(true, std::sync::atomic::Ordering::SeqCst);
        std::thread::scope(|scope| {
            let using = scope.spawn(|| files.file(&token, &engine, now));
            gate.reached.wait();
            files.close();
            gate.reached.wait();
            assert!(using.join().unwrap().is_none());
        });
    }
}
