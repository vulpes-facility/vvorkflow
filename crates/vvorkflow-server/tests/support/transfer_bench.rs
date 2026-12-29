//! Measurement only. The deterministic test covers the shared link clock.
//! Run this test in release mode with --ignored --nocapture on Unix.

use super::*;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Notify;
use tokio::time::{Instant, sleep, sleep_until};
use vvorkflow_protocol::{
    CreateDirectory, Frame, MAX_RANGE, SMALL_BATCH, SmallPut, SmallRead, SmallSource, SmallWrite,
    TransferAbort, TransferBegin, TransferCommit, TransferItem, TransferList, TransferRead,
    TransferReadSmall, WriteSession,
};
use vvorkflow_server::TransferClient;

const DELAY: Duration = Duration::from_millis(25);
const MIB: u64 = 1024 * 1024;

/// Both directions of every socket reserve time on the same wire. Propagation
/// delays overlap. Serialization delays never do. No token bucket or burst.
struct Wire {
    next: Mutex<Instant>,
    limited: bool,
    transfer_bytes: AtomicU64,
    sending: Notify,
}

impl Wire {
    fn new(limited: bool) -> Self {
        Self {
            next: Mutex::new(Instant::now()),
            limited,
            transfer_bytes: AtomicU64::new(0),
            sending: Notify::new(),
        }
    }

    fn arrival(&self, now: Instant, bytes: usize, transfer: bool) -> Instant {
        let mut next = self.next.lock().unwrap();
        let time = if self.limited {
            Duration::from_micros(bytes as u64)
        } else {
            Duration::ZERO
        };
        *next = (*next).max(now) + time;
        if transfer {
            self.transfer_bytes
                .fetch_add(bytes as u64, Ordering::Relaxed);
            if bytes > 4096 {
                self.sending.notify_waiters();
            }
        }
        *next + DELAY
    }

    // Keep the pipe full during propagation. A sleep for each read in the
    // forwarding loop would charge another half RTT for every TCP fragment.
    async fn pipe(
        &self,
        mut input: impl AsyncRead + Unpin,
        mut output: impl AsyncWrite + Unpin,
        transfer: bool,
    ) {
        let (send, mut receive) = mpsc::channel::<(Instant, Vec<u8>)>(128);
        let read = async move {
            let mut block = [0; 16 * 1024];
            while let Ok(n @ 1..) = input.read(&mut block).await {
                let at = self.arrival(Instant::now(), n, transfer);
                if send.send((at, block[..n].to_vec())).await.is_err() {
                    break;
                }
            }
        };
        let write = async move {
            while let Some((at, data)) = receive.recv().await {
                if at > Instant::now() {
                    sleep_until(at).await;
                }
                if output.write_all(&data).await.is_err() {
                    break;
                }
            }
        };
        tokio::join!(read, write);
    }

    async fn proxy(self: &Arc<Self>, engine: String) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let wire = Arc::clone(self);
        tokio::spawn(async move {
            let mut transfer = false;
            while let Ok((app, _)) = listener.accept().await {
                let host = TcpStream::connect(&engine).await.unwrap();
                app.set_nodelay(true).unwrap();
                host.set_nodelay(true).unwrap();
                let wire = Arc::clone(&wire);
                tokio::spawn(async move {
                    let (a, b) = app.into_split();
                    let (c, d) = host.into_split();
                    tokio::join!(wire.pipe(a, d, transfer), wire.pipe(c, b, transfer));
                });
                transfer = true;
            }
        });
        address
    }
}

#[test]
fn terminal_and_transfer_share_the_rate_and_the_round_trip() {
    let wire = Wire::new(true);
    let now = Instant::now();
    assert_eq!(
        wire.arrival(now, 10_000, true),
        now + DELAY + Duration::from_millis(10)
    );
    let key = wire.arrival(now, 100, false);
    assert_eq!(key, now + DELAY + Duration::from_micros(10_100));
    assert_eq!(
        wire.arrival(key, 100, false),
        now + DELAY * 2 + Duration::from_micros(10_200)
    );
    assert_eq!(wire.transfer_bytes.load(Ordering::Relaxed), 10_000);
}

