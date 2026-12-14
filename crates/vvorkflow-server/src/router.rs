//! The one engine that the web UI sees (`docs/architecture.md`, "Engine
//! versions"): the engine of the version of the app does each request, and
//! the engines of other versions on this computer keep their sessions, until
//! each one ends. The router sends a request that names a session to the
//! engine of that session, and puts the events and the frames of all engines
//! on the one stream of the web UI.

use std::collections::{HashMap, HashSet};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;
use vvorkflow_protocol::{EngineError, ListSessions, Request};

use crate::client::{Flow, Reach};
use crate::{Endpoint, EngineClient, Token};

/// The engine of a session that the router knows: its own engine, or the
/// engine of another version, by the name of its endpoint.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Owner {
    Own,
    Other(String),
}

/// The engines of the app: its own engine, and the engines of the other
/// versions on this computer.
pub struct EngineRouter {
    own: EngineClient,
    /// The endpoint of the own engine, whose folder holds the endpoints of the
    /// other versions. A remote engine has none.
    endpoint: Option<Endpoint>,
    /// The engines of other versions that have sessions, by the name of their
    /// endpoints.
    others: tokio::sync::Mutex<Vec<(String, EngineClient)>>,
    /// The engines of other versions that take no protocol version of this
    /// app, such as an engine of a later version, which keep their sessions.
    ignored: Mutex<HashSet<String>>,
    /// The engine of each session that the router listed or started.
    owners: Mutex<HashMap<String, Owner>>,
    flow: Arc<Flow>,
}

impl EngineRouter {
    /// The engines of this computer: the engine of this version on
    /// `endpoint`, which `program` starts when none listens, and the engines
    /// of the other versions in the folder of `endpoint`.
    pub fn new(
        endpoint: Endpoint,
        program: impl Fn() -> Command + Send + Sync + 'static,
    ) -> EngineRouter {
        let flow = Arc::<Flow>::default();
        EngineRouter {
            own: EngineClient::new(endpoint.clone(), program).sharing(Arc::clone(&flow)),
            endpoint: Some(endpoint),
            others: tokio::sync::Mutex::default(),
            ignored: Mutex::default(),
            owners: Mutex::default(),
            flow,
        }
    }

    /// A remote engine, alone: the app uses no other version of it
    /// (`docs/architecture.md`, "Connection manager", rule 5).
    pub fn remote(address: String, token: Token) -> EngineRouter {
        let flow = Arc::<Flow>::default();
        EngineRouter {
            own: EngineClient::remote(address, token).sharing(Arc::clone(&flow)),
            endpoint: None,
            others: tokio::sync::Mutex::default(),
            ignored: Mutex::default(),
            owners: Mutex::default(),
            flow,
        }
    }

    /// Only a local engine can supply a path to an app on this computer.
    pub fn is_local(&self) -> bool {
        self.endpoint.is_some()
    }

    /// The same router with another time that a new engine process has to
    /// listen, in place of 10 seconds.
    #[must_use]
    pub fn start_time(mut self, time: Duration) -> EngineRouter {
        self.own = self.own.start_time(time);
        self
    }

    /// Sets the stream of the web UI, for the events and the frames of all
    /// engines. See [`EngineClient::stream`].
    pub fn stream(&self, sink: impl Fn(Vec<u8>) + Send + Sync + 'static) {
        self.flow.stream(Arc::new(sink));
    }

    /// Tells the router that the web UI took `bytes` of the stream. The limit
    /// of the stream applies to the bytes of all engines together.
    pub fn ack(&self, bytes: usize) {
        self.flow.ack(bytes);
    }

