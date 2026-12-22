//! A hold changes notifications only. Delivery, inbox reads, acknowledgments
//! and the history continue while the harness waits for a person.
use super::*;

pub(super) const QUEUE: &str = "codex-queue";

#[derive(Serialize, Deserialize, Clone, Copy)]
pub(super) enum Kind {
    Question,
    Permission,
    Elicitation,
    UserInput,
}

#[derive(Serialize, Deserialize)]
pub(super) enum Action {
    Enter { id: String, kind: Kind },
    Leave { id: String },
    ClearAll,
}

impl Mail {
    pub(super) fn hold(
        &self,
        agent: Agent,
        native: Uuid,
        key: Uuid,
        action: Action,
    ) -> Result<Answer, &'static str> {
        let mut members = self.members();
        if self.frozen() {
            return Err(handover::BUSY);
        }
        let run = members
            .values_mut()
            .find(|m| m.agent == agent && m.binding == (key, native))
            .ok_or("No registration for this hold.")?;
        run.hold(action)
    }
}

impl Member {
    fn hold(&mut self, action: Action) -> Result<Answer, &'static str> {
        let before = !self.holds.is_empty();
        match action {
            Action::Enter { id, kind } => {
                if id.is_empty() || id.len() > 256 {
                    return Err("Invalid hold ID.");
                }
                if self.holds.len() >= 128 && !self.holds.contains_key(&id) {
                    return Err("Too many pending questions.");
                }
                self.holds.insert(id, kind);
            }
            Action::Leave { id } => {
                self.holds.remove(&id);
            }
            Action::ClearAll => self.holds.clear(),
        }
        let held = !self.holds.is_empty();
        if before != held {
            let mut wait = None;
            self.signal.send_modify(|s| {
                s.held = held;
                if s.batch.is_some() {
                    if held && s.thread.is_some() && !s.via_hook {
                        // Let the owner withdraw its own queue entry before
                        // the hook permits the harness to display a prompt.
                        wait = s.wait_for_owner();
                    } else if !held && !s.via_hook {
                        s.via_hook = self.turn.notify();
                    }
                }
            });
            if let Some(rx) = wait {
                return Ok(Answer::Drained(rx, Value::Null));
            }
        }
        Ok(Answer::Once(Value::Null))
    }
}
