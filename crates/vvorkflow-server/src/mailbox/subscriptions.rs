//! Per-run notifications (docs/architecture/mail.md, "Event subscriptions").
//! Selectors expand immediately so one topic can be removed after
//! subscribing to its whole group. The scopes of a topic choose the agents
//! or the rooms whose changes it reports.
use super::*;
use std::collections::{BTreeMap, BTreeSet};

const TOPICS: [&str; 7] = [
    "dm.received",
    "room.message",
    "room.join",
    "room.leave",
    "room.describe",
    "agent.online",
    "agent.offline",
];
const AGENT_TOPICS: [&str; 2] = ["agent.online", "agent.offline"];
const ROOM_TOPICS: [&str; 3] = ["room.join", "room.leave", "room.describe"];
/// The most agents, rooms and workspaces in the scopes of all the topics of
/// a run together. A scope of a group counts once for each of its topics.
const MAX_SCOPES: usize = 32;
/// The most agents that a run keeps as the partners of its last DMs.
const MAX_PARTNERS: usize = 64;
/// The longest workspace name of a scope, as a peer advertises at most.
const MAX_WORKSPACE: usize = 512;
const NO_SCOPE: &str = "This topic takes none of these scopes. agent.online and agent.offline take --contacts, --agent, --room, --workspace and --all; room.join, room.leave and room.describe take --room.";

fn selectors() -> impl Iterator<Item = &'static str> {
    TOPICS.into_iter().chain(["dm.*", "room.*", "agent.*"])
}

/// The topics of a topic or of a group wildcard.
fn expand(selector: &str) -> Result<Vec<&'static str>, &'static str> {
    if !selectors().any(|name| name == selector) {
        return Err("Unknown topic. Use event --help to list topics and wildcards.");
    }
    let prefix = selector.strip_suffix('*');
    Ok(TOPICS
        .into_iter()
        .filter(|topic| *topic == selector || prefix.is_some_and(|group| topic.starts_with(group)))
        .collect())
}

/// A scope of a topic: the agents or the rooms whose changes it reports.
/// `A` is the agent: the ID that the CLI sends, or its public address.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Scope<A = Uuid> {
    /// Each visible agent.
    All,
    /// The local runs of the workspace of the run, the agents that share a
    /// room with it, and the partners of its last DMs: the default of an
    /// agent topic.
    Contacts,
    /// Each room of the run: the default of a room topic.
    Joined,
    Agent(A),
    /// The members of a room, while they belong to it.
    Room(String),
    /// The agents of a workspace, by the name that `agent list` shows.
    Workspace(String),
}

impl<A> Scope<A> {
    /// Whether `topic` takes this scope.
    fn fits(&self, topic: &str) -> bool {
        if AGENT_TOPICS.contains(&topic) {
            !matches!(self, Scope::Joined)
        } else {
            ROOM_TOPICS.contains(&topic) && matches!(self, Scope::Joined | Scope::Room(_))
        }
    }

    /// Whether this scope counts toward `MAX_SCOPES`.
    fn counts(&self) -> bool {
        matches!(self, Scope::Agent(_) | Scope::Room(_) | Scope::Workspace(_))
    }
}

impl Scope<String> {
    /// This scope with its agent resolved among the visible `agents`, and its
    /// room and workspace checked.
    pub(super) fn resolve(self, agents: &[Uuid]) -> Result<Scope, &'static str> {
        Ok(match self {
            Scope::All => Scope::All,
            Scope::Contacts => Scope::Contacts,
            Scope::Joined => Scope::Joined,
            Scope::Agent(input) => Scope::Agent(ids::resolve(&input, agents.iter().copied())?),
            Scope::Room(room) => {
                rooms::validate(&room)?;
                Scope::Room(room)
            }
            Scope::Workspace(name) => {
                if name.is_empty() || name.len() > MAX_WORKSPACE {
                    return Err("Use a workspace name of 1–512 bytes, as vv agent list shows it.");
                }
                Scope::Workspace(name)
            }
        })
    }
}

