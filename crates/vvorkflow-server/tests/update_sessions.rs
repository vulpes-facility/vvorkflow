//! The terminals of released engines after an update of the app, with each
//! engine as a real process (`docs/architecture/engine.md`, "Engine
//! versions"). The programs in `VVORKFLOW_EARLIER_ENGINES`, a list like
//! `PATH` from the oldest release to the last one, start one after the other
//! with one settings file, as updates of the app start them, and each keeps
//! a terminal. Then the engine of this commit takes over, and the client of
//! this commit does each operation of a terminal in each of them.
//!
//! Only CI sets the variable: on Windows an engine finds some folders of the
//! user through the system and not through its environment, so the temporary
//! folder of the test does not isolate it. Without the variable, the test
//! does nothing. The releases are release builds, and a debug engine has
//! another profile, so the test runs with `--release`.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio::time::{sleep, timeout};
use vvorkflow_protocol::{EngineError, ErrorCode, Request};
use vvorkflow_server::{Endpoint, EngineClient, EngineRouter, local_engines};

/// The time for one step, such as the start of a shell on a busy runner.
const STEP: Duration = Duration::from_secs(60);

/// The first releases with these protocols, which the primary engine needs
/// for the request (`CLEAR_SESSION_PROTOCOL`, `SESSION_IMAGE_PROTOCOL`).
const CLEARS: semver::Version = semver::Version::new(0, 17, 0);
const TAKES_IMAGES: semver::Version = semver::Version::new(0, 23, 0);

/// What the shell of each system runs, and what only its answer shows.
#[cfg(unix)]
mod shell {
    pub const SUM: [&str; 2] = ["echo $((6000+12))\r", "6012"];
    pub const PASTE: [&str; 3] = ["echo $((7000+1))\recho $((7000+2))\r", "7001", "7002"];
    pub const KOREAN: [&str; 2] = ["k=한글; echo \"k-$k-\"\r", "k-한글-"];
    pub const SIZE: &str = "stty size\r";
    pub const LAST: [&str; 2] = ["echo $((8000+8))\r", "8008"];
}
#[cfg(windows)]
mod shell {
    pub const SUM: [&str; 2] = ["set /a 6000+12\r", "6012"];
    pub const PASTE: [&str; 3] = ["set /a 7000+1\rset /a 7000+2\r", "7001", "7002"];
    pub const KOREAN: [&str; 2] = ["set k=한글\recho k-%k%-\r", "k-한글-"];
    pub const SIZE: &str = "mode con\r";
    pub const LAST: [&str; 2] = ["set /a 8000+8\r", "8008"];
}

/// A home of its own for the engines of the test, with a short path, so that
/// the path of each socket fits.
struct Home {
    base: tempfile::TempDir,
}

impl Home {
    fn new() -> Home {
        #[cfg(unix)]
        let base = tempfile::tempdir_in("/tmp").unwrap();
        #[cfg(windows)]
        let base = tempfile::tempdir().unwrap();
        for folder in ["projects", "config"] {
            std::fs::create_dir(base.path().join(folder)).unwrap();
        }
        Home { base }
    }

    fn endpoint(&self) -> Endpoint {
        Endpoint::in_folder(self.base.path().join(vvorkflow_server::PROFILE_DIR))
    }

    /// The command of a desktop engine: the app gives it its settings file,
    /// which names the profile that the engines hand over.
    fn command(&self, program: &Path) -> Command {
        let home = self.base.path();
        let mut command = Command::new(program);
        command
            .arg("--app-settings")
            .arg(home.join("config").join("settings.json"))
            .env("VVORKFLOW_ROOT", home.join("projects"))
            .env_remove("VVORKFLOW_REMOTE_PORT")
            .env_remove("VVORKFLOW_TOKEN")
            .env_remove("VVORKFLOW_DIRECT_ADDR")
            .stdin(Stdio::null())
            .stdout(Stdio::null());
        for name in ["HOME", "XDG_RUNTIME_DIR", "LOCALAPPDATA", "APPDATA"] {
            command.env(name, home);
        }
        command
    }

    /// A window of the app of this commit, which starts the engine of this
    /// commit when none listens.
    fn window(&self) -> Window {
        let (program, settings) = (
            PathBuf::from(env!("CARGO_BIN_EXE_vvorkflow-server")),
            self.command(Path::new("")),
        );
        let router = EngineRouter::new(self.endpoint(), move || {
            let mut command = Command::new(&program);
            command.args(settings.get_args());
            for (name, value) in settings.get_envs() {
                match value {
                    Some(value) => command.env(name, value),
                    None => command.env_remove(name),
                };
            }
            command
        });
        let (sink, stream) = mpsc::unbounded_channel();
        router.stream(move |bytes: Vec<u8>| {
            let _ = sink.send(bytes);
        });
        Window { router, stream }
    }
}

