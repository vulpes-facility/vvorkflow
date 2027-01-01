//! The base engine's local display values. Only the app core knows the
//! catalog, holds credentials and asks the other engines for these values.

use vvorkflow_protocol::{
    AgentUsage, DisplayEntry, DisplayScope, DisplaySlice, DisplaySnapshot, DisplayVersion,
    DisplayView, EngineError, InvalidateDisplay, MAX_DISPLAY_BOOTSTRAP, MAX_DISPLAY_PEERS,
    MAX_RECENT, PublishDisplay, ReadDisplay, Response,
};

// Keep entries in their exact wire size. Leave room for the version, envelope,
// commas, the index and its copies of the bounded source names.
const BUDGET: usize = 32 * 1024 * 1024;
const SPACE: usize = BUDGET - 256 * 1024;
const MAX_ENTRY: usize = 1024 * 1024;
const MAX_SOURCE: usize = 128;
// Rows, reachability, facts and profile names per engine, plus local
// sharing, access and inventory.
const SLOTS: usize = (MAX_DISPLAY_PEERS + 1) * 4 + 3;

struct Slot {
    source: Option<Box<str>>,
    kind: Kind,
    revision: u64,
    bytes: Box<[u8]>,
}

// Select entries from metadata before allocating any decoded values.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Workspaces,
    Reachability,
    Facts,
    Profiles,
    Access,
    Sharing,
    Inventory,
}

impl Kind {
    fn of(value: &DisplaySlice) -> Self {
        match value {
            DisplaySlice::Workspaces(_) => Self::Workspaces,
            DisplaySlice::Reachability(_) => Self::Reachability,
            DisplaySlice::Facts(_) => Self::Facts,
            DisplaySlice::Profiles(_) => Self::Profiles,
            DisplaySlice::Access(_) => Self::Access,
            DisplaySlice::Sharing(_) => Self::Sharing,
            DisplaySlice::Inventory(_) => Self::Inventory,
        }
    }
}

impl Slot {
    fn shown(&self, view: &DisplayView) -> bool {
        match view {
            DisplayView::Version => false,
            DisplayView::Engines => {
                matches!(self.kind, Kind::Access | Kind::Facts | Kind::Reachability)
            }
            DisplayView::Workspaces => matches!(self.kind, Kind::Workspaces | Kind::Sharing),
            DisplayView::Window {
                current,
                sharing,
                inventory,
            } => match self.kind {
                Kind::Workspaces => true,
                Kind::Sharing => *sharing,
                Kind::Inventory => *inventory && current.is_none(),
                Kind::Access => false,
                Kind::Facts | Kind::Reachability | Kind::Profiles => {
                    self.source.as_deref() == current.as_deref()
                }
            },
        }
    }

    fn entry(&self) -> DisplayEntry {
        DisplayEntry {
            engine: self.source.as_deref().map(str::to_owned),
            revision: self.revision,
            value: serde_json::from_slice(&self.bytes)
                .expect("the store wrote a typed display value"),
        }
    }

    fn encode(entry: DisplayEntry) -> Result<Self, EngineError> {
        let bytes = serde_json::to_vec(&entry.value).expect("a display entry serializes");
        if bytes.len() > MAX_ENTRY {
            return Err(full());
        }
        Ok(Self {
            source: entry.engine.map(String::into_boxed_str),
            kind: Kind::of(&entry.value),
            revision: entry.revision,
            bytes: bytes.into_boxed_slice(),
        })
    }
}

pub(crate) struct Store {
    version: DisplayVersion,
    /// No read started before a removal may put a removed value back.
    floor: u64,
    slots: Vec<Slot>,
}

impl Default for Store {
    fn default() -> Self {
        Self {
            version: DisplayVersion {
                epoch: uuid::Uuid::new_v4().simple().to_string(),
                revision: 0,
            },
            floor: 0,
            slots: Vec::new(),
        }
    }
}

fn invalid() -> EngineError {
    EngineError::invalid("Invalid display scope or value.")
}

fn full() -> EngineError {
    EngineError::too_large("The display value exceeds the limit.")
}

fn conflict() -> EngineError {
    EngineError::conflict("The display values changed. Read them again.")
}