impl Scope {
    /// Whether this agent scope covers the visible `agent` for `viewer`.
    fn covers(&self, agent: Uuid, facts: &Facts, viewer: &Viewer) -> bool {
        match self {
            Scope::All => true,
            Scope::Contacts => {
                facts.local.as_deref() == Some(viewer.workspace)
                    || facts
                        .rooms
                        .iter()
                        .any(|room| viewer.rooms.contains_key(room))
                    || viewer.partners.contains(&agent)
            }
            Scope::Joined => false,
            Scope::Agent(id) => *id == agent,
            Scope::Room(room) => facts.rooms.contains(room),
            Scope::Workspace(name) => facts.workspace == *name,
        }
    }
}

/// The default scope of a topic, and the scope of a topic of an earlier
/// engine, whose agent topics reported each visible agent.
fn default_scope(topic: &str, earlier: bool) -> Option<Scope> {
    if AGENT_TOPICS.contains(&topic) {
        Some(if earlier { Scope::All } else { Scope::Contacts })
    } else {
        ROOM_TOPICS.contains(&topic).then_some(Scope::Joined)
    }
}

/// Adds `scope` to the scopes of a topic. `All` covers each other scope.
fn add(scopes: &mut BTreeSet<Scope>, scope: Scope) {
    if scopes.contains(&Scope::All) {
        return;
    }
    if scope == Scope::All {
        scopes.clear();
    }
    scopes.insert(scope);
}

/// What a run knows of a visible agent, to match the scopes of its agent
/// topics: its rooms, the name of its workspace, and the workspace key of a
/// local run.
#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct Facts {
    rooms: BTreeSet<String>,
    workspace: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    local: Option<String>,
}

/// The run whose scopes match: its workspace key, its rooms, and the
/// partners of its last DMs.
struct Viewer<'a> {
    workspace: &'a str,
    rooms: &'a rooms::Rooms,
    partners: &'a VecDeque<Uuid>,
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
    /// The scopes of each enabled topic that takes them. None in the state
    /// of an earlier engine, before the first change of a subscription.
    #[serde(default)]
    scopes: Option<BTreeMap<String, BTreeSet<Scope>>>,
    /// The visible agents at the last refresh, with what the run knew of
    /// each one then.
    #[serde(default)]
    seen: Option<Arc<BTreeMap<Uuid, Facts>>>,
    /// The visible agents in the state of an earlier engine, which kept only
    /// their IDs.
    #[serde(default, skip_serializing)]
    agents: Option<BTreeSet<Uuid>>,
    /// The partners of the last DMs of the run, the oldest first.
    #[serde(default)]
    partners: VecDeque<Uuid>,
    pub(super) rooms: Option<rooms::Roster>,
    // Public IDs seen in each joined room, and whether each one was remote.
    pub(super) known: HashMap<String, std::collections::BTreeMap<Uuid, bool>>,
}

