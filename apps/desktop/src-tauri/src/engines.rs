//! The engines of the connection manager (`docs/architecture.md`, "Remote
//! access", "Connection manager"): the remote engines that the user added,
//! in a file of the app, and their tokens, in the credential store of the
//! system. The web UI never gets a token back.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use vvorkflow_protocol::{EngineError, ErrorCode};
use vvorkflow_server::{Credential, Token, access, direct_address, validate_certificate};

pub const PEER: &str = "peer-";

/// The service of the tokens in the credential store.
const SERVICE: &str = vvorkflow_server::PROFILE_DIR;

/// A remote engine that the user added. Its token is not here.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteEngine {
    pub id: String,
    pub name: String,
    /// A pinned wss:// address or a loopback forward.
    pub address: String,
}

/// The remote engines, and the one that the app uses: none for the local
/// engine.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineList {
    pub engines: Vec<RemoteEngine>,
    pub current: Option<String>,
    /// Only the live catalog reports a failed automatic credential read.
    #[serde(skip_deserializing, skip_serializing_if = "Vec::is_empty")]
    pub unavailable_credentials: Vec<String>,
    #[serde(skip_deserializing, skip_serializing_if = "Vec::is_empty")]
    pub open_engines: Vec<String>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub remote_enabled: Option<bool>,
    /// Only the live catalog reports a trust file that the app cannot read,
    /// whose paired devices are then not in the list.
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub paired_problem: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Prompt {
    Never,
    Allow,
}

/// Where the tokens are kept.
pub trait Secrets: Send + Sync {
    fn set(&self, id: &str, token: &str) -> Result<(), String>;
    fn get(&self, id: &str, prompt: Prompt) -> Result<String, String>;
    fn delete(&self, id: &str) -> Result<(), String>;
}

/// The credential store of the system: the Keychain on macOS, the Credential
/// Manager on Windows, and the Secret Service on Linux.
pub struct SystemSecrets;

// keyring uses the file-based Keychain on macOS. Its interaction setting
// applies to the process. Serialize all our accesses and restore the old
// setting as soon as the synchronous call returns, including on failure.
#[cfg(target_os = "macos")]
fn with_keychain<T>(
    prompt: Prompt,
    operation: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    use security_framework::os::macos::keychain::SecKeychain;
    static LOCK: Mutex<()> = Mutex::new(());
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _quiet = if prompt == Prompt::Never
        && SecKeychain::user_interaction_allowed().map_err(|e| e.to_string())?
    {
        Some(SecKeychain::disable_user_interaction().map_err(|e| e.to_string())?)
    } else {
        None
    };
    operation()
}

fn credential<T>(
    id: &str,
    prompt: Prompt,
    operation: impl FnOnce(keyring::Entry) -> Result<T, keyring::Error>,
) -> Result<T, String> {
    let run = || {
        keyring::Entry::new(SERVICE, id)
            .and_then(operation)
            .map_err(|e| e.to_string())
    };
    #[cfg(target_os = "macos")]
    return with_keychain(prompt, run);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = prompt;
        run()
    }
}

impl Secrets for SystemSecrets {
    fn set(&self, id: &str, token: &str) -> Result<(), String> {
        credential(id, Prompt::Allow, |entry| entry.set_password(token))
    }

    fn get(&self, id: &str, prompt: Prompt) -> Result<String, String> {
        credential(id, prompt, |entry| entry.get_password())
    }

    fn delete(&self, id: &str) -> Result<(), String> {
        credential(id, Prompt::Allow, |entry| entry.delete_credential())
    }
}

/// The engines of the connection manager, and the file that keeps them.
pub struct Engines {
    file: PathBuf,
    list: Mutex<EngineList>,
    // Only validated credentials for this launch. Never serialize them.
    credentials: Mutex<HashMap<String, Option<Credential>>>,
    secrets: Box<dyn Secrets>,
    pub(crate) mail_sync: tokio::sync::Mutex<()>,
    pub(crate) change: tokio::sync::Mutex<()>,
}

fn error(code: ErrorCode, message: String) -> EngineError {
    EngineError { code, message }
}

/// A new id of a remote engine, which no earlier engine had: the local
/// backups of its workspaces, its token, and its approved worktrees are kept
/// by this id (`docs/architecture/workspaces.md`, "Workspace backups"). An
/// engine of an earlier version keeps its id.
fn new_id() -> Result<String, EngineError> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|failure| {
        error(
            ErrorCode::FailedPrecondition,
            format!("The app cannot make the id of the engine: {failure}."),
        )
    })?;
    Ok(bytes.iter().fold(String::from("remote-"), |mut id, byte| {
        id.push_str(&format!("{byte:02x}"));
        id
    }))
}