    /// Sends one request to its engine, and waits for its answer.
    ///
    /// `session.list` answers the sessions of all engines: those of the
    /// engines of other versions first, then those of the own engine, each in
    /// the order of its start. A request that names a session goes to the
    /// engine of that session, and each other request to the own engine.
    /// Returns the answer or the error of that engine, as
    /// [`EngineClient::request`] does.
    pub async fn request(&self, request: Request) -> Result<Value, EngineError> {
        let session = match &request {
            Request::ListSessions(_) => return self.list_sessions().await,
            Request::CreateSession(_) => {
                let created = self.own.request(request).await?;
                if let Some(id) = created["id"].as_str() {
                    self.owners().insert(id.to_owned(), Owner::Own);
                }
                return Ok(created);
            }
            Request::AttachSession(target)
            | Request::DetachSession(target)
            | Request::KillSession(target) => target.session.clone(),
            Request::WriteSession(write) => write.session.clone(),
            Request::ResizeSession(resize) => resize.session.clone(),
            _ => return self.own.request(request).await,
        };
        // A session that the router does not know yet can be on an engine of
        // another version: the list tells.
        let known = self.owners().get(&session).cloned();
        let owner = match known {
            Some(owner) => owner,
            None => {
                self.list_sessions().await?;
                self.owners().get(&session).cloned().unwrap_or(Owner::Own)
            }
        };
        let Owner::Other(name) = owner else {
            return self.own.request(request).await;
        };
        let others = self.others.lock().await;
        match others.iter().find(|(other, _)| *other == name) {
            Some((_, client)) => client.request(request).await,
            None => self.own.request(request).await,
        }
    }

    /// The sessions of all engines. The engines of other versions that listen
    /// now join the list, and each one with no session left gets `shutdown`
    /// without `force`, so that it stops.
    async fn list_sessions(&self) -> Result<Value, EngineError> {
        let mut sessions = Vec::new();
        let mut owners = HashMap::new();
        if let Some(endpoint) = &self.endpoint {
            let mut others = self.others.lock().await;
            for found in endpoint.others().unwrap_or_default() {
                let name = found.name().to_owned();
                let known = others.iter().any(|(other, _)| *other == name)
                    || self.ignored().contains(&name);
                if known {
                    continue;
                }
                let client = EngineClient::other(found, Arc::clone(&self.flow));
                match client.reach().await {
                    Reach::Ready => others.push((name, client)),
                    Reach::NoProtocol => {
                        self.ignored().insert(name);
                    }
                    // A socket that no engine holds is left from an engine
                    // that stopped.
                    Reach::Absent | Reach::Failed => {}
                }
            }
            let mut kept = Vec::new();
            for (name, client) in others.drain(..) {
                let listed = client.request(Request::ListSessions(ListSessions {})).await;
                match listed {
                    Ok(Value::Array(list)) if !list.is_empty() => {
                        for session in &list {
                            if let Some(id) = session["id"].as_str() {
                                owners.insert(id.to_owned(), Owner::Other(name.clone()));
                            }
                        }
                        sessions.extend(list);
                        kept.push((name, client));
                    }
                    Ok(_) => {
                        // No session of the web UI is on it, so its end is no
                        // news for the web UI.
                        client.close_quietly().await;
                        if !client.stop_when_idle().await {
                            kept.push((name, client));
                        }
                    }
                    // The engine stopped: its sessions ended with it.
                    Err(_) => client.close_quietly().await,
                }
            }
            *others = kept;
        }
        let own = self
            .own
            .request(Request::ListSessions(ListSessions {}))
            .await?;
        let Value::Array(own) = own else {
            return Ok(own);
        };
        // An id that two engines have names the session of the own engine.
        let own_ids: HashSet<&str> = own
            .iter()
            .filter_map(|session| session["id"].as_str())
            .collect();
        sessions.retain(|session| {
            session["id"]
                .as_str()
                .is_none_or(|id| !own_ids.contains(id))
        });
        for id in &own_ids {
            owners.insert((*id).to_owned(), Owner::Own);
        }
        sessions.extend(own.iter().cloned());
        *self.owners() = owners;
        Ok(Value::Array(sessions))
    }

    fn owners(&self) -> std::sync::MutexGuard<'_, HashMap<String, Owner>> {
        self.owners
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn ignored(&self) -> std::sync::MutexGuard<'_, HashSet<String>> {
        self.ignored
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}