struct Echo<'a> {
    client: &'a EngineClient,
    id: String,
    stream: mpsc::UnboundedReceiver<(Instant, Vec<u8>)>,
}

impl<'a> Echo<'a> {
    async fn start(client: &'a EngineClient, redraw: bool) -> Self {
        let (sink, stream) = mpsc::unbounded_channel();
        client.stream(move |bytes: Vec<u8>| {
            let _ = sink.send((Instant::now(), bytes));
        });
        let created = client.request(create_session()).await.unwrap();
        let id = created["id"].as_str().unwrap().to_owned();
        client
            .request(Request::AttachSession(session(&id).into()))
            .await
            .unwrap();
        let mut echo = Self { client, id, stream };
        // The literal marker does not occur in the command that the shell echoes.
        let command: &[u8] = if redraw {
            b"stty raw -echo && printf '\\101\\103\\113\\041' && exec /bin/sh -c 'while :; do printf \"\\rWorking ... %200s\" .; sleep 0.1; done'\r"
        } else {
            b"stty raw -echo && printf '\\101\\103\\113\\041' && exec /bin/cat\r"
        };
        echo.send(command, b"ACK!").await;
        echo
    }

    async fn redraws(&mut self, work: impl std::future::Future<Output = ()>) {
        // Discard the command and its input budget before the measurement.
        sleep(Duration::from_millis(2100)).await;
        while let Ok((_, frame)) = self.stream.try_recv() {
            self.client.ack(frame.len());
        }
        let mut frames = 0;
        let start = Instant::now();
        tokio::pin!(work);
        loop {
            tokio::select! {
                () = &mut work => break,
                Some((_, frame)) = self.stream.recv() => {
                    self.client.ack(frame.len());
                    if let Some(Frame::Output { .. }) = Frame::decode(&frame) {
                        frames += 1;
                    }
                }
            }
        }
        assert!(frames > 0);
        eprintln!(
            "no keys, {frames} redraw frames, {:.2} frames/s",
            f64::from(frames) / start.elapsed().as_secs_f64()
        );
    }

    async fn send(&mut self, input: &[u8], marker: &[u8]) -> Duration {
        let data = STANDARD.encode(input);
        let start = Instant::now();
        self.client
            .request(Request::WriteSession(WriteSession {
                session: self.id.clone(),
                data,
            }))
            .await
            .unwrap();
        let mut buf = Vec::new();
        tokio::time::timeout(Duration::from_secs(10), async {
            while let Some((when, frame)) = self.stream.recv().await {
                self.client.ack(frame.len());
                if let Some(Frame::Output { bytes, .. }) = Frame::decode(&frame) {
                    buf.extend_from_slice(bytes);
                    if buf.windows(marker.len()).any(|w| w == marker) {
                        return when.duration_since(start);
                    }
                }
            }
            panic!("The shell closed before it echoed a key.");
        })
        .await
        .unwrap()
    }

    async fn samples(&mut self, label: &str) {
        let mut values = Vec::new();
        for i in 0..60 {
            // Vary the phase relative to the parts on both connections.
            sleep(Duration::from_millis(3 + (i * 13 % 21))).await;
            values.push(self.send(b"q", b"q").await);
        }
        values.sort();
        eprintln!(
            "{label} echo p50 {:?}, p95 {:?}, max {:?}",
            values[29], values[56], values[59]
        );
    }
}