impl Engines {
    /// The engines of `file`. A file that is missing or that the app cannot
    /// read gives no remote engine, and the local engine.
    pub fn load(file: PathBuf, secrets: Box<dyn Secrets>) -> Engines {
        let list = std::fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Engines {
            file,
            list: Mutex::new(list),
            credentials: Mutex::default(),
            secrets,
            mail_sync: Default::default(),
            change: Default::default(),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, EngineList> {
        self.list
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn list(&self) -> EngineList {
        self.lock().clone()
    }

    pub fn clear_credentials(&self) {
        self.credentials.lock().unwrap().clear();
    }

    /// Paired routes are derived from the daemon's grants. They never need
    /// a second record or a credential-store write on the accepting computer.
    /// It reads the trust file, so it runs off the async threads
    /// ([`crate::blocking::run`]).
    pub fn catalog(&self) -> EngineList {
        let mut result = self.list();
        result.unavailable_credentials = self
            .credentials
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, value)| value.is_none())
            .map(|(id, _)| id.clone())
            .collect();
        with_peers(result, access::peers())
    }

    /// The engine `id`. A paired device that is not in a trust file that the
    /// app cannot read gives the error of the read (`failedPrecondition`).
    pub fn find(&self, id: &str) -> Result<RemoteEngine, EngineError> {
        let list = if id.starts_with(PEER) {
            self.catalog()
        } else {
            self.list()
        };
        find_in(list, id)
    }

    /// Keep the trusted public certificate or the loopback bearer in the
    /// credential store. The stored tag prevents a change of transport.
    pub fn add(&self, name: &str, address: &str, token: &str) -> Result<RemoteEngine, EngineError> {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 64 {
            return Err(error(
                ErrorCode::InvalidArgument,
                "The name must have 1 to 64 characters.".to_owned(),
            ));
        }
        let address = checked_address(address)?;
        let invalid = |message| error(ErrorCode::InvalidArgument, message);
        let (value, credential) = if address.starts_with("wss://") {
            validate_certificate(token.trim()).map_err(invalid)?;
            (
                format!("device:{}", token.trim()),
                Credential::Direct(token.trim().to_owned()),
            )
        } else {
            (
                token.to_owned(),
                Credential::Loopback(Token::new(token).map_err(invalid)?),
            )
        };
        let id = new_id()?;
        // No other engine has the new id, so the store needs no lock.
        self.secrets.set(&id, &value).map_err(|message| {
            error(
                ErrorCode::FailedPrecondition,
                format!("The credential store refuses the credential: {message}"),
            )
        })?;
        let engine = RemoteEngine {
            id,
            name: name.to_owned(),
            address,
        };
        let saved = {
            let mut list = self.lock();
            let mut next = list.clone();
            next.engines.push(engine.clone());
            self.save(&next).map(|()| {
                *list = next;
                self.credentials
                    .lock()
                    .unwrap()
                    .insert(engine.id.clone(), Some(credential));
            })
        };
        if let Err(failure) = saved {
            let _ = self.secrets.delete(&engine.id);
            return Err(failure);
        }
        Ok(engine)
    }

    /// Removes a remote engine and its token.
    ///
    /// Refuses the engine that the app uses (`failedPrecondition`): the user
    /// first picks another one. Refuses an unknown engine (`notFound`).
    pub fn remove(&self, id: &str) -> Result<(), EngineError> {
        {
            let mut list = self.lock();
            if list.current.as_deref() == Some(id) {
                return Err(error(
                    ErrorCode::FailedPrecondition,
                    "The first window of the app opens on this engine.".to_owned(),
                ));
            }
            let mut next = list.clone();
            next.engines.retain(|engine| engine.id != id);
            if next.engines.len() == list.engines.len() {
                return Err(error(
                    ErrorCode::NotFound,
                    format!("No engine has the id {id}."),
                ));
            }
            self.save(&next)?;
            *list = next;
            self.credentials.lock().unwrap().remove(id);
        }
        // A token that stays in the store is no risk: no later engine gets
        // this id.
        let _ = self.secrets.delete(id);
        Ok(())
    }

    /// Picks the engine that the app uses from its next start: a remote
    /// engine, or none for the local engine. Refuses an unknown engine
    /// (`notFound`).
    pub fn select(&self, id: Option<&str>) -> Result<(), EngineError> {
        if let Some(id) = id {
            self.find(id)?;
        }
        let mut list = self.lock();
        let mut next = list.clone();
        next.current = id.map(str::to_owned);
        self.save(&next)?;
        *list = next;
        Ok(())
    }

    /// Makes the local engine the engine of the next start when it is `id`,
    /// a saved engine or a paired device that the owner removes, so that no
    /// start looks for it.
    pub fn unselect(&self, id: &str) -> Result<(), EngineError> {
        if self.list().current.as_deref() == Some(id) {
            self.select(None)?;
        }
        Ok(())
    }

    pub(crate) fn target(
        &self,
        engine: &RemoteEngine,
        prompt: Prompt,
    ) -> Result<(String, Credential), EngineError> {
        let address = checked_address(&engine.address)?;
        let missing = |message: String| {
            error(
                ErrorCode::FailedPrecondition,
                format!(
                    "Check the credential for {} ({message}). Remove the engine and add it again.",
                    engine.name
                ),
            )
        };
        if let Some(id) = engine.id.strip_prefix(PEER) {
            let peer = access::peers()
                .map_err(missing)?
                .into_iter()
                .find(|p| p.id == id && format!("wss://{}", p.address) == address)
                .ok_or_else(|| missing("This device is no longer paired".into()))?;
            return Ok((address, Credential::Direct(peer.certificate)));
        }
        let saved = self.credentials.lock().unwrap().get(&engine.id).cloned();
        if let Some(Some(saved)) = saved {
            if matches!(saved, Credential::Direct(_)) != address.starts_with("wss://") {
                return Err(missing("The connection type changed".into()));
            }
            return Ok((address, saved));
        }
        // The store can be slow or wait for the user, so the read holds no
        // lock: the list and the other credentials stay free.
        let value = self.secrets.get(&engine.id, prompt).map_err(|message| {
            self.remember(&engine.id, None);
            error(ErrorCode::FailedPrecondition, format!(
                "Cannot read the credential for {} ({message}). Retry access in Settings > Engine.",
                engine.name
            ))
        })?;
        let auth = if address.starts_with("wss://") {
            let pin = value
                .strip_prefix("device:")
                .ok_or_else(|| missing("Missing device certificate".into()))?;
            validate_certificate(pin).map_err(missing)?;
            Credential::Direct(pin.to_owned())
        } else {
            Credential::Loopback(Token::new(&value).map_err(missing)?)
        };
        self.remember(&engine.id, Some(auth.clone()));
        Ok((address, auth))
    }

    // Keep a read only for an engine that is still in the list, so that a
    // removal during the read leaves nothing behind.
    fn remember(&self, id: &str, credential: Option<Credential>) {
        let list = self.lock();
        if list.engines.iter().any(|engine| engine.id == id) {
            self.credentials
                .lock()
                .unwrap()
                .insert(id.to_owned(), credential);
        }
    }

    pub fn current(&self) -> Result<Option<(String, Credential)>, EngineError> {
        let id = self.lock().current.clone();
        id.as_deref()
            .map(|id| self.target(&self.find(id)?, Prompt::Never))
            .transpose()
    }

    /// A missing credential disables mail for that address only.
    pub(crate) fn mail_targets(&self) -> Vec<(String, Credential)> {
        self.list()
            .engines
            .iter()
            .filter_map(|engine| self.target(engine, Prompt::Never).ok())
            .collect()
    }

    /// Writes the list to a new file, and then puts it in the place of the
    /// file, so that a stop of the app leaves the old list or the new one.
    fn save(&self, list: &EngineList) -> Result<(), EngineError> {
        let failed = |message: std::io::Error| {
            error(
                ErrorCode::FailedPrecondition,
                format!(
                    "The app cannot keep the engines in {}: {message}.",
                    self.file.display()
                ),
            )
        };
        if let Some(folder) = self.file.parent() {
            std::fs::create_dir_all(folder).map_err(failed)?;
        }
        let next = self.file.with_extension("json.new");
        let bytes = serde_json::to_vec_pretty(list)
            .map_err(std::io::Error::other)
            .map_err(failed)?;
        std::fs::write(&next, bytes).map_err(failed)?;
        std::fs::rename(&next, &self.file).map_err(failed)
    }
}

/// `list` with the paired devices of `peers`, or with the error of a trust
/// file that the app cannot read, which the caller shows: a corrupt file is
/// not a file with no device.
fn with_peers(mut list: EngineList, peers: Result<Vec<access::Peer>, String>) -> EngineList {
    match peers {
        Ok(peers) => {
            list.engines
                .extend(peers.into_iter().map(|peer| RemoteEngine {
                    id: format!("{PEER}{}", peer.id),
                    name: peer.name,
                    address: format!("wss://{}", peer.address),
                }));
        }
        Err(problem) => {
            list.paired_problem =
                Some(format!("The app cannot read the paired devices: {problem}"));
        }
    }
    list
}

fn find_in(list: EngineList, id: &str) -> Result<RemoteEngine, EngineError> {
    let problem = list.paired_problem.filter(|_| id.starts_with(PEER));
    list.engines
        .into_iter()
        .find(|e| e.id == id)
        .ok_or_else(|| match problem {
            Some(problem) => error(ErrorCode::FailedPrecondition, problem),
            None => error(ErrorCode::NotFound, format!("No engine has the id {id}.")),
        })
}

fn checked_address(text: &str) -> Result<String, EngineError> {
    let Some(address) = text.trim().strip_prefix("wss://") else {
        return loopback_address(text);
    };
    let socket = direct_address(address).map_err(|e| error(ErrorCode::InvalidArgument, e))?;
    Ok(format!("wss://{socket}"))
}

/// Keep the spelling of a valid address for the connection manager.
pub fn loopback_address(text: &str) -> Result<String, EngineError> {
    let text = text.trim();
    vvorkflow_server::loopback_endpoint(text)
        .map_err(|reason| error(ErrorCode::InvalidArgument, reason.to_owned()))?;
    Ok(text.to_owned())
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    use super::{
        EngineList, Engines, Prompt, Secrets, SystemSecrets, checked_address, loopback_address,
    };

    /// The tokens in memory, for a test.
    #[derive(Clone, Default)]
    struct MemorySecrets {
        values: Arc<Mutex<HashMap<String, String>>>,
        reads: Arc<Mutex<Vec<Prompt>>>,
    }

    impl Secrets for MemorySecrets {
        fn set(&self, id: &str, token: &str) -> Result<(), String> {
            self.map().insert(id.to_owned(), token.to_owned());
            Ok(())
        }

        fn get(&self, id: &str, prompt: Prompt) -> Result<String, String> {
            self.reads.lock().unwrap().push(prompt);
            self.map()
                .get(id)
                .cloned()
                .ok_or_else(|| "No token.".to_owned())
        }

        fn delete(&self, id: &str) -> Result<(), String> {
            self.map().remove(id);
            Ok(())
        }
    }

    impl MemorySecrets {
        fn map(&self) -> std::sync::MutexGuard<'_, HashMap<String, String>> {
            self.values
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
        }
    }

