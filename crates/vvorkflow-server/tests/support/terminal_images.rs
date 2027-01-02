//! The remote terminal connection, including short writes on the wire.

use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use vvorkflow_protocol::{FinishImage, Frame, StageImage, WriteSession};

const PNG: &[u8] = include_bytes!("../../mail/icon.png");

fn stage(id: &str, offset: usize, upload: Option<String>) -> Request {
    Request::StageImage(StageImage {
        session: id.to_owned(),
        upload,
        offset: offset as u32,
        total: PNG.len() as u32,
        data: STANDARD.encode(&PNG[offset..]),
    })
}

fn finish(id: &str, ticket: &str, text: Option<String>) -> Request {
    Request::FinishImage(FinishImage {
        session: id.to_owned(),
        upload: ticket.into(),
        text,
    })
}

async fn ready(client: &EngineClient, stream: &mut mpsc::UnboundedReceiver<Vec<u8>>) -> String {
    client.request(hello()).await.unwrap();
    let created = client.request(create_session()).await.unwrap();
    let id = created["id"].as_str().unwrap().to_owned();
    let unavailable = client.request(stage(&id, 0, None)).await.unwrap_err();
    assert_eq!(unavailable.code, ErrorCode::FailedPrecondition);
    client
        .request(Request::AttachSession(session(&id).into()))
        .await
        .unwrap();
    let mut terminal = Terminal::new(80, 24);
    let screen = next(stream).await;
    answer(client, &id, &mut terminal, &screen).await;
    client.ack(screen.len());
    // The command that the shell echoes does not contain the marker.
    #[cfg(unix)]
    let start = "stty raw -echo && printf '\\033[?2004himage-\\162eady' && exec /bin/cat\r";
    #[cfg(windows)]
    let start = "powershell.exe -NoProfile -NonInteractive -Command \"[Console]::Write([char]27 + '[?2004h' + 'image-' + 'ready'); [Console]::ReadLine()\"\r";
    client
        .request(Request::WriteSession(WriteSession {
            session: id.clone(),
            data: STANDARD.encode(start),
        }))
        .await
        .unwrap();
    let mut received = Vec::new();
    while !received.windows(11).any(|s| s == b"image-ready") {
        let frame = next(stream).await;
        client.ack(frame.len());
        if let Some(Frame::Output { bytes, .. }) = Frame::decode(&frame) {
            received.extend_from_slice(bytes);
            answer(client, &id, &mut terminal, &frame).await;
        }
    }
    id
}

async fn image(client: &EngineClient, id: &str) -> (String, String) {
    let first = client.request(stage(id, 0, None)).await.unwrap();
    assert_eq!(first["received"], 8192);
    assert!(first.get("path").is_none());
    let ticket = first["upload"].as_str().unwrap();
    let last = client
        .request(stage(id, 8192, Some(ticket.into())))
        .await
        .unwrap();
    let path = last["path"].as_str().unwrap();
    assert_eq!(std::fs::read(path).unwrap(), PNG);
    (ticket.to_owned(), path.to_owned())
}

