//! A route stops carrying mail at once. A lost connection alone is not
//! evidence that the peer's runs ended.
use super::*;
use std::collections::BTreeSet;

const GRACE: Duration = Duration::from_secs(60);

#[derive(Clone, PartialEq, Serialize, Deserialize)]
enum Peer {
    Destination(crate::DirectAddress),
    // An incoming link without a return address can only identify the engine.
    Engine(Uuid),
}

impl Route {
    fn peer(&self) -> Peer {
        self.destination
            .clone()
            .map_or(Peer::Engine(self.engine), Peer::Destination)
    }
}

#[derive(Clone, Serialize, Deserialize)]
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
    wake_expiry: Arc<Notify>,
}

impl Routes {
    pub(super) fn remove(&mut self, id: Uuid) -> Option<Route> {
        let mut route = self.live.remove(&id)?;
        // The other end can switch first and close this link while its
        // roster is still in transit. Keep the last complete roster on
        // the authenticated replacement until its own roster arrives.
        if route.ready
            && let Some(address) = &route.address
            && let Some(next) = self.live.values_mut().find(|r| {
                !r.ready && r.address.as_ref() == Some(address) && r.engine == route.engine
            })
        {
            next.runs = std::mem::take(&mut route.runs);
            next.ready = true;
            return Some(route);
        }
        let peer = route.peer();
        let until = Instant::now() + GRACE;
        let empty = self.lost.is_empty();
        for (&id, run) in &route.runs {
            if !self.live.values().any(|r| r.runs.contains_key(&id)) {
                let seen = Seen {
                    peer: peer.clone(),
                    address: run.address.unwrap_or(id),
                };
                self.lost.insert(id, (seen, until));
            }
        }
        if empty && !self.lost.is_empty() {
            self.wake_expiry.notify_one();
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
        // Without a return address a restart changes the peer key. Only
        // matching run IDs settle early. Missing runs wait for the timer.
        self.lost
            .retain(|id, (seen, _)| seen.peer != peer && !runs.contains_key(id));
        let first = !route.ready;
        route.runs = runs;
        route.ready = true;
        // Only a link without a complete roster can replace another link.
        // An update on the active link must not close a waiting link.
        // This roster already settles presence for the same peer.
        if first && let Some(address) = route.address.clone() {
            self.live
                .retain(|link, other| *link == id || other.address.as_ref() != Some(&address));
        }
        Ok(())
    }
}

impl Peers {
    /// Visit the live runs and return the public addresses in the grace period.
    /// One lock prevents a new roster from putting an address in the snapshot
    /// without the rooms and workspace that determine its first notice.
    pub(in crate::mailbox) fn visit_presence(
        &self,
        mut visit: impl FnMut(Uuid, &rooms::Rooms, &str),
    ) -> BTreeSet<Uuid> {
        let routes = self.routes();
        for route in routes.live.values() {
            for (&id, run) in &route.runs {
                visit(run.address.unwrap_or(id), &run.rooms, &run.workspace);
            }
        }
        routes.lost.values().map(|(seen, _)| seen.address).collect()
    }

    /// The wait before the next dial of `address` after `backoff`. While the
    /// runs of a lost route to it stay present for notices, it is at most
    /// [`recovery::IN_GRACE`]; after the grace, the backoff applies again.
    pub(super) fn redial_wait(
        &self,
        address: &crate::DirectAddress,
        backoff: Duration,
    ) -> Duration {
        let peer = Peer::Destination(address.clone());
        let now = Instant::now();
        let waiting = self
            .routes()
            .lost
            .values()
            .any(|(seen, until)| seen.peer == peer && *until > now);
        if waiting {
            backoff.min(recovery::IN_GRACE)
        } else {
            backoff
        }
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
                        peer: peer.clone(),
                        address: run.address.unwrap_or(id),
                    },
                    GRACE,
                ));
            }
        }
        for (&id, (seen, until)) in &routes.lost {
            saved.push((id, seen.clone(), until.saturating_duration_since(now)));
        }
        Presence(saved)
    }

    pub(in crate::mailbox) fn restore_presence(&self, saved: Presence) {
        let mut routes = self.routes();
        let now = Instant::now();
        let mut restored = false;
        for (id, seen, left) in saved.0 {
            if !left.is_zero() {
                routes.lost.insert(id, (seen, now + left.min(GRACE)));
                restored = true;
            }
        }
        if restored {
            routes.wake_expiry.notify_one();
        }
    }
}

impl Mail {
    /// The engine waits here even with no peer traffic or subscribers.
    /// A restored run can have less grace left than the current wait.
    pub(crate) async fn expire_presence(&self) {
        loop {
            let (next, wake) = {
                let routes = self.peers.routes();
                let next = routes.lost.values().map(|(_, until)| *until).min();
                (next, Arc::clone(&routes.wake_expiry))
            };
            let Some(next) = next else {
                wake.notified().await;
                continue;
            };
            tokio::select! {
                () = wake.notified() => continue,
                () = tokio::time::sleep_until(next) => {}
            }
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