    const TOKEN: &str = "0123456789abcdefghijklmnopqrstuvwxyz-_ABCDEF";

    fn engines(folder: &tempfile::TempDir) -> Engines {
        Engines::load(
            folder.path().join("config").join("engines.json"),
            Box::new(MemorySecrets::default()),
        )
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn only_the_automatic_read_disables_keychain_dialogs() {
        use security_framework::os::macos::keychain::SecKeychain;
        let allowed = || SecKeychain::user_interaction_allowed().unwrap();
        let previous = allowed();
        let failed: Result<(), String> = super::with_keychain(Prompt::Never, || {
            assert!(!allowed());
            Err("locked".into())
        });
        assert!(failed.is_err());
        super::with_keychain(Prompt::Allow, || {
            assert_eq!(allowed(), previous);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn a_restart_reads_the_pin_once_without_a_prompt_and_retries_after_a_refusal() {
        let folder = tempfile::tempdir().unwrap();
        let store = MemorySecrets::default();
        let start = || Engines::load(folder.path().join("engines.json"), Box::new(store.clone()));
        let device = vvorkflow_server::Device::generate().unwrap();
        let first = start();
        let host = first
            .add("Host", "wss://192.0.2.1:7879", device.certificate())
            .unwrap();
        first.select(Some(&host.id)).unwrap();
        assert_eq!(first.mail_targets().len(), 1);
        assert!(store.reads.lock().unwrap().is_empty());
        drop(first);

        let restarted = start();
        let (_, vvorkflow_server::Credential::Direct(pin)) = restarted.current().unwrap().unwrap()
        else {
            panic!("missing pin")
        };
        assert_eq!(pin, device.certificate());
        assert_eq!(restarted.mail_targets().len(), 1);
        assert_eq!(restarted.mail_targets().len(), 1);
        assert_eq!(*store.reads.lock().unwrap(), [Prompt::Never]);
        restarted.select(None).unwrap();
        drop(restarted);

        let local = start();
        assert!(local.current().unwrap().is_none());
        let pin = store.map().remove(&host.id).unwrap();
        assert!(local.mail_targets().is_empty());
        assert_eq!(local.catalog().unavailable_credentials, [host.id.as_str()]);
        store.set(&host.id, &pin).unwrap();
        local.target(&host, Prompt::Allow).unwrap();
        assert!(local.catalog().unavailable_credentials.is_empty());
        assert_eq!(local.mail_targets().len(), 1);
        assert_eq!(
            *store.reads.lock().unwrap(),
            [Prompt::Never, Prompt::Never, Prompt::Allow]
        );
        local.remove(&host.id).unwrap();
        let replacement = local.add("Other", "localhost:7878", TOKEN).unwrap();
        assert_ne!(replacement.id, host.id);
        assert_eq!(local.mail_targets()[0].0, "localhost:7878");
        local.clear_credentials();
        assert_eq!(local.mail_targets().len(), 1);
        assert_eq!(store.reads.lock().unwrap().last(), Some(&Prompt::Never));
    }

    /// The credential store of the system keeps a token, gives it back, and
    /// forgets it. The test writes to the store of the user, so it runs only
    /// with `VVORKFLOW_SYSTEM_SECRETS`, which CI sets on macOS and Windows.
    #[test]
    fn the_credential_store_of_the_system_keeps_a_token() {
        if std::env::var_os("VVORKFLOW_SYSTEM_SECRETS").is_none() {
            eprintln!("VVORKFLOW_SYSTEM_SECRETS is not set: the test does nothing.");
            return;
        }
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let id = format!("test-{}-{nanos}", std::process::id());
        let store = SystemSecrets;
        store.set(&id, TOKEN).unwrap();
        assert_eq!(store.get(&id, Prompt::Never).unwrap(), TOKEN);
        store.set(&id, &TOKEN.to_lowercase()).unwrap();
        assert_eq!(store.get(&id, Prompt::Never).unwrap(), TOKEN.to_lowercase());
        store.delete(&id).unwrap();
        assert!(store.get(&id, Prompt::Never).is_err());
    }

    #[test]
    fn a_new_engine_never_takes_the_id_of_an_earlier_one() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("config").join("engines.json");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        // An engine of an earlier version keeps its id, and so its backups.
        std::fs::write(
            &file,
            r#"{"engines":[{"id":"1","name":"Old","address":"localhost:7878"}],"current":"1"}"#,
        )
        .unwrap();
        let engines = Engines::load(file, Box::new(MemorySecrets::default()));
        assert_eq!(engines.find("1").unwrap().name, "Old");
        engines.select(None).unwrap();
        engines.remove("1").unwrap();
        let mut seen = vec!["1".to_owned()];
        for name in ["First", "Second", "Third"] {
            let engine = engines.add(name, "localhost:7879", TOKEN).unwrap();
            assert!(!seen.contains(&engine.id), "{} came back", engine.id);
            assert!(!engine.id.starts_with(super::PEER), "{}", engine.id);
            engines.remove(&engine.id).unwrap();
            seen.push(engine.id);
        }
    }

    #[test]
    fn mail_follows_registered_engines_independently_of_the_visible_workspace() {
        let folder = tempfile::tempdir().unwrap();
        let engines = engines(&folder);
        let remote = engines.add("Windows", "localhost:7878", TOKEN).unwrap();
        assert_eq!(engines.mail_targets()[0].0, "localhost:7878");
        engines.select(Some(&remote.id)).unwrap();
        assert_eq!(engines.mail_targets().len(), 1);
        engines.select(None).unwrap();
        engines.remove(&remote.id).unwrap();
        assert!(engines.mail_targets().is_empty());
    }

    #[test]
    fn only_a_port_on_the_loopback_interface_is_an_address() {
        for address in [
            "127.0.0.1:7878",
            "127.0.0.2:7878",
            "[::1]:7878",
            "localhost:7878",
        ] {
            assert_eq!(loopback_address(address).unwrap(), address);
        }
        for address in [
            "192.168.0.10:7878",
            "example.com:7878",
            "0.0.0.0:7878",
            "127.0.0.1",
            "127.0.0.1:0",
            "localhost:x",
            "[::]:7878",
        ] {
            assert!(loopback_address(address).is_err(), "{address}");
        }
    }

    #[test]
    fn a_direct_address_keeps_a_host_name_and_a_token_address_stays_on_loopback() {
        for (text, saved) in [
            ("wss://Build-Box:7879", "wss://build-box:7879"),
            (
                "wss://host.tail1234.ts.net:7879",
                "wss://host.tail1234.ts.net:7879",
            ),
            ("wss://100.64.0.2:7879", "wss://100.64.0.2:7879"),
            (
                "wss://[fd7a:115c:a1e0::1]:7879",
                "wss://[fd7a:115c:a1e0::1]:7879",
            ),
        ] {
            assert_eq!(checked_address(text).unwrap(), saved);
        }
        for text in [
            "wss://0.0.0.0:7879",
            "wss://build-box",
            "wss://10.1:7879",
            "build-box:7879",
        ] {
            assert!(checked_address(text).is_err(), "{text}");
        }
    }

    #[test]
    fn an_engine_keeps_its_token_apart_and_stays_after_a_start() {
        let folder = tempfile::tempdir().unwrap();
        let first = engines(&folder);
        let engine = first.add(" Build box ", "127.0.0.1:7878", TOKEN).unwrap();
        assert_eq!(engine.name, "Build box");
        assert_eq!(first.current().unwrap().map(|(address, _)| address), None);
        first.select(Some(&engine.id)).unwrap();
        let (address, vvorkflow_server::Credential::Loopback(token)) =
            first.current().unwrap().unwrap()
        else {
            panic!("missing loopback credential")
        };
        assert_eq!(
            (address.as_str(), token.header()),
            ("127.0.0.1:7878", format!("Bearer {TOKEN}"))
        );

        // The file has no token, and a new start reads the same list.
        let file =
            std::fs::read_to_string(folder.path().join("config").join("engines.json")).unwrap();
        assert!(!file.contains(TOKEN));
        let again = Engines::load(
            folder.path().join("config").join("engines.json"),
            Box::new(MemorySecrets::default()),
        );
        assert_eq!(again.list(), first.list());
        // Without its token in the store, the engine is an error.
        assert!(again.current().is_err());
    }

    #[test]
    fn a_saved_address_must_still_be_local_before_reading_its_token() {
        let folder = tempfile::tempdir().unwrap();
        let engines = engines(&folder);
        let remote = engines.add("Lab", "localhost:7878", TOKEN).unwrap();
        engines.select(Some(&remote.id)).unwrap();
        let file = folder.path().join("config").join("engines.json");
        let mut list = engines.list();
        list.engines[0].address = "192.0.2.1:7878".to_owned();
        std::fs::write(&file, serde_json::to_vec(&list).unwrap()).unwrap();
        let reopened = Engines::load(file, Box::new(MemorySecrets::default()));
        assert_eq!(
            reopened.current().unwrap_err().code,
            vvorkflow_protocol::ErrorCode::InvalidArgument
        );
        assert!(reopened.mail_targets().is_empty());
    }

    #[test]
    fn a_direct_engine_keeps_its_identity_when_it_moves_and_rejects_downgrades() {
        let folder = tempfile::tempdir().unwrap();
        let engines = engines(&folder);
        let peer = vvorkflow_server::Device::generate().unwrap();
        let address = "wss://192.0.2.1:7879";
        assert!(engines.add("Host", address, TOKEN).is_err());
        assert!(
            engines
                .add("Host", "wss://[::]:7879", peer.certificate())
                .is_err()
        );
        let host = engines.add("Host", address, peer.certificate()).unwrap();
        engines.select(Some(&host.id)).unwrap();
        engines.lock().engines[0].address = "wss://[2001:db8::1]:7879".into();
        let (_, vvorkflow_server::Credential::Direct(pin)) = engines.current().unwrap().unwrap()
        else {
            panic!("missing pin")
        };
        assert_eq!(pin, peer.certificate());
        assert_eq!(engines.mail_targets().len(), 1);
        engines.lock().engines[0].address = "localhost:7879".into();
        assert!(engines.current().is_err());
        assert!(engines.mail_targets().is_empty());
    }

    #[test]
    fn the_engine_in_use_stays_until_the_user_picks_another() {
        let folder = tempfile::tempdir().unwrap();
        let engines = engines(&folder);
        let engine = engines.add("Build box", "localhost:7878", TOKEN).unwrap();
        let other = engines.add("Lab", "[::1]:9000", TOKEN).unwrap();
        assert_ne!(engine.id, other.id);
        engines.select(Some(&engine.id)).unwrap();
        assert!(engines.remove(&engine.id).is_err());
        assert!(engines.select(Some("unknown")).is_err());
        engines.select(None).unwrap();
        engines.remove(&engine.id).unwrap();
        assert_eq!(
            engines.list(),
            EngineList {
                engines: vec![other],
                ..Default::default()
            }
        );
        assert!(engines.remove(&engine.id).is_err());
    }

    // A removal clears the engine of the next start only when it is that
    // engine, for a saved engine as for a paired device.
    #[test]
    fn a_removed_engine_is_never_the_engine_of_the_next_start() {
        let folder = tempfile::tempdir().unwrap();
        let engines = engines(&folder);
        let engine = engines.add("Build box", "localhost:7878", TOKEN).unwrap();
        engines.select(Some(&engine.id)).unwrap();
        engines.unselect("peer-other").unwrap();
        assert_eq!(engines.list().current.as_deref(), Some(engine.id.as_str()));
        engines.unselect(&engine.id).unwrap();
        assert_eq!(engines.list().current, None);
        assert_eq!(self::engines(&folder).list().current, None);
    }

    /// A credential store that blocks each operation that `slow` names,
    /// such as a Keychain that waits for the user, until the test releases
    /// it.
    #[derive(Clone)]
    struct SlowSecrets {
        store: MemorySecrets,
        slow: Arc<Mutex<Option<(&'static str, String)>>>,
        started: Arc<Mutex<std::sync::mpsc::Sender<()>>>,
        release: Arc<Mutex<std::sync::mpsc::Receiver<()>>>,
    }

    impl SlowSecrets {
        fn new() -> (
            Self,
            std::sync::mpsc::Receiver<()>,
            std::sync::mpsc::Sender<()>,
        ) {
            let (started, waiting) = std::sync::mpsc::channel();
            let (release, released) = std::sync::mpsc::channel();
            let secrets = SlowSecrets {
                store: MemorySecrets::default(),
                slow: Arc::default(),
                started: Arc::new(Mutex::new(started)),
                release: Arc::new(Mutex::new(released)),
            };
            (secrets, waiting, release)
        }

        // The id "*" names each id.
        fn wait(&self, operation: &'static str, id: &str) {
            let slow = self.slow.lock().unwrap().clone();
            if slow.is_some_and(|(op, slow)| op == operation && (slow == "*" || slow == id)) {
                let _ = self.started.lock().unwrap().send(());
                let _ = self.release.lock().unwrap().recv();
            }
        }
    }

    impl Secrets for SlowSecrets {
        fn set(&self, id: &str, token: &str) -> Result<(), String> {
            self.wait("set", id);
            self.store.set(id, token)
        }

        fn get(&self, id: &str, prompt: Prompt) -> Result<String, String> {
            self.wait("get", id);
            self.store.get(id, prompt)
        }

        fn delete(&self, id: &str) -> Result<(), String> {
            self.wait("delete", id);
            self.store.delete(id)
        }
    }

    /// Runs `check` on another thread, and fails if it waits. The time limit
    /// only stops a test that would wait forever.
    fn goes_on<T: Send + 'static>(check: impl FnOnce() -> T + Send + 'static) -> T {
        let (done, result) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = done.send(check());
        });
        result
            .recv_timeout(std::time::Duration::from_secs(10))
            .expect("the call never waits for the credential store")
    }

    // The app picks the engine of its first window at start. The credential
    // store can be slow or wait for the user, so that read MUST NOT hold the
    // thread that starts the app.
    #[test]
    fn a_slow_credential_store_never_holds_the_start_of_the_app() {
        use super::super::workbenches;
        let folder = tempfile::tempdir().unwrap();
        let settings = folder.path().join("settings.json");
        let listener = r#"{"enabled":true,"address":"127.0.0.1:7879"}"#;
        std::fs::write(settings.with_file_name("listener.json"), listener).unwrap();
        let (secrets, started, release) = SlowSecrets::new();
        let file = folder.path().join("engines.json");
        let engines = Arc::new(Engines::load(file, Box::new(secrets.clone())));
        let remote = engines.add("Remote", "localhost:7878", TOKEN).unwrap();
        engines.select(Some(&remote.id)).unwrap();
        engines.clear_credentials();
        *secrets.slow.lock().unwrap() = Some(("get", remote.id.clone()));
        let (opened, window) = std::sync::mpsc::channel();
        goes_on(move || {
            let pick = move || workbenches::picked(&engines, &settings, false);
            let open = move |(engine, current): workbenches::Picked| {
                let _ = opened.send((engine.is_ok(), current));
            };
            workbenches::first(pick, open).unwrap();
        });
        started.recv().unwrap();
        release.send(()).unwrap();
        assert_eq!(window.recv().unwrap(), (true, Some(remote.id)));
    }

    // The folders of the command line open on the local engine, also when
    // the window was last on a remote engine; an engine that is gone gives
    // the local engine, and a saved engine whose credential the app cannot
    // read stays the engine of the window, which shows the error.
    #[test]
    fn the_first_window_takes_the_local_engine_for_folders_and_for_a_gone_engine() {
        use super::super::workbenches;
        let folder = tempfile::tempdir().unwrap();
        let settings = folder.path().join("settings.json");
        let listener = r#"{"enabled":true,"address":"127.0.0.1:7879"}"#;
        std::fs::write(settings.with_file_name("listener.json"), listener).unwrap();
        let saved = engines(&folder);
        let remote = saved.add("Remote", "localhost:7878", TOKEN).unwrap();
        saved.select(Some(&remote.id)).unwrap();
        let picked = |engines: &Engines, folders| {
            let (engine, current) = workbenches::picked(engines, &settings, folders);
            (engine.is_ok(), current)
        };
        assert_eq!(picked(&saved, false), (true, Some(remote.id.clone())));
        assert_eq!(picked(&saved, true), (true, None));

        // A new start with no credential in the store keeps the engine and
        // its error, and does not start the local engine.
        let file = folder.path().join("config").join("engines.json");
        let reopened = Engines::load(file.clone(), Box::new(MemorySecrets::default()));
        assert_eq!(picked(&reopened, false), (false, Some(remote.id.clone())));

        // The list names an engine that is gone.
        let mut list: EngineList = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        list.engines.clear();
        std::fs::write(&file, serde_json::to_vec(&list).unwrap()).unwrap();
        let gone = Engines::load(file, Box::new(MemorySecrets::default()));
        assert_eq!(gone.list().current, Some(remote.id));
        assert_eq!(picked(&gone, false), (true, None));
    }

    // The connection manager reads the list while another call waits for
    // the credential store. A slow read, write or removal in the store MUST
    // NOT hold the list or a saved credential.
    #[test]
    fn a_slow_credential_store_holds_neither_the_list_nor_a_saved_credential() {
        let folder = tempfile::tempdir().unwrap();
        let (secrets, started, release) = SlowSecrets::new();
        let file = folder.path().join("engines.json");
        let engines = Arc::new(Engines::load(file, Box::new(secrets.clone())));
        let slow = engines.add("Slow", "localhost:7878", TOKEN).unwrap();
        let saved = engines.add("Saved", "localhost:7879", TOKEN).unwrap();
        engines.clear_credentials();
        engines.target(&saved, Prompt::Never).unwrap();
        let check = |engines: &Arc<Engines>, saved: &super::RemoteEngine| {
            let (engines, saved) = (Arc::clone(engines), saved.clone());
            goes_on(move || {
                assert_eq!(engines.list().engines.len(), 2);
                assert!(engines.target(&saved, Prompt::Never).is_ok());
            });
        };

        *secrets.slow.lock().unwrap() = Some(("get", slow.id.clone()));
        let mail = {
            let engines = Arc::clone(&engines);
            std::thread::spawn(move || engines.mail_targets())
        };
        started.recv().unwrap();
        check(&engines, &saved);
        release.send(()).unwrap();
        assert_eq!(mail.join().unwrap().len(), 2);

        *secrets.slow.lock().unwrap() = Some(("set", "*".into()));
        let added = {
            let engines = Arc::clone(&engines);
            std::thread::spawn(move || engines.add("New", "localhost:7880", TOKEN))
        };
        started.recv().unwrap();
        check(&engines, &saved);
        release.send(()).unwrap();
        let added = added.join().unwrap().unwrap();

        *secrets.slow.lock().unwrap() = Some(("delete", added.id.clone()));
        let removed = {
            let engines = Arc::clone(&engines);
            std::thread::spawn(move || engines.remove(&added.id))
        };
        started.recv().unwrap();
        check(&engines, &saved);
        release.send(()).unwrap();
        removed.join().unwrap().unwrap();
    }

    // A trust file that the app cannot read is not a file with no device:
    // the list keeps the saved engines and gives the error, and a paired
    // device gives that error, not `notFound`, which would read as a device
    // that is gone.
    #[test]
    fn a_trust_file_that_the_app_cannot_read_reaches_the_caller() {
        use vvorkflow_protocol::ErrorCode;
        let saved = || EngineList {
            engines: vec![super::RemoteEngine {
                id: "remote-1".into(),
                name: "Saved".into(),
                address: "localhost:7878".into(),
            }],
            ..EngineList::default()
        };
        let peer = vvorkflow_server::access::Peer {
            id: "abc".into(),
            name: "Laptop".into(),
            address: "192.0.2.1:7879".parse().unwrap(),
            certificate: String::new(),
            permissions: vvorkflow_server::Permissions::default(),
        };
        let paired = super::with_peers(saved(), Ok(vec![peer]));
        assert_eq!(paired.paired_problem, None);
        assert_eq!(paired.engines[1].id, "peer-abc");
        assert_eq!(paired.engines[1].address, "wss://192.0.2.1:7879");
        assert_eq!(super::find_in(paired, "peer-abc").unwrap().name, "Laptop");

        let broken = super::with_peers(saved(), Err("expected value".into()));
        assert_eq!(broken.engines, saved().engines);
        let problem = broken.paired_problem.clone().unwrap();
        assert!(problem.contains("expected value"), "{problem}");
        let json = serde_json::to_value(&broken).unwrap();
        assert_eq!(json["pairedProblem"], problem.as_str());
        let refused = super::find_in(broken.clone(), "peer-abc").unwrap_err();
        assert_eq!(
            (refused.code, refused.message),
            (ErrorCode::FailedPrecondition, problem)
        );
        // A saved engine does not depend on the trust file.
        assert_eq!(
            super::find_in(broken.clone(), "remote-1").unwrap().name,
            "Saved"
        );
        assert_eq!(
            super::find_in(broken, "remote-2").unwrap_err().code,
            ErrorCode::NotFound
        );
        let json = serde_json::to_value(saved()).unwrap();
        assert!(json.get("pairedProblem").is_none(), "{json}");
    }

    #[test]
    fn a_wrong_name_address_or_token_is_refused() {
        let folder = tempfile::tempdir().unwrap();
        let engines = engines(&folder);
        assert!(engines.add(" ", "127.0.0.1:7878", TOKEN).is_err());
        assert!(
            engines
                .add(&"x".repeat(65), "127.0.0.1:7878", TOKEN)
                .is_err()
        );
        assert!(engines.add("Box", "10.0.0.1:7878", TOKEN).is_err());
        assert!(engines.add("Box", "127.0.0.1:7878", "short").is_err());
        assert!(engines.list().engines.is_empty());
    }
}
