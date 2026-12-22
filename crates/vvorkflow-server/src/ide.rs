//! The IDE events of the workbench (`ide.watch`,
//! `docs/architecture/protocol.md`): a file or a diff that an agent asks to
//! open (`ide.open`), and each new terminal session (`session.created`). A
//! connection that watches gets each event of its workspace, or of each
//! workspace, until it ends or watches again; `session.created` goes only to
//! a connection that also runs terminals.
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
    #[cfg_attr(
        not(test),
        expect(dead_code, reason = "the agent commands of `vv ide` send it")
    )]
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

/// The IDE events of the engine, for each connection that watches them.
pub(crate) struct Ide {
    events: broadcast::Sender<IdeEvent>,
}

impl Default for Ide {
    fn default() -> Self {
        Self {
            events: broadcast::channel(BACKLOG).0,
        }
    }
}

impl Ide {
    pub(crate) fn send(&self, event: IdeEvent) {
        // No connection watches: nobody misses it.
        let _ = self.events.send(event);
    }

    pub(crate) fn watch(&self) -> broadcast::Receiver<IdeEvent> {
        self.events.subscribe()
    }
}

/// The next event of a watch, or never without one. A watch that fell
/// behind skips the events that it missed.
pub(crate) async fn next(
    watch: &mut Option<(broadcast::Receiver<IdeEvent>, IdeScope)>,
) -> Option<Event> {
    let Some((events, scope)) = watch else {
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
        let ide = Ide::default();
        let mut watch = Some((
            ide.watch(),
            IdeScope {
                workspace: Some("w".into()),
                terminal: true,
            },
        ));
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
        let mut none = None;
        let pending = tokio::time::timeout(std::time::Duration::from_millis(20), next(&mut none));
        assert!(pending.await.is_err());
    }
}