fn valid_source(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_SOURCE
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn check_rows<T>(rows: &[T], key: impl Fn(&T) -> &str) -> Result<(), EngineError> {
    if rows.len() > MAX_RECENT {
        return Err(full());
    }
    for (index, row) in rows.iter().enumerate() {
        if key(row).is_empty() || rows[..index].iter().any(|prior| key(prior) == key(row)) {
            return Err(invalid());
        }
    }
    Ok(())
}

/// A request of the display values.
pub(crate) enum DisplayRequest {
    Read(ReadDisplay),
    Publish(PublishDisplay),
    Invalidate(InvalidateDisplay),
}

impl Store {
    pub(crate) fn request(
        &mut self,
        request: DisplayRequest,
        reports: impl FnOnce() -> Vec<AgentUsage>,
    ) -> Result<Response, EngineError> {
        match request {
            DisplayRequest::Read(read) => self.snapshot(read, reports).map(Response::Display),
            DisplayRequest::Publish(write) => self.publish(write).map(Response::DisplayVersion),
            DisplayRequest::Invalidate(drop) => self.invalidate(drop).map(Response::DisplayVersion),
        }
    }

    fn snapshot(
        &self,
        read: ReadDisplay,
        reports: impl FnOnce() -> Vec<AgentUsage>,
    ) -> Result<DisplaySnapshot, EngineError> {
        if read.sources.len() > MAX_DISPLAY_PEERS {
            return Err(full());
        }
        if !read.sources.iter().all(|s| valid_source(s)) {
            return Err(invalid());
        }
        let mut slots: Vec<_> = self
            .slots
            .iter()
            .filter(|slot| {
                slot.source
                    .as_ref()
                    .is_none_or(|source| read.sources.iter().any(|s| s == source.as_ref()))
            })
            .collect();
        // Only a local window may use this engine's last reports. Reserve
        // their exact size before choosing entries. Never store the reports.
        let mut usage = Vec::new();
        if let Some(view) = &read.view {
            slots.retain(|slot| slot.shown(view));
            // Prefer the small answers. The epoch is 32 ASCII bytes and
            // each source is at most 128 unescaped bytes. Reserve room
            // for both JSON envelopes, revisions and separators.
            slots.sort_by_key(|slot| slot.bytes.len());
            let mut remaining = MAX_DISPLAY_BOOTSTRAP - 128;
            if matches!(view, DisplayView::Window { current: None, .. }) {
                usage = reports();
                let size = serde_json::to_vec(&usage)
                    .expect("usage reports serialize")
                    .len();
                remaining = remaining.checked_sub(size + 9).ok_or_else(full)?;
            }
            slots.retain(|slot| {
                let size = slot.bytes.len() + MAX_SOURCE + 64;
                if size > remaining {
                    return false;
                }
                remaining -= size;
                true
            });
        }
        Ok(DisplaySnapshot {
            version: self.version.clone(),
            entries: slots.into_iter().map(Slot::entry).collect(),
            usage,
        })
    }

    fn publish(&mut self, write: PublishDisplay) -> Result<DisplayVersion, EngineError> {
        let source = write.engine.as_deref();
        if source.is_some_and(|s| !valid_source(s)) {
            return Err(invalid());
        }
        match &write.value {
            DisplaySlice::Sharing(_) | DisplaySlice::Inventory(_) | DisplaySlice::Access(_)
                if source.is_some() =>
            {
                return Err(invalid());
            }
            DisplaySlice::Profiles(rows) if rows.len() > 256 => return Err(full()),
            // The engine supplies the last readings only on the way out.
            DisplaySlice::Inventory(inventory)
                if inventory
                    .programs
                    .iter()
                    .any(|program| program.usage.is_some()) =>
            {
                return Err(invalid());
            }
            DisplaySlice::Inventory(inventory)
                if inventory.files.len() > 4096
                    || inventory.plugins.len() > 64
                    || inventory.programs.len() > 64 =>
            {
                return Err(full());
            }
            DisplaySlice::Workspaces(rows) => {
                check_rows(rows, |row| &row.key)?;
                if source.is_some() && rows.iter().any(|row| row.drafts.is_some()) {
                    return Err(invalid());
                }
            }
            DisplaySlice::Sharing(rows) => check_rows(rows, |row| &row.key)?,
            _ => {}
        }
        let prior = self.slots.iter().position(|slot| {
            slot.source.as_deref() == source && slot.kind == Kind::of(&write.value)
        });
        // Different sections from a parallel refresh share a starting revision.
        if write.at.epoch != self.version.epoch
            || write.at.revision < self.floor
            || write.at.revision > self.version.revision
            || prior.is_some_and(|i| self.slots[i].revision > write.at.revision)
        {
            return Err(conflict());
        }
        if source.is_some() {
            let peers: std::collections::HashSet<_> = self
                .slots
                .iter()
                .filter_map(|slot| slot.source.as_deref())
                .chain(source)
                .collect();
            if peers.len() > MAX_DISPLAY_PEERS {
                return Err(full());
            }
        }
        let revision = self.version.revision + 1;
        let slot = Slot::encode(DisplayEntry {
            engine: write.engine,
            revision,
            value: write.value,
        })?;
        let used: usize = self.slots.iter().map(|s| s.bytes.len()).sum();
        if used - prior.map_or(0, |i| self.slots[i].bytes.len()) + slot.bytes.len() > SPACE {
            return Err(full());
        }
        if let Some(index) = prior {
            self.slots[index] = slot;
        } else {
            if self.slots.len() >= SLOTS {
                return Err(full());
            }
            self.slots.push(slot);
        }
        self.version.revision = revision;
        Ok(self.version.clone())
    }

    fn invalidate(&mut self, drop: InvalidateDisplay) -> Result<DisplayVersion, EngineError> {
        if drop.at != self.version {
            return Err(conflict());
        }
        let revision = self.version.revision + 1;
        match &drop.scope {
            DisplayScope::Engine { engine } | DisplayScope::Workspace { engine, .. }
                if engine.as_deref().is_some_and(|s| !valid_source(s)) =>
            {
                return Err(invalid());
            }
            DisplayScope::Workspace { key, .. } if key.is_empty() => return Err(invalid()),
            _ => {}
        }
        match drop.scope {
            DisplayScope::Sharing => self.slots.retain(|s| s.kind != Kind::Sharing),
            DisplayScope::Peers => self.slots.retain(|s| s.source.is_none()),
            DisplayScope::Engine { engine } => {
                self.slots
                    .retain(|s| s.source.as_deref() != engine.as_deref());
            }
            DisplayScope::Workspace { engine, key } => {
                for slot in &mut self.slots {
                    if slot.source.as_deref() != engine.as_deref() {
                        continue;
                    }
                    let mut entry = slot.entry();
                    match &mut entry.value {
                        DisplaySlice::Workspaces(rows) => rows.retain(|r| r.key != key),
                        DisplaySlice::Sharing(rows) => rows.retain(|r| r.key != key),
                        _ => continue,
                    }
                    // Removing a row can only shrink the encoded value.
                    slot.revision = revision;
                    slot.bytes = serde_json::to_vec(&entry.value).unwrap().into_boxed_slice();
                }
            }
        }
        self.version.revision = revision;
        self.floor = revision;
        Ok(self.version.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vvorkflow_protocol::ErrorCode;
    use vvorkflow_protocol::{DisplayShare, DisplayShareStatus, DisplayWorkspace, Reachability};

    fn write(at: &DisplayVersion, source: Option<&str>, value: DisplaySlice) -> PublishDisplay {
        PublishDisplay {
            at: at.clone(),
            engine: source.map(str::to_owned),
            value,
        }
    }

    fn row(key: &str) -> DisplayWorkspace {
        DisplayWorkspace {
            key: key.into(),
            name: key.into(),
            file: None,
            terminals: None,
            drafts: None,
        }
    }

    fn snapshot(store: &Store, names: &[&str]) -> DisplaySnapshot {
        store
            .snapshot(
                ReadDisplay {
                    sources: names.iter().map(|s| s.to_string()).collect(),
                    view: None,
                },
                Vec::new,
            )
            .unwrap()
    }

    #[test]
    fn only_a_local_window_gets_readings_and_cannot_publish_them() {
        use vvorkflow_protocol::{AgentProgram, Allowance, DisplayInventory, MailAgent};
        let mut store = Store::default();
        let last = AgentUsage {
            agent: MailAgent::Claude,
            updated_at: Some(123),
            windows: vec![Allowance {
                group: None,
                period: "5h".into(),
                remaining_bps: 0,
                resets_at: None,
            }],
            details: None,
            stale: true,
        };
        let view = |current| ReadDisplay {
            view: Some(DisplayView::Window {
                current,
                sharing: false,
                inventory: false,
            }),
            sources: vec![],
        };
        let local = store.snapshot(view(None), || vec![last.clone()]).unwrap();
        assert_eq!(local.usage, std::slice::from_ref(&last));
        assert!(local.entries.is_empty());
        let inventory = DisplaySlice::Inventory(DisplayInventory {
            programs: vec![AgentProgram {
                command: "claude".into(),
                path: None,
                usage: Some(last),
            }],
            files: vec![],
            plugins: vec![],
        });
        assert!(
            store
                .publish(write(&local.version, None, inventory))
                .is_err()
        );
        assert!(snapshot(&store, &[]).usage.is_empty());
        let remote = store
            .snapshot(view(Some("peer".into())), || {
                panic!("local usage for a peer")
            })
            .unwrap();
        assert!(remote.usage.is_empty());
    }

    #[test]
    fn profiles_follow_their_engine_and_local_inventory_and_access_never_follow_a_peer() {
        use vvorkflow_protocol::{DisplayAccess, DisplayInventory, DisplayProfile};
        let mut store = Store::default();
        let start = snapshot(&store, &[]).version;
        let peer = Some("peer");
        let access = DisplaySlice::Access(DisplayAccess {
            managed: true,
            enabled: false,
            peers: true,
        });
        let inventory = DisplaySlice::Inventory(DisplayInventory {
            programs: vec![],
            files: vec!["AGENTS.md".into()],
            plugins: vec![],
        });
        for value in [access, inventory] {
            assert!(store.publish(write(&start, peer, value.clone())).is_err());
            store.publish(write(&start, None, value)).unwrap();
        }
        let profiles = DisplaySlice::Profiles(vec![DisplayProfile {
            name: "sh".into(),
            default: true,
        }]);
        store
            .publish(write(&start, peer, profiles.clone()))
            .unwrap();
        assert_eq!(snapshot(&store, &[]).entries.len(), 2);
        let saved = snapshot(&store, &["peer"]);
        assert!(saved.entries.iter().any(|e| e.value == profiles));
        store
            .invalidate(InvalidateDisplay {
                at: saved.version,
                scope: DisplayScope::Peers,
            })
            .unwrap();
        assert_eq!(snapshot(&store, &["peer"]).entries.len(), 2);
        assert!(store.publish(write(&start, peer, profiles)).is_err());
    }

    #[test]
    fn offline_keeps_the_last_success_and_an_empty_list_is_an_answer() {
        let mut store = Store::default();
        let start = snapshot(&store, &[]).version;
        let peer = Some("saved");
        let list = DisplaySlice::Workspaces(vec![row("docs")]);
        let first = store.publish(write(&start, peer, list.clone())).unwrap();
        let offline = DisplaySlice::Reachability(Reachability::Offline);
        store.publish(write(&start, peer, offline.clone())).unwrap();
        assert!(snapshot(&store, &[]).entries.is_empty());
        let shown = snapshot(&store, &["saved"]);
        assert_eq!(shown.entries[0].value, list);
        assert_eq!(shown.entries[1].value, offline);
        assert_eq!(shown.entries[0].revision, first.revision);
        let empty = DisplaySlice::Workspaces(vec![]);
        store.publish(write(&first, peer, empty.clone())).unwrap();
        assert_eq!(
            store.publish(write(&first, peer, list)).unwrap_err().code,
            ErrorCode::Conflict
        );
        assert_eq!(snapshot(&store, &["saved"]).entries[0].value, empty);
        assert_eq!(
            Store::default()
                .publish(write(&start, peer, offline))
                .unwrap_err()
                .code,
            ErrorCode::Conflict
        );
    }

    #[test]
    fn removals_cover_sharing_and_fence_even_a_first_read_still_on_its_way() {
        let mut store = Store::default();
        let start = store.version.clone();
        let list = DisplaySlice::Workspaces(vec![row("same"), row("keep")]);
        store.publish(write(&start, None, list.clone())).unwrap();
        store
            .publish(write(
                &start,
                None,
                DisplaySlice::Sharing(vec![DisplayShare {
                    key: "same".into(),
                    name: "same".into(),
                    file: None,
                    status: DisplayShareStatus::Shared,
                }]),
            ))
            .unwrap();
        let at = store
            .publish(write(&start, Some("a"), list.clone()))
            .unwrap();
        let next = store
            .invalidate(InvalidateDisplay {
                at,
                scope: DisplayScope::Workspace {
                    engine: None,
                    key: "same".into(),
                },
            })
            .unwrap();
        let shown = snapshot(&store, &["a"]);
        assert_eq!(
            shown.entries[0].value,
            DisplaySlice::Workspaces(vec![row("keep")])
        );
        assert_eq!(shown.entries[1].value, DisplaySlice::Sharing(vec![]));
        assert_eq!(shown.entries[2].value, list);
        assert_eq!(
            store
                .invalidate(InvalidateDisplay {
                    at: start.clone(),
                    scope: DisplayScope::Peers
                })
                .unwrap_err()
                .code,
            ErrorCode::Conflict
        );
        let after = store
            .invalidate(InvalidateDisplay {
                at: next.clone(),
                scope: DisplayScope::Engine {
                    engine: Some("b".into()),
                },
            })
            .unwrap();
        assert_eq!(
            store
                .publish(write(&next, Some("b"), list.clone()))
                .unwrap_err()
                .code,
            ErrorCode::Conflict
        );
        store
            .invalidate(InvalidateDisplay {
                at: after,
                scope: DisplayScope::Peers,
            })
            .unwrap();
        assert_eq!(snapshot(&store, &["a"]).entries.len(), 2);
    }

    #[test]
    fn a_broken_sharing_policy_discards_only_the_sharing_summary() {
        let mut store = Store::default();
        let start = store.version.clone();
        let list = DisplaySlice::Workspaces(vec![row("keep")]);
        store.publish(write(&start, None, list.clone())).unwrap();
        let at = store
            .publish(write(&start, None, DisplaySlice::Sharing(vec![])))
            .unwrap();
        store
            .invalidate(InvalidateDisplay {
                at,
                scope: DisplayScope::Sharing,
            })
            .unwrap();
        let shown = snapshot(&store, &[]);
        assert_eq!(shown.entries.len(), 1);
        assert_eq!(shown.entries[0].value, list);
        assert_eq!(
            store
                .publish(write(&start, None, DisplaySlice::Sharing(vec![])))
                .unwrap_err()
                .code,
            ErrorCode::Conflict
        );
    }

    #[test]
    fn the_full_recent_list_fits_and_a_refusal_changes_nothing() {
        let mut store = Store::default();
        let start = store.version.clone();
        let peer = Some("saved");
        let mut rows: Vec<_> = (0..MAX_RECENT).map(|i| row(&i.to_string())).collect();
        store
            .publish(write(&start, peer, DisplaySlice::Workspaces(rows.clone())))
            .unwrap();
        let saved = snapshot(&store, &["saved"]);
        rows.push(row("extra"));
        for value in [
            DisplaySlice::Workspaces(rows),
            DisplaySlice::Sharing(vec![]),
            DisplaySlice::Workspaces(vec![row("a"), row("a")]),
            DisplaySlice::Workspaces(vec![row(&"x".repeat(MAX_ENTRY))]),
        ] {
            assert!(store.publish(write(&saved.version, peer, value)).is_err());
        }
        assert_eq!(snapshot(&store, &["saved"]), saved);
    }

    #[test]
    fn the_source_and_byte_limits_leave_room_for_the_envelope() {
        let mut store = Store::default();
        let start = store.version.clone();
        for i in 0..MAX_DISPLAY_PEERS {
            store
                .publish(write(
                    &start,
                    Some(&format!("s{i}")),
                    DisplaySlice::Workspaces(vec![]),
                ))
                .unwrap();
        }
        assert_eq!(
            store
                .publish(write(
                    &start,
                    Some("extra"),
                    DisplaySlice::Workspaces(vec![])
                ))
                .unwrap_err()
                .code,
            ErrorCode::TooLarge
        );
        store
            .publish(write(&start, None, DisplaySlice::Workspaces(vec![])))
            .unwrap();
        const {
            assert!(
                SLOTS.next_power_of_two() * (size_of::<Slot>() + MAX_SOURCE + 80)
                    + size_of::<Store>()
                    + 512
                    < BUDGET - SPACE
            );
        }
    }

    #[test]
    fn a_full_store_only_sends_the_visible_slices_that_fit() {
        use vvorkflow_protocol::DisplayProfile;
        let mut store = Store::default();
        let sources: Vec<_> = (0..64).map(|i| format!("peer{i}")).collect();
        let start = store.version.clone();
        let profiles = || {
            DisplaySlice::Profiles(vec![DisplayProfile {
                name: "x".repeat(1_040_000),
                default: true,
            }])
        };
        for id in &sources[..32] {
            store.publish(write(&start, Some(id), profiles())).unwrap();
        }
        assert_eq!(
            store
                .publish(write(&start, Some(&sources[32]), profiles()))
                .unwrap_err()
                .code,
            ErrorCode::TooLarge
        );
        let local = DisplaySlice::Workspaces(vec![row("local")]);
        store.publish(write(&start, None, local.clone())).unwrap();
        let view = |current| ReadDisplay {
            sources: sources.clone(),
            view: Some(DisplayView::Window {
                current,
                sharing: false,
                inventory: false,
            }),
        };
        let local_window = store.snapshot(view(None), Vec::new).unwrap();
        assert_eq!(local_window.entries.len(), 1);
        assert_eq!(local_window.entries[0].value, local);
        let active = Some(sources[2].clone());
        let remote = store
            .snapshot(view(active.clone()), || panic!("local usage for a peer"))
            .unwrap();
        assert_eq!(remote.entries.len(), 2);
        assert!(remote.entries.iter().any(|entry| entry.engine == active));
        assert!(serde_json::to_vec(&remote).unwrap().len() <= MAX_DISPLAY_BOOTSTRAP);
        let mut large = row("large");
        large.name = "z".repeat(9_000);
        store
            .publish(write(
                &remote.version,
                None,
                DisplaySlice::Workspaces(vec![large]),
            ))
            .unwrap();
        let bounded = store.snapshot(view(active), Vec::new).unwrap();
        assert_eq!(bounded.entries.len(), 1);
        assert!(serde_json::to_vec(&bounded).unwrap().len() <= MAX_DISPLAY_BOOTSTRAP);
        assert_eq!(snapshot(&store, &["peer2"]).entries.len(), 2);
        assert!(
            store
                .snapshot(
                    ReadDisplay {
                        sources,
                        view: Some(DisplayView::Version)
                    },
                    Vec::new
                )
                .unwrap()
                .entries
                .is_empty()
        );
    }

    #[test]
    fn a_full_store_keeps_prior_answers_and_can_still_remove_a_peer() {
        let mut store = Store::default();
        let start = store.version.clone();
        let big = || {
            let mut item = row("key");
            item.name = "x".repeat(MAX_ENTRY - 512);
            DisplaySlice::Workspaces(vec![item])
        };
        for i in 0..31 {
            store
                .publish(write(&start, Some(&format!("s{i}")), big()))
                .unwrap();
        }
        let at = store.version.clone();
        assert_eq!(
            store.publish(write(&at, None, big())).unwrap_err().code,
            ErrorCode::TooLarge
        );
        assert_eq!(store.version, at);
        assert_eq!(store.slots.len(), 31);
        let after = store
            .invalidate(InvalidateDisplay {
                at,
                scope: DisplayScope::Engine {
                    engine: Some("s0".into()),
                },
            })
            .unwrap();
        store.publish(write(&after, None, big())).unwrap();
        assert_eq!(store.slots.len(), 31);
    }
}
