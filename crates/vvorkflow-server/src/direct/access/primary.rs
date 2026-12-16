//! Transfer only the desktop-managed listener. A private file lock gives
//! one process the right to start sessions and accept new connections.
use super::*;
use std::sync::atomic::{AtomicBool, Ordering};

pub(super) const DEADLINE: Duration = Duration::from_secs(4);
pub(crate) const SECONDARY: &str =
    "A newer engine handles new connections. Reconnect to that engine.";

pub(crate) struct Profile {
    pub(crate) key: String,
    endpoint: Endpoint,
    active: AtomicBool,
}

impl Profile {
    pub(super) fn new(endpoint: &Endpoint, root: &Path, settings: &Path) -> Self {
        let mut hash = Sha256::new();
        hash.update(root.as_os_str().as_encoded_bytes());
        hash.update([0]);
        hash.update(settings.as_os_str().as_encoded_bytes());
        hash.update([u8::from(cfg!(debug_assertions))]);
        Self {
            key: format!("{:x}", hash.finalize()),
            endpoint: endpoint.clone(),
            active: AtomicBool::new(false),
        }
    }

    pub(crate) fn active(&self) -> bool {
        self.active.load(Ordering::Acquire)
    }

    fn claim(&self) -> Result<Option<std::fs::File>, String> {
        self.endpoint
            .try_lock(&format!("primary-{}.lock", self.key))
    }

    // Only the current owner can release the port. A process with an older
    // release or a different root must leave that owner alone.
    async fn request(&self) -> Option<(WebSocketStream<ClientStream>, bool)> {
        let release = self.endpoint.version()?.to_string();
        let mut others = self.endpoint.others().ok()?;
        others.retain(|ep| ep.earlier_than(&self.endpoint));
        others.sort_by_key(|ep| std::cmp::Reverse(ep.version()));
        for ep in others {
            let request = Local::Handover(Handover {
                profile: self.key.clone(),
                release: release.clone(),
                first: vvorkflow_protocol::FIRST_SESSION_PROTOCOL,
                protocol: vvorkflow_protocol::PROTOCOL_VERSION,
            });
            if let Ok(mut ws) = connect(&ep, request).await
                && let Ok(active) = read(&mut ws).await
            {
                return Some((ws, active));
            }
        }
        None
    }
}

impl Manager {
    // A previous release might have no connected workbench left to
    // retire it. Never ask an unrelated process or a headless listener.
    pub(super) async fn legacy(&self) -> Option<(Endpoint, crate::EngineClient)> {
        let (_, std::io::ErrorKind::AddrInUse) = self.retry? else {
            return None;
        };
        let profile = self.profile.as_ref()?;
        let address = self.preferred?;
        if Preference::read(self.file.as_ref()?) != Ok((true, Some(address))) {
            return None;
        }
        let address = address.to_string();
        for ep in profile.endpoint.others().ok()? {
            if ep.earlier_than(&profile.endpoint)
                && let Ok(state) = settings(&ep, Action::Read).await
                && state.managed
                && state.enabled.is_none()
                && state.address.as_ref() == Some(&address)
                && let Some(client) = crate::EngineClient::legacy(ep.clone(), &self.root).await
            {
                return Some((ep, client));
            }
        }
        None
    }

    pub(crate) fn secondary(&self) -> bool {
        self.profile.is_some() && self.primary.is_none()
    }

    pub(super) async fn start_primary(
        &mut self,
        direct: &mut Option<DirectListener>,
    ) -> Result<(), String> {
        let Some(profile) = self.profile.clone() else {
            self.restore(direct).await;
            return Ok(());
        };
        self.primary = profile.claim()?;
        let mut previous = None;
        if self.primary.is_none() {
            previous = timeout(DEADLINE, profile.request()).await.ok().flatten();
            self.primary = profile.claim()?;
        }
        if self.primary.is_none() {
            // A newer release already runs, or the owner is unavailable.
            if let Some(file) = &self.file {
                (self.enabled, self.preferred) = Preference::read(file)?;
            }
            self.problem = Some(SECONDARY.into());
            return Ok(());
        }
        self.restore(direct).await;
        if let Some((mut ws, was_listening)) = previous {
            let success = !was_listening || direct.is_some();
            if !success {
                self.primary = None;
                self.retry = None;
            }
            let _ = timeout(DEADLINE, send(&mut ws, &success)).await;
            if !success {
                return Err(self
                    .problem
                    .take()
                    .unwrap_or_else(|| "Listener handover failed.".into()));
            }
        }
        profile.active.store(true, Ordering::Release);
        Ok(())
    }

    pub(super) fn release(
        &mut self,
        claim: Handover,
        direct: &mut Option<DirectListener>,
    ) -> Result<Reply, String> {
        let profile = self.profile.as_ref().ok_or(SECONDARY)?;
        if !profile.active()
            || claim.profile != profile.key
            || !(claim.first..=claim.protocol).contains(&vvorkflow_protocol::PROTOCOL_VERSION)
            || !profile
                .endpoint
                .earlier_than(&profile.endpoint.of_version(&claim.release))
        {
            return Err(SECONDARY.into());
        }
        let listening = direct.is_some();
        if let Some(current) = direct.as_ref() {
            let path = self.file.clone().ok_or(SECONDARY)?;
            let address = current.listener.local_addr().map_err(error)?;
            let trust = current.trust.clone();
            let file = path.clone();
            // Retain the trust watcher for established connections. The
            // new owner can still turn access off or change the address.
            let mut changes =
                notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
                    if matches!(&event, Ok(e) if matches!(e.kind, EventKind::Access(_))) {
                        return;
                    }
                    if event.is_err() || Preference::read(&file) != Ok((true, Some(address))) {
                        *trust.lock().unwrap() = Trust::default();
                    }
                })
                .map_err(error)?;
            changes
                .watch(path.parent().ok_or(SECONDARY)?, RecursiveMode::NonRecursive)
                .map_err(error)?;
            if let Some(old) = direct.take() {
                self.retired = Some((old._watch, changes));
            }
        }
        profile.active.store(false, Ordering::Release);
        self.generation = Uuid::new_v4();
        self.retry = None;
        self.transferring = true;
        self.problem = Some(SECONDARY.into());
        self.primary = None;
        Ok(Reply::Released(listening))
    }

    pub(super) async fn finish(
        &mut self,
        success: bool,
        direct: &mut Option<DirectListener>,
    ) -> Result<Reply, String> {
        self.transferring = false;
        if !success {
            let profile = self.profile.clone().ok_or(SECONDARY)?;
            self.primary = profile.claim()?;
            if self.primary.is_some() {
                self.restore(direct).await;
                profile.active.store(true, Ordering::Release);
            }
        }
        Ok(Reply::Done)
    }
}
