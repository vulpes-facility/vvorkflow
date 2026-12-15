//! A Codex background hook can complete once. The registration socket
//! remains the fallback when no hook is waiting for this conversation.
use super::*;
use tokio::sync::oneshot;

#[derive(Serialize, Deserialize)]
pub(super) enum Event {
    Start,
    Rearm,
    Finish,
}

#[derive(Default)]
pub(super) struct Turn {
    active: Option<Uuid>,
    ended: Option<Uuid>,
    drained: bool,
    waiter: Option<oneshot::Sender<()>>,
    unread: bool,
}

impl Turn {
    pub(super) fn notify(&mut self) -> bool {
        self.drained = false;
        self.unread = self.waiter.take().is_some_and(|tx| tx.send(()).is_ok());
        self.unread
    }

    pub(super) fn read(&mut self) {
        self.unread = false;
    }

    pub(super) fn drained(&mut self) {
        self.unread = false;
        self.drained = self.active.is_some();
    }

    fn finish(&mut self, signal: &watch::Sender<Signal>) {
        self.ended = self.active.take();
        self.drained = false;
        self.waiter = None;
        // The last model request can finish without another opportunity
        // to consume background context. Wake the idle thread once.
        if std::mem::take(&mut self.unread) {
            signal.send_modify(|s| s.via_hook = false);
        }
    }
}

impl Mail {
    pub(super) fn codex(&self, key: Uuid, native: Uuid, turn: Uuid, event: Event) -> Answer {
        let mut members = self.members();
        let Some(member) = members
            .values_mut()
            .find(|m| m.agent == Agent::Codex && m.binding == Some((key, native)))
        else {
            return Answer::Once(Value::Null);
        };
        let state = &mut member.turn;
        match event {
            Event::Finish => {
                if state.active == Some(turn) {
                    state.finish(&member.signal);
                } else if state.active.is_none() {
                    // Stop can win the race with an asynchronous prompt hook.
                    state.ended = Some(turn);
                }
                return Answer::Once(Value::Null);
            }
            Event::Start if state.ended == Some(turn) => return Answer::Once(Value::Null),
            Event::Start if state.active != Some(turn) => {
                if state.active.is_some() {
                    state.finish(&member.signal);
                }
                state.active = Some(turn);
            }
            // A shell's output alone cannot authorize a new subscription.
            Event::Rearm if state.active != Some(turn) || !state.drained => {
                return Answer::Once(Value::Null);
            }
            _ => {}
        }
        if state.waiter.as_ref().is_some_and(|tx| !tx.is_closed()) {
            return Answer::Once(Value::Null);
        }
        state.drained = false;
        let (tx, rx) = oneshot::channel();
        state.waiter = Some(tx);
        Answer::Turn(rx)
    }
}
