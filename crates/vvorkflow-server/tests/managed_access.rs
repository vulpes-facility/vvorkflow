//! A desktop-managed daemon with its own home, identity and runtime.
//! Windows Credential Manager does not use HOME, so never use it in this test.
#![cfg(unix)]
use std::{
    path::Path,
    process::{Child, Command},
    sync::Arc,
    time::Duration,
};
use tokio::{
    sync::oneshot,
    time::{sleep, timeout},
};
use vvorkflow_protocol::{
    CreateSession, Hello, ListProjects, PROTOCOL_VERSION, Request, SessionRef,
};
use vvorkflow_server::{
    Device, DirectClient, Endpoint, EngineClient, Permission, Permissions,
    access::{self, Action, Review},
};

struct Server(Child);
impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
async fn engine(home: &Path, endpoint: &Endpoint) -> Server {
    let server = Server(
        Command::new(env!("CARGO_BIN_EXE_vvorkflow-server"))
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("HOME", home)
            .env("XDG_RUNTIME_DIR", home)
            .env("VVORKFLOW_ROOT", home.join("projects"))
            .arg("--app-settings")
            .arg(home.join("config/settings.json"))
            .spawn()
            .unwrap(),
    );
    timeout(Duration::from_secs(5), async {
        while access::settings(endpoint, Action::Read).await.is_err() {
            sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    server
}
fn review() -> (
    Review,
    oneshot::Receiver<access::Prompt>,
    oneshot::Sender<Permissions>,
) {
    let (prompt, shown) = oneshot::channel();
    let (approve, answer) = oneshot::channel();
    (Review { prompt, answer }, shown, approve)
}
fn hello() -> Request {
    Request::Hello(Hello {
        protocol: PROTOCOL_VERSION,
    })
}

async fn exchange(
    ep: &Endpoint,
    address: &str,
    device: &Arc<Device>,
    approve: bool,
) -> Option<String> {
    let (host, host_code, allow) = review();
    let local = ep.clone();
    let waiting = tokio::spawn(async move { access::receive(&local, host).await });
    // Give the local socket a turn before the network request.
    sleep(Duration::from_millis(100)).await;
    let (guest, guest_code, confirm) = review();
    let remote = device.clone();
    let target = address.to_owned();
    let dial = tokio::spawn(async move { access::pair(&remote, &target, guest).await });
    let host = host_code.await.unwrap();
    let guest = guest_code.await.unwrap();
    assert_eq!(host.code, guest.code);
    assert_eq!(host.code.len(), 9);
    assert!(
        access::settings(ep, Action::Read)
            .await
            .unwrap()
            .devices
            .is_empty()
    );
    confirm.send(Permissions::default()).unwrap();
    if !approve {
        drop(allow);
        assert!(waiting.await.unwrap().is_err());
        assert!(dial.await.unwrap().is_err());
        assert!(
            access::settings(ep, Action::Read)
                .await
                .unwrap()
                .devices
                .is_empty()
        );
        return None;
    }
    allow.send(Permissions([Permission::Mail].into())).unwrap();
    waiting.await.unwrap().unwrap();
    Some(dial.await.unwrap().unwrap())
}

#[tokio::test]
async fn direct_desktop_pairing_needs_both_approvals_and_preserves_sessions() {
    timeout(Duration::from_secs(30), async {
        let base = tempfile::tempdir_in("/tmp").unwrap();
        let home = base.path();
        std::fs::create_dir(home.join("projects")).unwrap();
        let ep = Endpoint::in_folder(home.join("vvorkflow"));
        let server = engine(home, &ep).await;
        let local = EngineClient::new(ep.clone(), || panic!("engine is running"));
        let created = local
            .request(Request::CreateSession(CreateSession {
                columns: 80,
                rows: 24,
                workspace: Some("demo".into()),
                profile: None,
                worktree: None,
            }))
            .await
            .unwrap();
        let session = created["id"].as_str().unwrap();
        let device = Arc::new(Device::generate().unwrap());
        let change = |address| access::settings(&ep, Action::Bind { address });
        assert!(
            access::settings(&ep, Action::Read)
                .await
                .unwrap()
                .address
                .is_none()
        );
        assert!(change(Some("0.0.0.0:7879".into())).await.is_err());
        let addr = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap();
        let address = addr.to_string();
        assert_eq!(
            change(Some(address.clone()))
                .await
                .unwrap()
                .address
                .as_ref(),
            Some(&address)
        );
        let (review, _, _) = review();
        assert!(access::pair(&device, &address, review).await.is_err());
        exchange(&ep, &address, &device, false).await;
        let peer = exchange(&ep, &address, &device, true).await.unwrap();
        let remote = || EngineClient::direct(DirectClient::new(&device, addr, &peer).unwrap());
        assert!(
            remote()
                .request(hello())
                .await
                .unwrap_err()
                .message
                .contains("workbench")
        );
        let paired = access::settings(&ep, Action::Read).await.unwrap();
        assert_eq!(paired.devices.len(), 1);
        let update = |permissions| {
            access::settings(
                &ep,
                Action::Update {
                    id: device.fingerprint().unwrap(),
                    permissions,
                },
            )
        };
        update(Permissions([Permission::Read].into()))
            .await
            .unwrap();
        let client = remote();
        client
            .request(Request::ListProjects(ListProjects {}))
            .await
            .unwrap();
        change(None).await.unwrap();
        assert!(client.request(hello()).await.is_err());
        local
            .request(Request::KillSession(SessionRef {
                session: session.into(),
            }))
            .await
            .unwrap();
        change(Some(address.clone())).await.unwrap();
        drop(local);
        drop(server);
        let _restarted = engine(home, &ep).await;
        assert_eq!(
            access::settings(&ep, Action::Read).await.unwrap().address,
            Some(address)
        );
        remote().request(hello()).await.unwrap();
        assert!(
            update(Permissions::default())
                .await
                .unwrap()
                .devices
                .is_empty()
        );
        assert!(remote().request(hello()).await.is_err());
        change(None).await.unwrap();
    })
    .await
    .expect("Pairing did not finish");
}