impl Default for Subscriptions {
    fn default() -> Self {
        Self {
            topics: BTreeSet::from(["dm.received".into(), "room.message".into()]),
            scopes: Some(BTreeMap::new()),
            seen: None,
            agents: None,
            partners: VecDeque::new(),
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
        let scopes: serde_json::Map<_, _> = active
            .iter()
            .filter_map(|topic| Some((topic.to_string(), json!(self.scopes_of(topic)?))))
            .collect();
        json!({"subscriptions": active, "scopes": scopes})
    }

    pub(super) fn contains(&self, name: &str) -> bool {
        self.topics.contains(name)
    }

    /// The scopes of an enabled topic that takes them.
    fn scopes_of(&self, topic: &str) -> Option<BTreeSet<Scope>> {
        match &self.scopes {
            Some(scopes) => scopes.get(topic).cloned(),
            None => default_scope(topic, true).map(|scope| BTreeSet::from([scope])),
        }
    }

    fn watches_agents(&self) -> bool {
        self.contains("agent.online") || self.contains("agent.offline")
    }

    /// Whether the enabled agent `topic` reports the visible `agent`.
    fn covers(&self, topic: &str, agent: Uuid, facts: &Facts, viewer: &Viewer) -> bool {
        self.contains(topic)
            && self
                .scopes_of(topic)
                .is_some_and(|scopes| scopes.iter().any(|s| s.covers(agent, facts, viewer)))
    }

    /// Whether the enabled room `topic` reports a change of `room`.
    fn covers_room(&self, topic: &str, room: &str) -> bool {
        self.scopes_of(topic).is_some_and(|scopes| {
            scopes
                .iter()
                .any(|scope| matches!(scope, Scope::Joined) || *scope == Scope::Room(room.into()))
        })
    }

    /// Keeps `agent` as the partner of the last DM of the run.
    pub(super) fn partner(&mut self, agent: Uuid) {
        self.partners.retain(|partner| *partner != agent);
        if self.partners.len() == MAX_PARTNERS {
            self.partners.pop_front();
        }
        self.partners.push_back(agent);
    }

    /// The subscription without scopes of an earlier CLI: on, with the
    /// default scope, or off, with all its scopes.
    pub(super) fn update(&mut self, selector: &str, enabled: bool) -> Result<(), &'static str> {
        self.change(selector, &[], enabled)
    }

    /// Turns the topics of `selector` on with `scopes` added, or removes
    /// `scopes` from them, and turns off a topic with no scope left. With no
    /// scope, it turns a topic on with its default scope, or off.
    pub(super) fn change(
        &mut self,
        selector: &str,
        scopes: &[Scope],
        enabled: bool,
    ) -> Result<(), &'static str> {
        let topics = expand(selector)?;
        if scopes.len() > 1 && scopes.contains(&Scope::All) {
            return Err("Use --all alone.");
        }
        // A group changes only its topics that take the scopes.
        let chosen: Vec<_> = topics
            .into_iter()
            .filter(|topic| scopes.iter().all(|scope| scope.fits(topic)))
            .collect();
        if chosen.is_empty() {
            return Err(NO_SCOPE);
        }
        let mut active = self.topics.clone();
        let mut map = match &self.scopes {
            Some(map) => map.clone(),
            None => TOPICS
                .into_iter()
                .filter(|topic| self.contains(topic))
                .filter_map(|topic| {
                    Some((
                        topic.to_owned(),
                        BTreeSet::from([default_scope(topic, true)?]),
                    ))
                })
                .collect(),
        };
        for topic in chosen {
            if enabled {
                active.insert(topic.to_owned());
                let defaults = default_scope(topic, false).filter(|_| scopes.is_empty());
                for scope in scopes.iter().cloned().chain(defaults) {
                    add(map.entry(topic.to_owned()).or_default(), scope);
                }
            } else if scopes.is_empty() {
                active.remove(topic);
                map.remove(topic);
            } else if let Some(set) = map.get_mut(topic) {
                for scope in scopes {
                    set.remove(scope);
                }
                if set.is_empty() {
                    map.remove(topic);
                    active.remove(topic);
                }
            }
        }
        if map
            .values()
            .flatten()
            .filter(|scope| scope.counts())
            .count()
            > MAX_SCOPES
        {
            return Err(
                "A run has at most 32 agents, rooms and workspaces in the scopes of its topics.",
            );
        }
        self.topics = active;
        self.scopes = Some(map);
        if ROOM_TOPICS.iter().any(|topic| self.contains(topic)) {
            self.rooms.get_or_insert_with(Default::default);
        } else {
            self.rooms = None;
        }
        if !self.watches_agents() {
            self.seen = None;
            self.agents = None;
        }
        Ok(())
    }

    /// Keeps the agents of this refresh, and gives the agents of the refresh
    /// before it, also from an earlier engine. `live` has the facts of the
    /// local runs and of the runs of live routes, and `lost` the agents that
    /// only the presence of a lost route keeps: each one keeps its facts of
    /// the refresh before.
    fn seen(
        &mut self,
        live: &Arc<BTreeMap<Uuid, Facts>>,
        lost: &[Uuid],
    ) -> Option<Arc<BTreeMap<Uuid, Facts>>> {
        if self.seen.is_none()
            && let Some(ids) = self.agents.take()
        {
            let earlier = ids.into_iter().map(|id| (id, Facts::default())).collect();
            self.seen = Some(Arc::new(earlier));
        }
        let visible = if lost.is_empty() {
            Arc::clone(live)
        } else {
            let mut visible = BTreeMap::clone(live);
            for id in lost {
                let facts = self.seen.as_ref().and_then(|before| before.get(id));
                visible.insert(*id, facts.cloned().unwrap_or_default());
            }
            Arc::new(visible)
        };
        self.seen.replace(visible)
    }
}