async fn download(
    client: &mut TransferClient,
    tree: &str,
    size: u64,
    stop: &AtomicBool,
    wire: &Wire,
) {
    let mut offset = 0;
    let mut revision = None;
    let bytes = wire.transfer_bytes.load(Ordering::Relaxed);
    let mut largest = 0;
    let start = Instant::now();
    while offset < size && !stop.load(Ordering::Relaxed) {
        let before = wire.transfer_bytes.load(Ordering::Relaxed);
        let part = client
            .read(TransferRead {
                worktree: tree.to_owned(),
                path: "large".into(),
                offset: offset.to_string(),
                length: MAX_RANGE,
                revision,
            })
            .await
            .unwrap();
        assert_eq!(part.size, size.to_string());
        let on_wire = wire.transfer_bytes.load(Ordering::Relaxed) - before;
        largest = largest.max(on_wire);
        let body = STANDARD.decode(part.data).unwrap();
        assert!(!body.is_empty() && body.iter().all(|byte| *byte == 0));
        revision = Some(part.revision);
        offset += body.len() as u64;
    }
    let seconds = start.elapsed().as_secs_f64();
    let sent = wire.transfer_bytes.load(Ordering::Relaxed) - bytes;
    eprintln!(
        "download {offset} bytes in {seconds:.3}s, payload {:.3} MB/s, wire {:.3} MB/s, max exchange {largest} bytes",
        offset as f64 / seconds / 1e6,
        sent as f64 / seconds / 1e6
    );
    if offset < size {
        client
            .abort_read(vvorkflow_protocol::TransferAbortRead {
                worktree: tree.to_owned(),
                token: revision.unwrap(),
            })
            .await
            .unwrap();
    }
}

async fn upload(
    client: &mut TransferClient,
    tree: &str,
    size: u64,
    stop: &AtomicBool,
    wire: &Wire,
    name: &str,
) {
    let payload = vec![37_u8; MAX_RANGE as usize];
    let mut offset = 0;
    let bytes = wire.transfer_bytes.load(Ordering::Relaxed);
    let mut largest = 0;
    let start = Instant::now();
    let upload = client
        .begin(TransferBegin {
            worktree: tree.into(),
            path: name.into(),
            size: size.to_string(),
            execute: 0,
        })
        .await
        .unwrap()
        .upload;
    while offset < size && !stop.load(Ordering::Relaxed) {
        let before = wire.transfer_bytes.load(Ordering::Relaxed);
        let length = u64::from(client.budget()).min(size - offset);
        client
            .write(tree, &upload, offset, &payload[..length as usize])
            .await
            .unwrap();
        largest = largest.max(wire.transfer_bytes.load(Ordering::Relaxed) - before);
        offset += length;
    }
    if offset == size {
        client
            .commit(TransferCommit {
                worktree: tree.into(),
                upload,
                name: None,
            })
            .await
            .unwrap();
    } else {
        client
            .abort(TransferAbort {
                worktree: tree.into(),
                upload,
            })
            .await
            .unwrap();
    }
    let seconds = start.elapsed().as_secs_f64();
    let sent = wire.transfer_bytes.load(Ordering::Relaxed) - bytes;
    eprintln!(
        "upload {offset} bytes in {seconds:.3}s, payload {:.3} MB/s, wire {:.3} MB/s, max exchange {largest} bytes",
        offset as f64 / seconds / 1e6,
        sent as f64 / seconds / 1e6
    );
}

async fn small_uploads(client: &mut TransferClient, tree: &str) {
    let start = Instant::now();
    client
        .mkdir(CreateDirectory {
            worktree: tree.into(),
            path: "received".into(),
        })
        .await
        .unwrap();
    for group in (0..1000).collect::<Vec<_>>().chunks(SMALL_BATCH) {
        let files = group
            .iter()
            .map(|i| SmallPut {
                path: format!("received/{i}"),
                data: STANDARD.encode([7; 4096]),
                execute: 0,
            })
            .collect::<Vec<_>>();
        let mut rest = files.as_slice();
        while !rest.is_empty() {
            let result = client.put_next(tree, rest, |_| {}).await.unwrap();
            assert!(!result.writes.is_empty());
            assert!(result.writes.iter().all(|v| *v == SmallWrite::Stored));
            rest = &rest[result.writes.len()..];
        }
    }
    eprintln!("1000 uploads including mkdir, {:?}", start.elapsed());
}

