//! Transfer only the desktop-managed listener. A private file lock gives
//! one process the right to start sessions and accept new connections.
use super::*;
use ring::{
    hmac,
    rand::{SecureRandom, SystemRandom},
};
use std::sync::atomic::{AtomicBool, Ordering};
use subtle::ConstantTimeEq;

pub(super) const DEADLINE: Duration = Duration::from_secs(4);
pub(crate) const SECONDARY: &str =
    "A newer engine handles new connections. Reconnect to that engine.";

pub(super) type Grants = std::collections::HashMap<String, [u8; 32]>;

struct Previous<S> {
    ws: WebSocketStream<ClientStream>,
    grants: Grants,
    snapshot: Option<S>,
}

fn random_token() -> std::io::Result<[u8; 32]> {
    let mut bytes = [0; 32];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| std::io::Error::other("Cannot issue a session host token."))?;
    Ok(bytes)
}

pub(crate) struct Profile {
    handover_key: Option<hmac::Key>,
    grants: std::sync::Mutex<Grants>,
    pub(crate) key: String,
    endpoint: Endpoint,
    active: AtomicBool,
    files: std::sync::RwLock<()>,
}

/// Compute the same identifier for discovery and handover. A probe must
/// never create the private handover key.
fn profile_key(root: &Path, settings: &Path) -> String {
    let mut hash = Sha256::new();
    hash.update(root.as_os_str().as_encoded_bytes());
    hash.update([0]);
    hash.update(settings.as_os_str().as_encoded_bytes());
    hash.update([u8::from(cfg!(debug_assertions))]);
    format!("{:x}", hash.finalize())
}

/// Find the primary that manages the desktop profile. Even a CLI of an
/// earlier version must find the owner, never start its own engine.
pub async fn managed(
    endpoint: &Endpoint,
    root: &RealPath,
    settings: &Path,
) -> Result<(Endpoint, vvorkflow_protocol::Welcome, State), String> {
    let key = profile_key(root.as_path(), &settings.with_file_name("listener.json"));
    let mut probes = futures_util::stream::FuturesUnordered::new();
    for engine in crate::local_engines(endpoint).map_err(error)? {
        let Some(status) = engine.status.filter(|s| s.primary) else {
            continue;
        };
        let endpoint = engine.endpoint;
        let profile = key.clone();
        probes.push(async move {
            let hello = crate::EngineClient::profile_hello(endpoint.clone(), profile).await?;
            let expected = if cfg!(debug_assertions) {
                format!("engine-{}-d{}", status.version, hello.protocol)
            } else {
                format!("engine-{}", status.version)
            };
            if endpoint.name() != expected
                || hello.engine_version.as_ref() != Some(&status.version)
                || !(vvorkflow_protocol::FIRST_SESSION_PROTOCOL
                    ..=vvorkflow_protocol::PROTOCOL_VERSION)
                    .contains(&hello.protocol)
            {
                return None;
            }
            let path = hello.root.clone();
            let actual = tokio::task::spawn_blocking(move || RealPath::resolve(path))
                .await
                .ok()?
                .ok()?;
            if &actual != root {
                return None;
            }
            let state = super::settings(&endpoint, Action::Read).await.ok()?;
            if !state.managed
                || state.version.as_ref().is_some_and(|v| *v != status.version)
                || !endpoint.is_running().ok()?
                || !endpoint
                    .read_status()
                    .is_some_and(|s| s.primary && s.version == status.version)
            {
                return None;
            }
            Some((endpoint, hello, state))
        });
    }
    timeout(Duration::from_secs(15), async {
        let mut found = None;
        while let Some(candidate) = probes.next().await {
            if let Some(primary) = candidate
                && found.replace(primary).is_some()
            {
                return Err("More than one engine reports ownership of this profile.".into());
            }
        }
        found.ok_or_else(|| {
            "No compatible primary engine manages this profile. Check the running release, \
             projects root, configuration and runtime folders."
                .into()
        })
    })
    .await
    .map_err(|_| "The local engines did not answer in time.")?
}

