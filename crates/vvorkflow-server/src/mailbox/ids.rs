//! Only the local CLI accepts abbreviations. Receipts and peer requests use
//! complete UUIDs so a retry cannot silently switch to a different recipient.
use super::*;

pub(super) fn resolve(
    input: &str,
    candidates: impl IntoIterator<Item = Uuid>,
) -> Result<Uuid, &'static str> {
    let invalid = "Use a UUID or at least four hexadecimal digits of its prefix.";
    if !input.is_ascii() || !(4..=36).contains(&input.len()) {
        return Err(invalid);
    }
    let hyphenated = input.contains('-');
    for (i, c) in input.bytes().enumerate() {
        if hyphenated && matches!(i, 8 | 13 | 18 | 23) {
            if c != b'-' || i + 1 == input.len() {
                return Err(invalid);
            }
        } else if !c.is_ascii_hexdigit() {
            return Err(invalid);
        }
    }
    let prefix = input.replace('-', "").to_ascii_lowercase();
    if prefix.len() >= 32 {
        return Uuid::parse_str(&prefix).map_err(|_| invalid);
    }
    let mut matched = None;
    for id in candidates {
        let mut buf = Uuid::encode_buffer();
        if id.simple().encode_lower(&mut buf).starts_with(&prefix) {
            if matched.is_some_and(|other| id != other) {
                return Err("Ambiguous ID. Use a longer prefix or the full UUID.");
            }
            matched = Some(id);
        }
    }
    matched.ok_or("No matching ID. Check vv agent list or vv inbox.")
}

impl Member {
    pub(super) fn pending_ids(&self) -> impl Iterator<Item = Uuid> + '_ {
        self.pending
            .iter()
            .map(|m| m.id)
            .chain(self.changes.iter().map(|c| c.id))
            .chain(self.unavailable)
    }
}

impl Mail {
    // Resolve an address exactly once for a new send. Only the ephemeral
    // run travels as the delivery target, including on a retry or reply.
    pub(super) fn destination(
        &self,
        members: &HashMap<Uuid, Member>,
        address: Uuid,
    ) -> Result<Uuid, &'static str> {
        let mut found = None;
        let mut ambiguous = false;
        let mut visit = |id, agent| {
            if agent == address && found.replace(id).is_some_and(|other| other != id) {
                ambiguous = true;
            }
        };
        for (&id, member) in members {
            visit(id, member.address);
        }
        self.peers.each_membership(|id, agent, _| visit(id, agent));
        if ambiguous {
            return Err("Multiple active runs for this agent.");
        }
        found.ok_or("No such peer at this destination.")
    }

    pub(super) fn resolve_target(
        &self,
        members: &HashMap<Uuid, Member>,
        sender: Uuid,
        target: Target<String>,
        key: &str,
    ) -> Result<Target, &'static str> {
        let member = &members[&sender];
        // A reply can be retried even after the original was acknowledged.
        if let Some(receipt) = member.sent.get(key) {
            let (input, original) = match (&target, &receipt.target) {
                (Target::Agent(input), Target::Agent(id))
                | (Target::Reply(input), Target::Reply(id))
                | (Target::RoomReply(input), Target::RoomReply(id)) => (input, *id),
                _ => return Err("This key already names a different message."),
            };
            if resolve(input, [original])? != original {
                return Err("This key already names a different message.");
            }
            return Ok(receipt.target.clone());
        }
        match target {
            Target::Agent(input) => {
                let mut ids = members
                    .iter()
                    .filter(|(id, _)| **id != sender)
                    .map(|(_, m)| m.address)
                    .collect::<Vec<_>>();
                self.peers.each_membership(|_, id, _| ids.push(id));
                resolve(&input, ids).map(Target::Agent)
            }
            Target::Reply(input) => resolve(&input, member.pending_ids()).map(Target::Reply),
            Target::RoomReply(input) => {
                resolve(&input, member.pending_ids()).map(Target::RoomReply)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefixes_must_be_unique_and_at_least_four_digits() {
        let a = Uuid::parse_str("abcd1000-1234-4321-8765-000000000001").unwrap();
        let b = Uuid::parse_str("abcd2000-1234-4321-8765-000000000002").unwrap();
        for invalid in ["", "abc", "ab-cd", "gggg", "abcd", "acdb", "abcd1000-"] {
            assert!(resolve(invalid, [a, b]).is_err());
        }
        assert_eq!(resolve("ABCD", [a, a]), Ok(a));
        assert_eq!(resolve("abcd1", [a, b]), Ok(a));
        assert_eq!(resolve("abcd2000-12", [a, b]), Ok(b));
        assert_eq!(resolve(&b.to_string(), [a, b]), Ok(b));
    }
}
