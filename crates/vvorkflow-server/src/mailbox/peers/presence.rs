//! A route stops carrying mail at once. A lost connection alone is not
//! evidence that the peer's runs ended.
use super::*;
use std::collections::BTreeSet;

const GRACE: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
enum Peer {
    Destination(SocketAddr),
    // An incoming link without a return address can only identify the engine.
    Engine(Uuid),
}

impl Route {
    fn peer(&self) -> Peer {
        self.destination
            .map_or(Peer::Engine(self.engine), Peer::Destination)
    }
}

#[derive(Clone, Copy, Serialize, Deserialize)]
struct Seen {
    peer: Peer,
    address: Uuid,
}

/// Only for local engine handover. Never transfer a route or extend a
/// previous loss by a second grace period.
#[derive(Default, Serialize, Deserialize)]
pub(in crate::mailbox) struct Presence(Vec<(Uuid, Seen, Duration)>);

/// Keep both maps under one lock so a reader cannot see a gap between
/// removing a route and retaining its runs for notices.
#[derive(Default)]
pub(super) struct Routes {
    pub(super) live: HashMap<Uuid, Route>,
    lost: HashMap<Uuid, (Seen, Instant)>,
    first_loss: Arc<Notify>,
}

impl Routes {
    pub(super) fn remove(&mut self, id: Uuid) -> Option<Route> {
        let route = self.live.remove(&id)?;
        let peer = route.peer();
        let until = Instant::now() + GRACE;
        let empty = self.lost.is_empty();
        for (&id, run) in &route.runs {
            if !self.live.values().any(|r| r.runs.contains_key(&id)) {
                let seen = Seen {
                    peer,
                    address: run.address.unwrap_or(id),
                };
                self.lost.insert(id, (seen, until));
            }
        }
        if empty && !self.lost.is_empty() {
            self.first_loss.notify_one();
        }
        Some(route)
    }

    pub(super) fn retain(&mut self, mut keep: impl FnMut(&mut Route) -> bool) {
        let remove: Vec<_> = self
            .live
            .iter_mut()
            .filter_map(|(&id, r)| (!keep(r)).then_some(id))
            .collect();
        for id in remove {
            self.remove(id);
        }
    }

    /// Only the final roster packet settles a loss. The same run can
    /// also reappear through a different destination after an address change.
    pub(super) fn publish(&mut self, id: Uuid, runs: HashMap<Uuid, Run>) -> Result<(), ()> {
        let route = self.live.get_mut(&id).ok_or(())?;
        let peer = route.peer();
        self.lost
            .retain(|id, (seen, _)| seen.peer != peer && !runs.contains_key(id));
        route.runs = runs;
        route.ready = true;
        Ok(())
    }
}

impl Peers {
    /// Public addresses for notices only. Lookups and delivery use live routes.
    pub(in crate::mailbox) fn presence(&self) -> BTreeSet<Uuid> {
        let routes = self.routes();
        let mut present = BTreeSet::new();
        for route in routes.live.values() {
            present.extend(
                route
                    .runs
                    .iter()
                    .map(|(&id, run)| run.address.unwrap_or(id)),
            );
        }
        present.extend(routes.lost.values().map(|(seen, _)| seen.address));
        present
    }

    pub(in crate::mailbox) fn transfer_presence(&self) -> Presence {
        let routes = self.routes();
        let now = Instant::now();
        let mut saved = Vec::new();
        for route in routes.live.values() {
            let peer = route.peer();
            for (&id, run) in &route.runs {
                saved.push((
                    id,
                    Seen {
                        peer,
                        address: run.address.unwrap_or(id),
                    },
                    GRACE,
                ));
            }
        }
        for (&id, &(seen, until)) in &routes.lost {
            saved.push((id, seen, until.saturating_duration_since(now)));
        }
        Presence(saved)
    }

    pub(in crate::mailbox) fn restore_presence(&self, saved: Presence) {
        let mut routes = self.routes();
        let now = Instant::now();
        for (id, seen, left) in saved.0 {
            if !left.is_zero() {
                routes.lost.insert(id, (seen, now + left.min(GRACE)));
            }
        }
    }
}

impl Mail {
    /// The engine waits here even with no peer traffic or subscribers.
    /// Each new loss gets the same grace, so it cannot shorten an existing wait.
    pub(crate) async fn expire_presence(&self) {
        loop {
            let (next, wake) = {
                let routes = self.peers.routes();
                let next = routes.lost.values().map(|(_, until)| *until).min();
                (next, Arc::clone(&routes.first_loss))
            };
            let Some(next) = next else {
                wake.notified().await;
                continue;
            };
            tokio::time::sleep_until(next).await;
            let mut members = self.members();
            let now = Instant::now();
            let mut routes = self.peers.routes();
            let before = routes.lost.len();
            routes.lost.retain(|_, (_, until)| *until > now);
            if routes.lost.len() != before {
                drop(routes);
                self.refresh_subscriptions(&mut members, None);
                return;
            }
        }
    }
}