impl Profile {
    pub(super) fn new(endpoint: &Endpoint, root: &Path, settings: &Path) -> Self {
        let key = profile_key(root, settings);
        // The profile name is public. Authenticate requests for new
        // privileges with a separate user-private key. Never send this key.
        let handover_key = endpoint
            .check()
            .and_then(|folder| {
                crate::secret::file(&folder.join(format!("handover-{key}.key")), || {
                    Ok(random_token()?.to_vec())
                })
            })
            .ok()
            .filter(|data| data.len() == 32)
            .map(|data| hmac::Key::new(hmac::HMAC_SHA256, &data));
        Self {
            key,
            handover_key,
            grants: Default::default(),
            endpoint: endpoint.clone(),
            active: AtomicBool::new(false),
            files: Default::default(),
        }
    }

    fn proof(&self, earlier: &Endpoint, release: &str) -> Option<Vec<u8>> {
        let input = format!("session-host:{}:{release}", earlier.name());
        Some(
            hmac::sign(self.handover_key.as_ref()?, input.as_bytes())
                .as_ref()
                .to_vec(),
        )
    }

    fn authenticates(&self, claim: &Handover) -> bool {
        let (Some(key), Some(proof)) = (&self.handover_key, &claim.host_proof) else {
            return false;
        };
        let input = format!("session-host:{}:{}", self.endpoint.name(), claim.release);
        hmac::verify(key, input.as_bytes(), proof).is_ok()
    }

    fn locked_grants(&self) -> std::sync::MutexGuard<'_, Grants> {
        self.grants.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub(crate) fn grants(&self) -> Grants {
        self.locked_grants().clone()
    }

    pub(crate) fn permits(&self, token: &[u8; 32]) -> bool {
        !self.active()
            && self
                .locked_grants()
                .get(self.endpoint.name())
                .is_some_and(|expected| expected.ct_eq(token).into())
    }

    pub(crate) fn active(&self) -> bool {
        self.active.load(Ordering::Acquire)
    }

    // No file operation can cross the release of the primary lock.
    pub(crate) fn writing(&self) -> std::io::Result<std::sync::RwLockReadGuard<'_, ()>> {
        let writer = self.files.read().unwrap_or_else(|p| p.into_inner());
        self.active()
            .then_some(writer)
            .ok_or(std::io::ErrorKind::PermissionDenied.into())
    }

    /// The lock of the primary engine of the profile. A release unlocks it
    /// also while a child between fork and exec has a copy of its
    /// descriptor, so a rollback can take it again at once.
    fn claim(&self) -> Result<Option<crate::endpoint::HeldLock>, String> {
        self.endpoint
            .try_hold(&format!("primary-{}.lock", self.key))
    }

    // Only the current owner can release the port. A process with an older
    // release or a different root must leave that owner alone. Ask every
    // earlier engine at once, so that one that does not answer never uses up
    // the deadline of the owner.
    async fn request<M: MailHandover>(&self) -> Option<Previous<M::Snapshot>> {
        self.handover_key.as_ref()?;
        let release = self.endpoint.version()?.to_string();
        let mut others = self.endpoint.others().ok()?;
        others.retain(|ep| ep.earlier_than(&self.endpoint));
        let mut asked = others
            .into_iter()
            .map(|ep| {
                let proof = self.proof(&ep, &release);
                let request = Local::Handover(Handover {
                    mail_handover: Some(1),
                    host_proof: proof,
                    profile: self.key.clone(),
                    release: release.clone(),
                    first: vvorkflow_protocol::FIRST_SESSION_PROTOCOL,
                    protocol: vvorkflow_protocol::PROTOCOL_VERSION,
                });
                async move {
                    let mut ws = connect(&ep, request).await.ok()?;
                    let Message::Text(text) = ws.next().await?.ok()? else {
                        return None;
                    };
                    let (grants, snapshot) = if matches!(text.as_str(), "true" | "false") {
                        (Grants::new(), None)
                    } else if let Ok(grants) = serde_json::from_str::<Grants>(&text) {
                        (grants, None)
                    } else {
                        let snapshot = M::parse_snapshot(&text)?;
                        (read(&mut ws).await.ok()?, Some(snapshot))
                    };
                    Some(Previous {
                        ws,
                        grants,
                        snapshot,
                    })
                }
            })
            .collect::<futures_util::stream::FuturesUnordered<_>>();
        while let Some(answer) = asked.next().await {
            if answer.is_some() {
                return answer;
            }
        }
        None
    }
}

