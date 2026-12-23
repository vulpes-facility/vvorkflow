//! A Codex background hook can complete once. The registration socket
//! remains the fallback when no hook is waiting for this conversation.
use super::*;
use tokio::sync::oneshot;

#[derive(Serialize, Deserialize)]
pub(super) enum Event {
    Start,
    Rearm,
    Resume,
    Finish,
}

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Turn {
    active: Option<Uuid>,
    ended: Option<Uuid>,
    drained: bool,
    #[serde(skip)]
    waiter: Option<oneshot::Sender<()>>,
    unread: bool,
}

impl Turn {
    pub(super) fn notify(&mut self) -> bool {
        // Until the hook's recipient opens the inbox, one wake covers all
        // arrivals. After that read a new arrival needs its own fallback.
        if self.unread {
            return true;
        }
        // The next batch can arrive between the last ack and its asynchronous
        // PostToolUse hook. Keep it for that hook, or for Finish if the hook
        // never starts. No timer or second subscription is necessary.
        if self.drained && self.waiter.is_none() {
            self.unread = true;
            return true;
        }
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
        if self.frozen() {
            return Answer::Moving;
        }
        let Some(member) = members
            .values_mut()
            .find(|m| m.agent == Agent::Codex && m.binding == (key, native))
        else {
            return Answer::Once(Value::Null);
        };
        if matches!(event, Event::Start) {
            Signal::confirm(&member.signal);
        }
        let state = &mut member.turn;
        match event {
            Event::Resume if state.active != Some(turn) || state.unread || state.drained => {
                return Answer::Once(Value::Null);
            }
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
            Event::Start if state.unread => return Answer::Once(Value::Null),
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
        if state.unread && member.holds.is_empty() {
            let _ = tx.send(());
        } else {
            if state.unread {
                // A rearm can meet a hold after the preceding drain.
                // The last release must return this batch to the waiter.
                state.unread = false;
                member.signal.send_modify(|s| s.via_hook = false);
            }
            state.waiter = Some(tx);
        }
        Answer::Turn(rx)
    }
}
