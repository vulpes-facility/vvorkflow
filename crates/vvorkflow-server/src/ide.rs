//! The IDE events of the workbench (`ide.watch`,
//! `docs/architecture/protocol.md`): a file or a diff that an agent asks to
//! open (`ide.open`), and each new terminal session (`session.created`). A
//! connection that watches gets each event of its workspace, or of each
//! workspace, until it ends or watches again; `session.created` goes only to
//! a connection that also runs terminals.
pub(crate) mod commands;
pub(crate) mod spawn;

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::broadcast;
use vvorkflow_protocol::{Event, IdeOpen, SessionInfo};

/// The events that wait for a slow connection. A connection that falls
/// further behind misses the oldest ones, and reads the sessions again.
const BACKLOG: usize = 256;

/// One IDE event, with the workspace that it belongs to.
#[derive(Clone, Debug)]
pub(crate) struct IdeEvent {
    workspace: Option<String>,
    /// Only a connection that runs terminals gets it.
    terminal: bool,
    event: Event,
}

impl IdeEvent {
    pub(crate) fn open(open: IdeOpen) -> Self {
        Self {
            workspace: Some(open.workspace.clone()),
            terminal: false,
            event: Event::IdeOpen(open),
        }
    }

    pub(crate) fn session_created(info: SessionInfo) -> Self {
        Self {
            workspace: info.workspace.clone(),
            terminal: true,
            event: Event::SessionCreated(info),
        }
    }
}

/// What one connection watches: one workspace or each one, and whether it
/// may see terminals.
#[derive(Clone, Debug)]
pub(crate) struct IdeScope {
    pub workspace: Option<String>,
    pub terminal: bool,
}

impl IdeScope {
    /// The event for this connection, if it may get it.
    pub(crate) fn admit(&self, event: &IdeEvent) -> Option<Event> {
        let workspace = self.workspace.is_none() || self.workspace == event.workspace;
        (workspace && (self.terminal || !event.terminal)).then(|| event.event.clone())
    }
}

/// The IDE events of the engine, for each connection that watches them, and
/// the scope of each watch.
pub(crate) struct Ide {
    events: broadcast::Sender<IdeEvent>,
    scopes: Mutex<HashMap<u64, IdeScope>>,
    next: AtomicU64,
}

impl Default for Ide {
    fn default() -> Self {
        Self {
            events: broadcast::channel(BACKLOG).0,
            scopes: Mutex::default(),
            next: AtomicU64::new(0),
        }
    }
}

/// The watch of one connection, which ends with it.
pub(crate) struct IdeWatch {
    events: broadcast::Receiver<IdeEvent>,
    scope: IdeScope,
    ide: Arc<Ide>,
    id: u64,
}

impl Drop for IdeWatch {
    fn drop(&mut self) {
        self.ide.scopes().remove(&self.id);
    }
}

impl Ide {
    fn scopes(&self) -> std::sync::MutexGuard<'_, HashMap<u64, IdeScope>> {
        self.scopes
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(crate) fn send(&self, event: IdeEvent) {
        // No connection watches: nobody misses it.
        let _ = self.events.send(event);
    }

    pub(crate) fn watch(self: &Arc<Self>, scope: IdeScope) -> IdeWatch {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        self.scopes().insert(id, scope.clone());
        IdeWatch {
            events: self.events.subscribe(),
            scope,
            ide: Arc::clone(self),
            id,
        }
    }

    /// Whether a connection watches the files that agents open in the
    /// workspace `key`.
    pub(crate) fn watched(&self, key: &str) -> bool {
        self.scopes()
            .values()
            .any(|scope| scope.workspace.as_deref().is_none_or(|w| w == key))
    }
}

/// The next event of a watch, or never without one. A watch that fell
/// behind skips the events that it missed.
pub(crate) async fn next(watch: &mut Option<IdeWatch>) -> Option<Event> {
    let Some(IdeWatch { events, scope, .. }) = watch else {
        return std::future::pending().await;
    };
    loop {
        match events.recv().await {
            Ok(event) => {
                if let Some(event) = scope.admit(&event) {
                    return Some(event);
                }
            }
            Err(broadcast::error::RecvError::Lagged(_)) => {}
            Err(broadcast::error::RecvError::Closed) => return None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vvorkflow_protocol::IdeOpenKind;

    fn session(workspace: Option<&str>) -> IdeEvent {
        IdeEvent::session_created(SessionInfo {
            id: "s".into(),
            title: "pwsh".into(),
            folder: "/r".into(),
            columns: 80,
            rows: 24,
            workspace: workspace.map(Into::into),
            launched: None,
        })
    }

    fn open(workspace: &str) -> IdeEvent {
        IdeEvent::open(IdeOpen {
            workspace: workspace.into(),
            worktree: "/r".into(),
            path: "a.rs".into(),
            kind: IdeOpenKind::File,
            line: Some(1),
            column: None,
            agent: None,
        })
    }

    #[test]
    fn a_watch_gets_the_events_of_its_workspace_and_terminals_only_with_the_grant() {
        let reader = IdeScope {
            workspace: Some("w".into()),
            terminal: false,
        };
        assert!(reader.admit(&open("w")).is_some());
        assert!(reader.admit(&open("x")).is_none());
        assert!(reader.admit(&session(Some("w"))).is_none());
        let workbench = IdeScope {
            workspace: Some("w".into()),
            terminal: true,
        };
        assert!(workbench.admit(&session(Some("w"))).is_some());
        assert!(workbench.admit(&session(None)).is_none());
        let each = IdeScope {
            workspace: None,
            terminal: true,
        };
        assert!(each.admit(&session(None)).is_some());
        assert!(each.admit(&open("x")).is_some());
    }

    #[tokio::test]
    async fn a_watch_gets_each_event_in_order_and_skips_what_it_missed() {
        let ide = Arc::new(Ide::default());
        assert!(!ide.watched("w"));
        let mut watch = Some(ide.watch(IdeScope {
            workspace: Some("w".into()),
            terminal: true,
        }));
        assert!(ide.watched("w") && !ide.watched("x"));
        ide.send(open("x"));
        ide.send(open("w"));
        ide.send(session(Some("w")));
        assert!(matches!(next(&mut watch).await, Some(Event::IdeOpen(_))));
        assert!(matches!(
            next(&mut watch).await,
            Some(Event::SessionCreated(_))
        ));
        for _ in 0..BACKLOG + 1 {
            ide.send(open("w"));
        }
        assert!(matches!(next(&mut watch).await, Some(Event::IdeOpen(_))));
        drop(watch);
        assert!(!ide.watched("w"));
        let mut none = None;
        let pending = tokio::time::timeout(std::time::Duration::from_millis(20), next(&mut none));
        assert!(pending.await.is_err());
    }
}