impl Member {
    pub(super) fn change(&mut self, room: Option<&str>, event: &'static str, agent: Option<Uuid>) {
        if !self.subscriptions.contains(event)
            || room.is_some_and(|room| !self.subscriptions.covers_room(event, room))
        {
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
    /// The public addresses of the visible agents, local and remote.
    pub(super) fn visible_agents(&self, members: &HashMap<Uuid, Member>) -> Vec<Uuid> {
        let mut agents: Vec<_> = members.values().map(|m| m.address).collect();
        self.peers.each_membership(|_, id, _| agents.push(id));
        agents
    }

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
        let mut live = BTreeMap::<Uuid, Facts>::new();
        for member in members.values() {
            let facts = live.entry(member.address).or_default();
            facts.rooms.extend(member.rooms.keys().cloned());
            if facts.local.is_none() {
                facts.local = Some(member.workspace.clone());
                facts.workspace = activity::label(&member.workspace);
            }
        }
        self.peers.each_run(|address, rooms, workspace| {
            let facts = live.entry(address).or_default();
            facts.rooms.extend(rooms.keys().cloned());
            if facts.workspace.is_empty() {
                facts.workspace = workspace.to_owned();
            }
        });
        // The runs of a lost route stay present for notices only, without
        // facts of their own (docs/architecture/mail.md, "Pager between
        // engines", rule 4).
        let lost: Vec<_> = self
            .peers
            .presence()
            .into_iter()
            .filter(|id| !live.contains_key(id))
            .collect();
        let live = Arc::new(live);
        for member in members
            .values_mut()
            .filter(|m| m.subscriptions.watches_agents())
        {
            let Some(before) = member.subscriptions.seen(&live, &lost) else {
                continue;
            };
            let visible = Arc::clone(member.subscriptions.seen.as_ref().unwrap());
            let viewer = Viewer {
                workspace: &member.workspace,
                rooms: &member.rooms,
                partners: &member.subscriptions.partners,
            };
            let subscriptions = &member.subscriptions;
            // An agent comes once and goes once for each subscriber: by its
            // state after it came, and by its last state before it went.
            let came = visible
                .iter()
                .filter(|(id, _)| !before.contains_key(id))
                .filter(|(id, facts)| subscriptions.covers("agent.online", **id, facts, &viewer))
                .map(|(id, _)| ("agent.online", *id));
            let went = before
                .iter()
                .filter(|(id, _)| !visible.contains_key(id))
                .filter(|(id, facts)| subscriptions.covers("agent.offline", **id, facts, &viewer))
                .map(|(id, _)| ("agent.offline", *id));
            let changes: Vec<_> = came.chain(went).collect();
            for (event, id) in changes {
                member.change(None, event, Some(id));
            }
        }
    }
}