async fn small(client: &mut TransferClient, tree: &str) {
    let start = Instant::now();
    let mut sources = Vec::new();
    let mut cursor = None;
    loop {
        let page = client
            .list(TransferList {
                worktree: tree.to_owned(),
                path: "small".into(),
                children: true,
                cursor,
            })
            .await
            .unwrap();
        for entry in page.items {
            let TransferItem::File { name, size } = entry else {
                panic!("{entry:?}");
            };
            sources.push(SmallSource {
                path: format!("small/{name}"),
                size: size.parse().unwrap(),
            });
        }
        cursor = page.cursor;
        if cursor.is_none() {
            break;
        }
    }
    assert_eq!(sources.len(), 1000);
    for group in sources.chunks(SMALL_BATCH) {
        let answer = client
            .read_small(TransferReadSmall {
                worktree: tree.to_owned(),
                sources: group.to_vec(),
            })
            .await
            .unwrap();
        for file in answer.reads {
            let SmallRead::File { data } = file else {
                panic!("{file:?}");
            };
            assert_eq!(STANDARD.decode(data).unwrap(), [7; 4096]);
        }
    }
    eprintln!(
        "1000 downloads including enumeration, {:?}",
        start.elapsed()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "real time, local release measurement with a PTY and a simulated 50 ms RTT"]
async fn measure_transfer() {
    for (limited, sending) in [(false, true), (true, true), (false, false), (true, false)] {
        eprintln!("50 ms RTT, 1 MB/s shared limit = {limited}, upload = {sending}");
        let place = place();
        let folder = place.root.join("demo");
        std::fs::create_dir_all(folder.join("small")).unwrap();
        let size = if limited { 6 * MIB } else { 96 * MIB };
        let large = std::fs::File::create(folder.join("large")).unwrap();
        large.set_len(size).unwrap();
        if !limited && !sending {
            for i in 0..1000 {
                std::fs::write(folder.join(format!("small/{i}")), [7; 4096]).unwrap();
            }
        }
        let (server, address) = remote_engine(&place).await;
        let wire = Arc::new(Wire::new(limited));
        let address = wire.proxy(address).await;
        let client = EngineClient::remote(address, Token::new(TOKEN).unwrap());
        let opened = client
            .request(Request::OpenFolder(OpenFolder {
                path: folder
                    .canonicalize()
                    .unwrap()
                    .to_string_lossy()
                    .into_owned(),
                ..Default::default()
            }))
            .await
            .unwrap();
        let tree = opened["worktrees"][0]["path"].as_str().unwrap();
        let mut transfer = client
            .transfer_target()
            .await
            .unwrap()
            .connect()
            .await
            .unwrap();
        let stop = AtomicBool::new(false);
        if sending {
            upload(&mut transfer, tree, size, &stop, &wire, "received.bin").await;
            assert_eq!(
                std::fs::metadata(folder.join("received.bin"))
                    .unwrap()
                    .len(),
                size
            );
            if !limited {
                small_uploads(&mut transfer, tree).await;
                assert_eq!(
                    std::fs::read(folder.join("received/999")).unwrap(),
                    [7; 4096]
                );
            }
        } else {
            download(&mut transfer, tree, size, &stop, &wire).await;
            if !limited {
                small(&mut transfer, tree).await;
            }
        }

        let mut agent = Echo::start(&client, true).await;
        eprintln!("agent-like output, no keys");
        if sending {
            agent
                .redraws(upload(
                    &mut transfer,
                    tree,
                    size,
                    &stop,
                    &wire,
                    "redraw.bin",
                ))
                .await;
        } else {
            agent
                .redraws(download(&mut transfer, tree, size, &stop, &wire))
                .await;
        }
        client
            .request(Request::KillSession(session(&agent.id)))
            .await
            .unwrap();
        drop(agent);
        let mut echo = Echo::start(&client, false).await;
        echo.samples("idle").await;
        sleep(Duration::from_millis(2100)).await;
        let writing = wire.sending.notified();
        let keys = async {
            writing.await;
            eprintln!(
                "first idle key during a part {:?}",
                echo.send(b"f", b"f").await
            );
            echo.samples("loaded").await;
            stop.store(true, Ordering::Relaxed);
        };
        if sending {
            tokio::join!(
                keys,
                upload(&mut transfer, tree, size, &stop, &wire, "loaded.bin")
            );
        } else {
            tokio::join!(keys, download(&mut transfer, tree, size, &stop, &wire));
        }
        assert!(stop.load(Ordering::Relaxed));
        client
            .request(Request::KillSession(session(&echo.id)))
            .await
            .unwrap();
        drop(transfer);
        shutdown(&client).await;
        server.await.unwrap().unwrap();
    }
}