async fn removed(path: &str) {
    tokio::time::timeout(Duration::from_secs(15), async {
        while Path::new(path).exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
}

async fn end(client: &EngineClient, id: &str, stream: &mut mpsc::UnboundedReceiver<Vec<u8>>) {
    client
        .request(Request::KillSession(session(id)))
        .await
        .unwrap();
    // Kill acknowledges the request before the shell necessarily exits.
    loop {
        let frame = next(stream).await;
        if frame.first() == Some(&b'{') {
            let message: Value = serde_json::from_slice(&frame).unwrap();
            if message["event"] == "session.ended" && message["params"]["session"] == id {
                return;
            }
        } else {
            client.ack(frame.len());
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_paste_needs_one_live_attachment_and_one_confirmation() {
    let place = place();
    let (server, address) = remote_engine(&place).await;
    let client = EngineClient::remote(address, Token::new(TOKEN).unwrap());
    let mut stream = stream_of(&client);
    let id = ready(&client, &mut stream).await;
    let (ticket, path) = image(&client, &id).await;
    assert!(!Path::new(&path).starts_with(&place.root));
    client.request(finish(&id, &ticket, None)).await.unwrap();
    assert!(!Path::new(&path).exists());

    let (ticket, path) = image(&client, &id).await;
    let word = format!("\"{path}\"");
    client
        .request(finish(&id, &ticket, Some(word.clone())))
        .await
        .unwrap();
    assert!(
        client
            .request(finish(&id, &ticket, Some(word.clone())))
            .await
            .is_err()
    );
    assert_eq!(std::fs::read(&path).unwrap(), PNG);
    #[cfg(unix)]
    {
        let expected = format!("\x1b[200~{word}\x1b[201~");
        let mut echo = Vec::new();
        while echo.len() < expected.len() {
            let frame = next(&mut stream).await;
            client.ack(frame.len());
            if let Some(Frame::Output { bytes, .. }) = Frame::decode(&frame) {
                echo.extend_from_slice(bytes);
            }
        }
        assert_eq!(echo, expected.as_bytes());
    }
    end(&client, &id, &mut stream).await;
    removed(&path).await;
    shutdown(&client).await;
    server.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn losing_write_disposes_the_pending_image_but_keeps_the_terminal() {
    use vvorkflow_server::{
        Device, DirectAddress, DirectClient, DirectListener, serve_with_direct,
    };
    let place = place();
    let engine = Arc::new(Engine::new(&place.root).unwrap());
    let endpoint = endpoint(&place);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let host = Device::generate().unwrap();
    let pin = host.certificate().to_owned();
    let device = Device::generate().unwrap();
    let file = place.runtime.join("trusted.json");
    let grant = |permissions: &[&str]| {
        let temp = place.runtime.join("new");
        let data = json!([{"certificate": device.certificate(), "permissions": permissions}]);
        std::fs::write(&temp, data.to_string()).unwrap();
        std::fs::rename(temp, &file).unwrap();
    };
    grant(&["terminal", "files.read", "files.write"]);
    let direct = DirectListener::new(listener, host, file.clone()).unwrap();
    let server = tokio::spawn(async move {
        serve_with_direct(&endpoint, engine, Limits::default(), None, Some(direct)).await
    });
    let connect = || {
        EngineClient::direct(
            DirectClient::new(&device, DirectAddress::try_from(address).unwrap(), &pin).unwrap(),
        )
    };

    let client = connect();
    let mut stream = stream_of(&client);
    let id = ready(&client, &mut stream).await;
    let (ticket, kept) = image(&client, &id).await;
    client
        .request(finish(&id, &ticket, Some(format!("\"{kept}\""))))
        .await
        .unwrap();
    let (pending, staged) = image(&client, &id).await;
    grant(&["terminal", "files.read"]);
    while !String::from_utf8_lossy(&next(&mut stream).await).contains("connection.closed") {}
    removed(&staged).await;
    assert_eq!(std::fs::read(&kept).unwrap(), PNG);

    let resumed = connect();
    let mut stream = stream_of(&resumed);
    resumed
        .request(Request::AttachSession(session(&id).into()))
        .await
        .unwrap();
    for request in [
        stage(&id, 0, None),
        finish(&id, &pending, Some(format!("\"{staged}\""))),
    ] {
        assert_eq!(
            resumed.request(request).await.unwrap_err().code,
            ErrorCode::PermissionDenied
        );
    }
    resumed
        .request(Request::WriteSession(WriteSession {
            session: id.clone(),
            data: STANDARD.encode("text"),
        }))
        .await
        .unwrap();
    end(&resumed, &id, &mut stream).await;
    removed(&kept).await;
    shutdown(&client_only(&place)).await;
    server.await.unwrap().unwrap();
}

/// The user can cancel while a part is in flight and paste again
/// immediately. The first upload still has a reservation when B starts.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_discard_and_the_next_paste_take_turns_on_the_same_connection() {
    let place = place();
    let (server, address) = remote_engine(&place).await;
    let client = EngineClient::remote(address, Token::new(TOKEN).unwrap());
    let mut stream = stream_of(&client);
    let id = ready(&client, &mut stream).await;
    // A partial small image needs no bandwidth probes before its first part.
    let start = || {
        client.request(Request::StageImage(StageImage {
            session: id.clone(),
            upload: None,
            offset: 0,
            total: 2048,
            data: STANDARD.encode(&PNG[..512]),
        }))
    };
    let mut pending = start().await.unwrap();
    for _ in 0..32 {
        let discard = finish(&id, pending["upload"].as_str().unwrap(), None);
        let (next, released) = tokio::join!(start(), client.request(discard));
        released.unwrap();
        pending = next.unwrap();
    }
    client
        .request(finish(&id, pending["upload"].as_str().unwrap(), None))
        .await
        .unwrap();
    let (ticket, path) = image(&client, &id).await;
    client.request(finish(&id, &ticket, None)).await.unwrap();
    assert!(!Path::new(&path).exists());
    end(&client, &id, &mut stream).await;
    shutdown(&client).await;
    server.await.unwrap().unwrap();
}
