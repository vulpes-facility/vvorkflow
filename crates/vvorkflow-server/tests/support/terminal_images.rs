//! The remote terminal connection, including short writes on the wire.

use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use vvorkflow_protocol::{FinishImage, Frame, StageImage, WriteSession};

#[tokio::test(flavor = "multi_thread")]
async fn a_paste_needs_one_live_attachment_and_one_confirmation() {
    let place = place();
    let (server, address) = remote_engine(&place).await;
    let client = EngineClient::remote(address, Token::new(TOKEN).unwrap());
    let mut stream = stream_of(&client);
    client.request(hello()).await.unwrap();
    let created = client.request(create_session()).await.unwrap();
    let id = created["id"].as_str().unwrap().to_owned();
    let png = include_bytes!("../../mail/icon.png");
    let stage = |offset: usize, upload: Option<String>| {
        Request::StageImage(StageImage {
            session: id.clone(),
            upload,
            offset: offset as u32,
            total: png.len() as u32,
            data: STANDARD.encode(&png[offset..]),
        })
    };
    let finish = |token: &str, text: Option<String>| {
        Request::FinishImage(FinishImage {
            session: id.clone(),
            upload: token.into(),
            text,
        })
    };
    let unavailable = client.request(stage(0, None)).await.unwrap_err();
    assert_eq!(unavailable.code, ErrorCode::FailedPrecondition);
    client
        .request(Request::AttachSession(session(&id).into()))
        .await
        .unwrap();
    let mut terminal = Terminal::new(80, 24);
    let screen = next(&mut stream).await;
    answer(&client, &id, &mut terminal, &screen).await;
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
        let frame = next(&mut stream).await;
        client.ack(frame.len());
        if let Some(Frame::Output { bytes, .. }) = Frame::decode(&frame) {
            received.extend_from_slice(bytes);
            answer(&client, &id, &mut terminal, &frame).await;
        }
    }
    let first = client.request(stage(0, None)).await.unwrap();
    assert_eq!(first["received"], 8192);
    assert!(first.get("path").is_none());
    let ticket = first["upload"].as_str().unwrap();
    let last = client
        .request(stage(8192, Some(ticket.into())))
        .await
        .unwrap();
    let path = Path::new(last["path"].as_str().unwrap());
    assert_eq!(std::fs::read(path).unwrap(), png);
    assert!(!path.starts_with(&place.root));
    client.request(finish(ticket, None)).await.unwrap();
    assert!(!path.exists());

    let first = client.request(stage(0, None)).await.unwrap();
    let ticket = first["upload"].as_str().unwrap();
    let last = client
        .request(stage(8192, Some(ticket.into())))
        .await
        .unwrap();
    let path = last["path"].as_str().unwrap();
    let word = format!("\"{path}\"");
    client
        .request(finish(ticket, Some(word.clone())))
        .await
        .unwrap();
    assert!(
        client
            .request(finish(ticket, Some(word.clone())))
            .await
            .is_err()
    );
    assert_eq!(std::fs::read(path).unwrap(), png);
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
    client
        .request(Request::KillSession(session(&id)))
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(15), async {
        while Path::new(path).exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    shutdown(&client).await;
    server.await.unwrap().unwrap();
}