// A client task can outlive the serve loop. Retire its writers before
// the profile lock drops, including on a cancelled server.
impl<M: MailHandover> Drop for Manager<M> {
    fn drop(&mut self) {
        if let Some(profile) = &self.profile {
            profile.active.store(false, Ordering::Release);
            drop(profile.files.write().unwrap_or_else(|p| p.into_inner()));
        }
    }
}

impl<M: MailHandover> Manager<M> {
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
            let deadline = tokio::time::Instant::now() + DEADLINE;
            previous = tokio::time::timeout_at(deadline, profile.request::<M>())
                .await
                .ok()
                .flatten();
            self.primary = profile.claim()?;
            // A previous owner of an earlier release closed its file with no
            // unlock, and a child between fork and exec can briefly retain a
            // copy. Only a positive handover reply permits waiting, within
            // the original handshake deadline.
            if previous.is_some() && self.primary.is_none() {
                let until = deadline.min(tokio::time::Instant::now() + Duration::from_millis(250));
                while self.primary.is_none() && tokio::time::Instant::now() < until {
                    tokio::time::sleep_until(
                        until.min(tokio::time::Instant::now() + Duration::from_millis(10)),
                    )
                    .await;
                    self.primary = profile.claim()?;
                }
            }
        }
        if self.primary.is_none() {
            if let Some(mut old) = previous {
                let _ = timeout(Duration::from_secs(1), send(&mut old.ws, &false)).await;
            }
            // A newer release already runs, or the owner is unavailable.
            if let Some(file) = &self.file {
                (self.enabled, self.preferred) = Preference::read(file)?;
            }
            self.problem = Some(SECONDARY.into());
            return Ok(());
        }
        self.cold = previous.is_none();
        // The new owner keeps the lock and its local work also when the
        // address does not open. The connection manager shows the problem,
        // and a busy address opens at a retry, also while the previous owner
        // still frees the port as it drains.
        self.restore(direct).await;
        if let Some(Previous {
            mut ws,
            snapshot,
            grants,
        }) = previous
        {
            *profile.locked_grants() = grants;
            self.snapshot = snapshot;
            let _ = timeout(Duration::from_secs(1), async {
                send(&mut ws, &true).await?;
                if self.snapshot.is_some() {
                    read::<_, bool>(&mut ws).await?;
                }
                Ok::<(), String>(())
            })
            .await;
        }
        profile.active.store(true, Ordering::Release);
        Ok(())
    }

    pub(super) fn owner_for(&self, claim: &Handover) -> Result<Arc<Profile>, String> {
        let profile = self.profile.clone().ok_or(SECONDARY)?;
        if !profile.active()
            || claim.profile != profile.key
            || !(claim.first..=claim.protocol).contains(&vvorkflow_protocol::PROTOCOL_VERSION)
            || !profile
                .endpoint
                .earlier_than(&profile.endpoint.of_version(&claim.release))
        {
            return Err(SECONDARY.into());
        }
        if (claim.host_proof.is_some() || claim.mail_handover.is_some())
            && !profile.authenticates(claim)
        {
            return Err(SECONDARY.into());
        }
        Ok(profile)
    }

    pub(super) async fn release(
        &mut self,
        claim: Handover,
        direct: &mut Option<DirectListener>,
    ) -> Result<Reply, String> {
        let profile = self.owner_for(&claim)?;
        let token = if claim.host_proof.is_some() {
            Some(random_token().map_err(error)?)
        } else {
            None
        };
        profile.active.store(false, Ordering::Release);
        let writer = profile.clone();
        let drained = tokio::task::spawn_blocking(move || {
            drop(writer.files.write().unwrap_or_else(|p| p.into_inner()));
        });
        let result = match timeout(Duration::from_secs(1), drained).await {
            Ok(Ok(())) => self.release_listener(direct),
            _ => Err("A mail credential is still in use.".into()),
        };
        if result.is_err() {
            profile.active.store(true, Ordering::Release);
        } else if let Some(token) = token {
            let mut grants = profile.locked_grants();
            grants.insert(profile.endpoint.name().into(), token);
            return Ok(Reply::Hosts(grants.clone()));
        }
        result
    }

    fn release_listener(&mut self, direct: &mut Option<DirectListener>) -> Result<Reply, String> {
        // Remove the unconfirmed grants while this engine holds the lock, so
        // the next owner never loads them.
        self.revoke_unconfirmed(direct.as_ref())?;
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
                profile.locked_grants().remove(profile.endpoint.name());
                self.restore(direct).await;
                profile.active.store(true, Ordering::Release);
            }
        }
        Ok(Reply::Done)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    type Manager = super::Manager<crate::mailbox::Mail>;

    // An engine in a temporary folder before its start. It never reads the
    // trust file of this user.
    fn engine(folder: &Path) -> Manager {
        std::fs::create_dir_all(folder.join("config")).unwrap();
        let endpoint = Endpoint::in_folder(folder.join("run"));
        endpoint.prepare().unwrap();
        Manager {
            primary: None,
            cold: true,
            snapshot: None,
            profile: Some(Arc::new(Profile::new(
                &endpoint,
                folder,
                &folder.join("config/x"),
            ))),
            transferring: false,
            retired: None,
            file: Some(folder.join("config/listener.json")),
            preferred: None,
            enabled: false,
            retry: None,
            delay: 1,
            generation: Uuid::new_v4(),
            problem: None,
            root: RealPath::resolve(folder).unwrap(),
            unconfirmed: Vec::new(),
        }
    }

    // An engine with a listener, its own trust file and the primary lock, in
    // a temporary folder.
    async fn primary(folder: &Path) -> (Manager, Option<DirectListener>, PathBuf) {
        let trust = folder.join("direct/trusted.json");
        std::fs::create_dir_all(trust.parent().unwrap()).unwrap();
        std::fs::write(&trust, "[]").unwrap();
        let mut manager = engine(folder);
        let profile = manager.profile.clone().unwrap();
        profile.active.store(true, Ordering::Release);
        manager.primary = profile.claim().unwrap();
        manager.enabled = true;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let direct = DirectListener::new(listener, Device::generate().unwrap(), trust.clone());
        (manager, Some(direct.unwrap()), trust)
    }

    // A copy of the descriptor of the primary lock, as a child between fork
    // and exec has one while another test of the process starts a program.
    fn inherited(manager: &Manager) -> std::fs::File {
        manager
            .primary
            .as_ref()
            .unwrap()
            .file()
            .try_clone()
            .unwrap()
    }

    // A Unix socket path has a short limit, and the macOS TMPDIR is long.
    fn folder() -> tempfile::TempDir {
        #[cfg(unix)]
        return tempfile::tempdir_in("/tmp").unwrap();
        #[cfg(windows)]
        return tempfile::tempdir().unwrap();
    }

    // The access connection that an engine of an earlier release takes
    // first, with its request.
    async fn request(
        listener: &mut crate::Listener,
    ) -> (WebSocketStream<crate::ServerStream>, Local) {
        let stream = listener.accept().await.unwrap();
        let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
        let local = read(&mut ws).await.unwrap();
        (ws, local)
    }

    // The current owner on an earlier endpoint: it holds the lock until the
    // request of the new release, releases its listener, and tells the
    // answer of the new owner.
    fn owner(manager: &Manager, release: &str, linger: bool) -> tokio::task::JoinHandle<bool> {
        let profile = manager.profile.as_ref().unwrap();
        // An earlier release closes the file of its lock with no unlock.
        let lock = profile
            .endpoint
            .try_lock(&format!("primary-{}.lock", profile.key))
            .unwrap()
            .unwrap();
        let mut listener = profile.endpoint.of_version(release).bind().unwrap();
        tokio::spawn(async move {
            let (mut ws, local) = request(&mut listener).await;
            assert!(matches!(local, Local::Handover(_)));
            let inherited = linger.then(|| lock.try_clone().unwrap());
            drop(lock);
            send(&mut ws, &true).await.unwrap();
            if let Some(copy) = inherited {
                tokio::time::sleep(Duration::from_millis(40)).await;
                drop(copy);
            }
            read(&mut ws).await.unwrap()
        })
    }

    /// A change of the shared workspaces runs only on the primary engine,
    /// between its handovers: a secondary engine, also one that released
    /// its listener to a newer engine, refuses it before it runs.
    #[tokio::test]
    async fn only_the_primary_engine_changes_the_shared_workspaces() {
        let ran = Arc::new(AtomicBool::new(false));
        let change = || -> SharingChange {
            let ran = Arc::clone(&ran);
            Box::new(move || {
                ran.store(true, Ordering::Release);
                Ok(())
            })
        };
        let first = folder();
        let mut secondary = engine(first.path());
        let refused = secondary.change(Change::Sharing(change()), &mut None).await;
        assert_eq!(refused.err().as_deref(), Some(SECONDARY));
        assert!(!ran.load(Ordering::Acquire));
        let second = folder();
        let (mut owner, mut direct, _) = primary(second.path()).await;
        let done = owner.change(Change::Sharing(change()), &mut direct).await;
        assert!(matches!(done, Ok(Reply::Done)));
        assert!(ran.swap(false, Ordering::AcqRel));
        assert!(matches!(
            owner.release_listener(&mut direct),
            Ok(Reply::Released(true))
        ));
        let refused = owner.change(Change::Sharing(change()), &mut direct).await;
        assert_eq!(refused.err().as_deref(), Some(SECONDARY));
        assert!(!ran.load(Ordering::Acquire));
    }

    #[tokio::test]
    async fn a_hung_or_crashed_previous_owner_cannot_hold_the_new_owner_after_commit() {
        for hang in [false, true] {
            let dir = folder();
            let mut manager = engine(dir.path());
            let profile = manager.profile.clone().unwrap();
            let lock = profile.claim().unwrap().unwrap();
            let mut listener = profile.endpoint.of_version("0.0.1").bind().unwrap();
            let previous = tokio::spawn(async move {
                let (mut ws, local) = request(&mut listener).await;
                assert!(matches!(
                    local,
                    Local::Handover(Handover {
                        mail_handover: Some(1),
                        ..
                    })
                ));
                drop(lock);
                if hang {
                    let snapshot = crate::mailbox::Mail::default().freeze().await.unwrap();
                    ws.send(Message::text(snapshot)).await.unwrap();
                    send(&mut ws, &Grants::new()).await.unwrap();
                    assert!(read::<_, bool>(&mut ws).await.unwrap());
                    std::future::pending::<()>().await;
                }
            });
            timeout(Duration::from_secs(3), manager.start_primary(&mut None))
                .await
                .unwrap()
                .unwrap();
            assert!(!manager.secondary());
            assert_eq!(manager.snapshot.is_some(), hang);
            assert_eq!(manager.cold, !hang);
            previous.abort();
        }
    }

    #[tokio::test]
    async fn a_request_for_mail_needs_proof_before_any_freeze_or_release() {
        let dir = folder();
        let (mut manager, mut direct, _) = primary(dir.path()).await;
        let mail = Arc::new(crate::mailbox::Mail::default());
        let profile = manager.profile.clone().unwrap();
        for host_proof in [
            None,
            Some(vec![0; 32]),
            profile.proof(&profile.endpoint, "998.0.0"),
        ] {
            let change = Change::Handover(Handover {
                profile: profile.key.clone(),
                release: "999.0.0".into(),
                first: vvorkflow_protocol::FIRST_SESSION_PROTOCOL,
                protocol: vvorkflow_protocol::PROTOCOL_VERSION,
                mail_handover: Some(1),
                host_proof,
            });
            let (reply, rx) = oneshot::channel();
            manager
                .apply(Command { reply, change }, &mut direct, &mail)
                .await;
            assert!(rx.await.unwrap().is_err());
            assert!(profile.active() && !manager.secondary());
            assert!(mail.freeze().await.is_ok());
            mail.finish_transfer(false);
        }
    }

    #[tokio::test]
    async fn a_refused_mail_transfer_restores_the_previous_owner() {
        let dir = folder();
        let (mut manager, mut direct, _) = primary(dir.path()).await;
        // The rollback takes the lock again also while a copy is open.
        let _child = inherited(&manager);
        let mail = Arc::new(crate::mailbox::Mail::default());
        let profile = manager.profile.as_ref().unwrap();
        let claim = Handover {
            host_proof: profile.proof(&profile.endpoint, "999.0.0"),
            profile: profile.key.clone(),
            release: "999.0.0".into(),
            first: vvorkflow_protocol::FIRST_SESSION_PROTOCOL,
            protocol: vvorkflow_protocol::PROTOCOL_VERSION,
            mail_handover: Some(1),
        };
        for change in [Change::Handover(claim), Change::Finish(false)] {
            let (reply, rx) = oneshot::channel();
            manager
                .apply(Command { reply, change }, &mut direct, &mail)
                .await;
            rx.await.unwrap().unwrap();
        }
        assert!(!manager.secondary());
        assert!(manager.profile.as_ref().unwrap().active());
        assert!(mail.freeze().await.is_ok());
        mail.finish_transfer(false);
    }

    #[tokio::test]
    async fn a_brief_copy_of_the_released_lock_does_not_strand_the_successor() {
        let folder = folder();
        let mut manager = engine(folder.path());
        let previous = owner(&manager, "0.0.1", true);
        manager.start_primary(&mut None).await.unwrap();
        assert!(!manager.secondary());
        assert!(previous.await.unwrap());
    }

    // The previous owner can still hold the port for a moment as it
    // drains. The new owner keeps its local work and tries again.
    #[tokio::test]
    async fn a_new_owner_stays_primary_and_retries_when_the_handed_address_is_busy() {
        let folder = folder();
        let mut manager = engine(folder.path());
        let busy = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = busy.local_addr().unwrap();
        let preference = Preference::Remote {
            enabled: true,
            address: Some(address),
        };
        write(manager.file.as_ref().unwrap(), &preference).unwrap();
        let previous = owner(&manager, "0.0.1", false);
        let mut direct = None;
        assert_eq!(manager.start_primary(&mut direct).await, Ok(()));
        assert!(manager.primary.is_some() && !manager.secondary());
        assert!(direct.is_none() && manager.pending());
        let busy = format!("Another process is using {address}.");
        assert_eq!(manager.problem.as_ref(), Some(&busy));
        assert!(previous.await.unwrap(), "the previous owner drains");
    }

    // Only the owner answers. An earlier engine that takes the request and
    // never answers must not use up the deadline of the handover.
    #[tokio::test]
    async fn a_stuck_earlier_engine_does_not_delay_the_handover_of_the_owner() {
        let folder = folder();
        let mut manager = engine(folder.path());
        let profile = manager.profile.clone().unwrap();
        let mut stuck = profile.endpoint.of_version("0.0.2").bind().unwrap();
        let _stuck = tokio::spawn(async move {
            let _taken = request(&mut stuck).await;
            std::future::pending::<()>().await;
        });
        let previous = owner(&manager, "0.0.1", false);
        let mut direct = None;
        assert_eq!(manager.start_primary(&mut direct).await, Ok(()));
        assert!(!manager.cold);
        assert!(manager.primary.is_some(), "{:?}", manager.problem);
        assert!(previous.await.unwrap());
    }

    fn granted(trust: &Path) -> Vec<Entry> {
        serde_json::from_slice(&std::fs::read(trust).unwrap()).unwrap()
    }

    fn peer(address: &str) -> Entry {
        Entry {
            client_only: false,
            name: "peer".into(),
            certificate: Device::generate().unwrap().certificate().into(),
            address: Some(address.parse().unwrap()),
            permissions: Permissions([Permission::Read].into()),
            name_route: None,
        }
    }

    async fn pair(
        manager: &mut Manager,
        direct: &mut Option<DirectListener>,
        entry: &Entry,
    ) -> Uuid {
        let (generation, pairing) = (manager.generation, Uuid::new_v4());
        let pair = Change::Pair {
            generation,
            pairing,
            entry: entry.clone(),
        };
        assert!(manager.change(pair, direct).await.is_ok());
        pairing
    }

    #[tokio::test]
    async fn only_a_proven_successor_gets_a_token_and_a_rollback_revokes_it() {
        let dir = folder();
        let (mut manager, mut direct, _) = primary(dir.path()).await;
        // The rollback takes the lock again also while a copy is open.
        let _child = inherited(&manager);
        let profile = manager.profile.clone().unwrap();
        let release = "999.0.0";
        let request = |host_proof| {
            Change::Handover(Handover {
                profile: profile.key.clone(),
                host_proof,
                mail_handover: None,
                release: release.into(),
                first: vvorkflow_protocol::FIRST_SESSION_PROTOCOL,
                protocol: vvorkflow_protocol::PROTOCOL_VERSION,
            })
        };
        assert!(
            manager
                .change(request(Some(vec![0; 32])), &mut direct)
                .await
                .is_err()
        );
        assert!(profile.active());
        let proof = profile.proof(&profile.endpoint, release);
        let Ok(Reply::Hosts(grants)) = manager.change(request(proof), &mut direct).await else {
            panic!()
        };
        let token = grants[profile.endpoint.name()];
        assert!(profile.permits(&token));
        let mut wrong = token;
        wrong[31] ^= 1;
        assert!(!profile.permits(&wrong));
        manager
            .change(Change::Finish(false), &mut direct)
            .await
            .unwrap();
        assert!(!profile.permits(&token));
        assert!(profile.grants().is_empty());
    }

    async fn hand_over(manager: &mut Manager, direct: &mut Option<DirectListener>) {
        let claim = Handover {
            mail_handover: None,
            host_proof: None,
            profile: manager.profile.as_ref().unwrap().key.clone(),
            release: "999.0.0".into(),
            first: vvorkflow_protocol::FIRST_SESSION_PROTOCOL,
            protocol: vvorkflow_protocol::PROTOCOL_VERSION,
        };
        let released = manager.change(Change::Handover(claim), direct).await;
        assert!(matches!(released, Ok(Reply::Released(true))));
        assert!(manager.secondary());
    }

    #[tokio::test]
    async fn a_handover_waits_for_a_credential_write_in_progress() {
        let dir = folder();
        let (mut manager, mut direct, _) = primary(dir.path()).await;
        let profile = manager.profile.clone().unwrap();
        let (ready, started) = tokio::sync::oneshot::channel();
        let writing = tokio::task::spawn_blocking(move || {
            let _guard = profile.writing().unwrap();
            ready.send(()).unwrap();
            let deadline = std::time::Instant::now() + Duration::from_secs(2);
            while profile.active() && std::time::Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(1));
            }
            assert!(!profile.active());
        });
        started.await.unwrap();
        hand_over(&mut manager, &mut direct).await;
        writing.await.unwrap();
    }

    async fn settle(
        manager: &mut Manager,
        direct: &mut Option<DirectListener>,
        pairing: Uuid,
        saved: bool,
    ) -> Result<Reply, String> {
        manager
            .change(Change::Settle { pairing, saved }, direct)
            .await
    }

    #[tokio::test]
    async fn a_handover_removes_the_grant_of_an_unfinished_pairing() {
        let folder = tempfile::tempdir().unwrap();
        let (mut manager, mut direct, trust) = primary(folder.path()).await;
        let entry = peer("127.0.0.2:7879");
        let pairing = pair(&mut manager, &mut direct, &entry).await;
        assert!(granted(&trust).contains(&entry));
        // The other engine has not confirmed its save yet.
        hand_over(&mut manager, &mut direct).await;
        assert!(!granted(&trust).contains(&entry));
        // The secondary never writes the file, and never reports a success.
        let written = std::fs::read(&trust).unwrap();
        let failed = settle(&mut manager, &mut direct, pairing, false).await;
        assert!(matches!(failed, Ok(Reply::Done)));
        let saved = settle(&mut manager, &mut direct, pairing, true).await;
        assert_eq!(saved.err().as_deref(), Some(EXPIRED));
        assert_eq!(std::fs::read(&trust).unwrap(), written);
    }

    #[tokio::test]
    async fn a_pairing_settles_once_and_a_saved_grant_survives_a_handover() {
        let folder = tempfile::tempdir().unwrap();
        let (mut manager, mut direct, trust) = primary(folder.path()).await;
        let (kept, failed) = (peer("127.0.0.2:7879"), peer("127.0.0.3:7879"));
        let first = pair(&mut manager, &mut direct, &kept).await;
        let second = pair(&mut manager, &mut direct, &failed).await;
        let done = settle(&mut manager, &mut direct, first, true).await;
        assert!(matches!(done, Ok(Reply::Done)));
        let undone = settle(&mut manager, &mut direct, second, false).await;
        assert!(matches!(undone, Ok(Reply::Done)));
        assert!(granted(&trust) == [kept.clone()]);
        hand_over(&mut manager, &mut direct).await;
        assert!(granted(&trust) == [kept]);
    }

    async fn settings(manager: &mut Manager, direct: &mut Option<DirectListener>, action: Action) {
        let changed = manager.change(Change::Settings(action), direct).await;
        assert!(matches!(changed, Ok(Reply::View(_))));
    }

    fn edit(entry: &Entry) -> Action {
        Action::Update {
            id: fingerprint(entry).unwrap(),
            permissions: Permissions([Permission::Read, Permission::Write].into()),
        }
    }

    // The device identifies an unconfirmed grant. An edit of its
    // permissions does not confirm it.
    #[tokio::test]
    async fn an_edited_unconfirmed_grant_goes_at_a_handover_or_a_failed_exchange() {
        let folder = tempfile::tempdir().unwrap();
        let (mut manager, mut direct, trust) = primary(folder.path()).await;
        let (failed, handed) = (peer("127.0.0.2:7879"), peer("127.0.0.3:7879"));
        let pairing = pair(&mut manager, &mut direct, &failed).await;
        pair(&mut manager, &mut direct, &handed).await;
        settings(&mut manager, &mut direct, edit(&failed)).await;
        settings(&mut manager, &mut direct, edit(&handed)).await;
        let undone = settle(&mut manager, &mut direct, pairing, false).await;
        assert!(matches!(undone, Ok(Reply::Done)));
        assert_eq!(granted(&trust).len(), 1);
        hand_over(&mut manager, &mut direct).await;
        assert!(granted(&trust).is_empty());
    }

    // A forgotten device can pair again. The end of its first exchange
    // never removes the grant of the second.
    #[tokio::test]
    async fn the_end_of_an_earlier_exchange_keeps_a_new_pairing_of_the_device() {
        let folder = tempfile::tempdir().unwrap();
        let (mut manager, mut direct, trust) = primary(folder.path()).await;
        let entry = peer("127.0.0.2:7879");
        let earlier = pair(&mut manager, &mut direct, &entry).await;
        let forget = Action::Forget {
            id: fingerprint(&entry).unwrap(),
        };
        settings(&mut manager, &mut direct, forget).await;
        let later = pair(&mut manager, &mut direct, &entry).await;
        let done = settle(&mut manager, &mut direct, later, true).await;
        assert!(matches!(done, Ok(Reply::Done)));
        let stale = settle(&mut manager, &mut direct, earlier, false).await;
        assert!(stale.is_ok());
        assert!(granted(&trust) == [entry]);
    }
}