/// The engine process of a release, which the test stops when it fails.
struct Release {
    process: Child,
    endpoint: Endpoint,
    version: semver::Version,
    session: String,
}

impl Drop for Release {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

impl Release {
    /// Starts the engine of a release, and a terminal in it.
    async fn start(home: &Home, program: &Path, known: &HashSet<String>) -> Release {
        let process = home.command(program).spawn().unwrap();
        // The names of its files tell its version.
        let any = home.endpoint().of_version("none");
        let endpoint = timeout(STEP, async {
            loop {
                let found = any.others().unwrap_or_default();
                for endpoint in found {
                    if !known.contains(endpoint.name()) && endpoint.connect().await.is_ok() {
                        return endpoint;
                    }
                }
                sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("{} listens", program.display()));
        let version = endpoint.name().strip_prefix("engine-").unwrap();
        let mut release = Release {
            process,
            version: version.parse().unwrap(),
            session: String::new(),
            endpoint,
        };
        let app = EngineClient::of_user(release.endpoint.clone());
        let created = app
            .request(request(
                "session.create",
                json!({"columns": 80, "rows": 24}),
            ))
            .await
            .unwrap();
        release.session = created["id"].as_str().unwrap().to_owned();
        release
    }

    async fn stops(&mut self) {
        timeout(STEP, async {
            while self.process.try_wait().unwrap().is_none() {
                sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("the engine {} stops", self.version));
    }
}

fn request(method: &str, params: Value) -> Request {
    serde_json::from_value(json!({"method": method, "params": params})).unwrap()
}

/// A window of the app: the client of this commit, and its stream.
struct Window {
    router: EngineRouter,
    stream: mpsc::UnboundedReceiver<Vec<u8>>,
}

impl Window {
    async fn ask(&self, method: &str, params: Value) -> Result<Value, EngineError> {
        timeout(STEP, self.router.request(request(method, params)))
            .await
            .unwrap_or_else(|_| panic!("{method} gets an answer"))
    }

    /// Sends a request of a terminal that each earlier engine takes.
    async fn does(&self, method: &str, params: Value) {
        if let Err(error) = self.ask(method, params).await {
            panic!("{method}: {error:?}");
        }
    }

    async fn sessions(&self) -> Vec<(String, Option<String>)> {
        let list = self.ask("session.list", json!({})).await.unwrap();
        list.as_array()
            .unwrap()
            .iter()
            .map(|session| {
                let text = |name: &str| session[name].as_str().map(str::to_owned);
                (text("id").unwrap(), text("engineVersion"))
            })
            .collect()
    }

    async fn types(&self, id: &str, text: &str) {
        self.does(
            "session.write",
            json!({"session": id, "data": STANDARD.encode(text)}),
        )
        .await;
    }

    /// Takes the stream until the terminal `id` showed each of `texts`.
    async fn shows(&mut self, id: &str, texts: &[&str]) {
        let mut shown = String::new();
        let all = timeout(STEP, async {
            while !texts.iter().all(|text| shown.contains(text)) {
                let bytes = self.stream.recv().await.unwrap();
                self.router.ack(bytes.len());
                if bytes.get(1..17) == Some(id.as_bytes()) {
                    // Byte 0 is 1 for a screen, which has a size of 4 bytes.
                    let start = if bytes[0] == 1 { 21 } else { 17 };
                    shown.push_str(&plain(&bytes[start..]));
                }
            }
        })
        .await;
        assert!(all.is_ok(), "the terminal shows {texts:?}, got {shown:?}");
    }

    /// Takes the stream until the event `name` of the terminal `id`.
    async fn event(&mut self, name: &str, id: &str) -> Value {
        timeout(STEP, async {
            loop {
                let bytes = self.stream.recv().await.unwrap();
                self.router.ack(bytes.len());
                if bytes.first() != Some(&b'{') {
                    continue;
                }
                let event: Value = serde_json::from_slice(&bytes).unwrap();
                if event["event"] == name && event["params"]["session"] == id {
                    return event["params"].clone();
                }
            }
        })
        .await
        .unwrap_or_else(|_| panic!("the terminal gets {name}"))
    }
}

/// The text of terminal output without its control sequences (CSI and OSC).
fn plain(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let (mut out, mut rest) = (String::new(), text.chars().peekable());
    while let Some(char) = rest.next() {
        if char != '\x1b' {
            out.push(char);
            continue;
        }
        match rest.next() {
            Some('[') => while rest.next().is_some_and(|c| !('@'..='~').contains(&c)) {},
            Some(']') => while rest.next().is_some_and(|c| c != '\x07' && c != '\x1b') {},
            _ => {}
        }
    }
    out
}

/// Each operation of a terminal of an earlier engine.
async fn operates(window: &mut Window, other: &mut Window, release: &Release) {
    let id = release.session.as_str();
    window
        .does(
            "session.attach",
            json!({"session": id, "scrollback": 9000, "passiveOutput": true}),
        )
        .await;
    for keys in [shell::SUM, shell::KOREAN] {
        window.types(id, keys[0]).await;
        window.shows(id, &keys[1..]).await;
    }
    window.types(id, shell::PASTE[0]).await;
    window.shows(id, &shell::PASTE[1..]).await;

    let pixels = json!({"width": 909, "height": 620});
    window
        .does(
            "session.resize",
            json!({"session": id, "columns": 101, "rows": 31, "pixels": pixels}),
        )
        .await;
    let size = window.event("session.resized", id).await;
    assert_eq!((&size["columns"], &size["rows"]), (&json!(101), &json!(31)));
    window.types(id, shell::SIZE).await;
    window.shows(id, &["101"]).await;

    // An operation that the release does not know is refused alone, with a
    // fixed answer of the primary engine: the terminal goes on.
    let refused = |answer: Result<Value, EngineError>| answer.err().map(|error| error.code);
    let cleared = window.ask("session.clear", json!({"session": id})).await;
    let expected = (release.version < CLEARS).then_some(ErrorCode::FailedPrecondition);
    assert_eq!(refused(cleared), expected, "session.clear");
    if release.version < TAKES_IMAGES {
        let part = json!({"session": id, "offset": 0, "total": 8, "data": STANDARD.encode(b"\x89PNG\r\n\x1a\n")});
        let staged = window.ask("session.stageImage", part).await;
        assert_eq!(refused(staged), Some(ErrorCode::FailedPrecondition));
    }
    let hidden = window.ask("session.hide", json!({"session": id})).await;
    assert_eq!(refused(hidden), Some(ErrorCode::NotFound), "session.hide");

    // Another window attaches the same terminal: both show what each types.
    other.does("session.attach", json!({"session": id})).await;
    other.types(id, shell::LAST[0]).await;
    other.shows(id, &shell::LAST[1..]).await;
    window.shows(id, &shell::LAST[1..]).await;
    other.does("session.detach", json!({"session": id})).await;
    window.types(id, shell::SUM[0]).await;
    window.shows(id, &shell::SUM[1..]).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn each_terminal_of_the_released_engines_stays_usable_after_an_update() {
    let Some(programs) = std::env::var_os("VVORKFLOW_EARLIER_ENGINES") else {
        eprintln!("VVORKFLOW_EARLIER_ENGINES names no engine: the test does nothing.");
        return;
    };
    let home = Home::new();
    let mut releases: Vec<Release> = Vec::new();
    for program in std::env::split_paths(&programs) {
        let known = releases.iter().map(|r| r.endpoint.name().to_owned());
        releases.push(Release::start(&home, &program, &known.collect()).await);
    }
    assert!(!releases.is_empty());

    // The new app opens with two windows, and its engine takes over.
    let (mut window, mut other) = (home.window(), home.window());
    let expected: Vec<_> = releases
        .iter()
        .map(|r| (r.session.clone(), Some(r.version.to_string())))
        .collect();
    let mut listed = window.sessions().await;
    listed.sort();
    let mut sorted = expected.clone();
    sorted.sort();
    assert_eq!(listed, sorted);
    other.sessions().await;
    let primaries: Vec<_> = local_engines(&home.endpoint())
        .unwrap()
        .into_iter()
        .filter(|engine| engine.status.as_ref().is_some_and(|status| status.primary))
        .map(|engine| engine.endpoint.name().to_owned())
        .collect();
    assert_eq!(primaries, [home.endpoint().name()]);
    for release in &releases {
        println!("The terminal of v{}", release.version);
        operates(&mut window, &mut other, release).await;
    }

    // The app closes and starts again.
    drop((window, other));
    let mut window = home.window();
    for release in &mut releases {
        let id = release.session.clone();
        window.does("session.attach", json!({"session": id})).await;
        window.shows(&id, &shell::SUM[1..]).await;
        window.types(&id, shell::LAST[0]).await;
        window.shows(&id, &shell::LAST[1..]).await;
        window.does("session.kill", json!({"session": id})).await;
        window.event("session.ended", &id).await;
        release.stops().await;
    }
    assert!(window.sessions().await.is_empty());
    window.does("shutdown", json!({"force": true})).await;
}
