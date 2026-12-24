//! Per-run notifications. Selectors expand immediately so one topic can
//! be removed after subscribing to its whole group.
use super::*;
use std::collections::BTreeSet;

const TOPICS: [&str; 7] = [
    "dm.received",
    "room.message",
    "room.join",
    "room.leave",
    "room.describe",
    "agent.online",
    "agent.offline",
];
fn selectors() -> impl Iterator<Item = &'static str> {
    TOPICS.into_iter().chain(["dm.*", "room.*", "agent.*"])
}

#[derive(Serialize, Deserialize)]
pub(super) struct Change {
    pub(super) id: Uuid,
    event: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) room: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    agent: Option<Uuid>,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Subscriptions {
    topics: BTreeSet<String>,
    agents: Option<Arc<BTreeSet<Uuid>>>,
    pub(super) rooms: Option<rooms::Roster>,
    // Public IDs seen in each joined room, and whether each one was remote.
    pub(super) known: HashMap<String, std::collections::BTreeMap<Uuid, bool>>,
}

impl Default for Subscriptions {
    fn default() -> Self {
        Self {
            topics: BTreeSet::from(["dm.received".into(), "room.message".into()]),
            agents: None,
            rooms: None,
            known: HashMap::new(),
        }
    }
}

impl Subscriptions {
    pub(super) fn list(&self) -> Value {
        let active: Vec<_> = TOPICS
            .into_iter()
            .filter(|name| self.contains(name))
            .collect();
        json!({"subscriptions": active})
    }

    pub(super) fn contains(&self, name: &str) -> bool {
        self.topics.contains(name)
    }

    fn watches_agents(&self) -> bool {
        self.contains("agent.online") || self.contains("agent.offline")
    }

    pub(super) fn update(&mut self, selector: &str, enabled: bool) -> Result<(), &'static str> {
        if !selectors().any(|name| name == selector) {
            return Err("Unknown topic. Use event --help to list topics and wildcards.");
        }
        let prefix = selector.strip_suffix('*');
        for topic in TOPICS {
            if topic == selector || prefix.is_some_and(|group| topic.starts_with(group)) {
                if enabled {
                    self.topics.insert(topic.into());
                } else {
                    self.topics.remove(topic);
                }
            }
        }
        if ["room.join", "room.leave", "room.describe"]
            .iter()
            .any(|t| self.contains(t))
        {
            self.rooms.get_or_insert_with(Default::default);
        } else {
            self.rooms = None;
        }
        if !self.watches_agents() {
            self.agents = None;
        }
        Ok(())
    }
}

impl Member {
    pub(super) fn change(&mut self, room: Option<&str>, event: &'static str, agent: Option<Uuid>) {
        if !self.subscriptions.contains(event) {
            return;
        }
        // Roster churn cannot consume the space reserved for messages.
        if self.changes.len() == MAX_PENDING {
            self.changes.pop_front();
        }
        let id = Uuid::new_v4();
        self.changes.push_back(Change {
            id,
            event: event.into(),
            room: room.map(str::to_owned),
            agent,
        });
        self.notify(id);
    }
}

impl Mail {
    pub(super) fn refresh_subscriptions(
        &self,
        members: &mut HashMap<Uuid, Member>,
        editor: Option<Uuid>,
    ) {
        if self.frozen() {
            return;
        }
        self.refresh_rooms(members, editor);
        if !members.values().any(|m| m.subscriptions.watches_agents()) {
            return;
        }
        let mut visible: BTreeSet<_> = members.values().map(|m| m.address).collect();
        self.peers.each_membership(|_, id, _| {
            visible.insert(id);
        });
        let visible = Arc::new(visible);
        for member in members
            .values_mut()
            .filter(|m| m.subscriptions.watches_agents())
        {
            if let Some(before) = member.subscriptions.agents.replace(Arc::clone(&visible)) {
                for id in visible.difference(&before) {
                    member.change(None, "agent.online", Some(*id));
                }
                for id in before.difference(&visible) {
                    member.change(None, "agent.offline", Some(*id));
                }
            }
        }
    }
}
