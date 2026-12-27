//! One app process for each settings folder (`docs/architecture/workbench.md`,
//! "Workspace windows"). A later start of the app with the same settings
//! folder hands the folders of its command line to the running app, which
//! opens a new window with them, as File > New window does, and then stops.
//! So the windows of one settings folder share one list of workspace owners.

use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io,
    path::Path,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use vvorkflow_server::{Endpoint, Listener, ServerStream};

/// The largest list of folders that a start hands over, in bytes.
const MAX_FOLDERS: u64 = 1 << 20;
/// The time that the running app has to read the folders and open the window.
const ANSWER: Duration = Duration::from_secs(10);
/// The time that a start tries to reach a running app, which can stop or
/// start at the same time.
const REACH: Duration = Duration::from_secs(15);
const OPENED: &[u8] = b"opened\n";
const FAILED: &[u8] = b"failed\n";

/// The endpoint of the apps of the settings folder `settings`: in the folder
/// of the engine endpoint of the user, with a name from the settings folder
/// and the engine of this build. An app with other settings and data
/// folders, as a test or a check build has, runs alone, and so does a build
/// with its own engine, as another version or a debug build.
pub fn endpoint(settings: &Path) -> Result<Endpoint, String> {
    let user = Endpoint::of_user()?;
    let digest = Sha256::digest(format!("{}\n{}", settings.display(), user.name()));
    let key: String = digest[..8]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    Ok(user.app(&key))
}

/// What this start of the app does.
pub enum Start {
    /// This process is the app of the settings folder.
    First(Instance),
    /// The running app opened a window with the folders.
    Handed,
}

/// The app of a settings folder, which opens the windows of later starts.
pub struct Instance {
    lock: File,
    listener: Listener,
}

/// Takes the endpoint, or hands `folders` to the app that holds it.
///
/// Fails when the endpoint cannot be used, or when the running app does not
/// answer in time.
pub async fn start(endpoint: &Endpoint, folders: &[String]) -> Result<Start, String> {
    endpoint.prepare()?;
    let deadline = Instant::now() + REACH;
    loop {
        if let Some(lock) = endpoint.try_take()? {
            let listener = endpoint.bind().map_err(|error| error.to_string())?;
            return Ok(Start::First(Instance { lock, listener }));
        }
        // The app that holds the lock can still start, or already stop.
        let error = match hand(endpoint, folders).await {
            Ok(()) => return Ok(Start::Handed),
            Err(error) => error,
        };
        if Instant::now() >= deadline {
            return Err(format!("The running app does not answer: {error}."));
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

async fn hand(endpoint: &Endpoint, folders: &[String]) -> io::Result<()> {
    let mut stream = endpoint.connect().await?;
    #[cfg(windows)]
    allow_foreground(&stream);
    let mut message = serde_json::to_vec(folders)?;
    message.push(b'\n');
    stream.write_all(&message).await?;
    let mut answer = Vec::new();
    tokio::time::timeout(
        ANSWER,
        BufReader::new(&mut stream).read_until(b'\n', &mut answer),
    )
    .await
    .map_err(|_| io::Error::from(io::ErrorKind::TimedOut))??;
    if answer == OPENED {
        Ok(())
    } else {
        Err(io::Error::other("the running app did not open a window"))
    }
}

/// Lets the running app take the foreground for the window of this start,
/// as Windows allows: only a process that may take the foreground, such as
/// a process that the program in the foreground started, may let another
/// process take it. Else the call does nothing, and the app does not get
/// the foreground (`workbenches::open_handed`).
#[cfg(windows)]
fn allow_foreground(stream: &vvorkflow_server::ClientStream) {
    use windows_sys::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow;
    if let Ok(app) = vvorkflow_server::server_process(stream) {
        // SAFETY: the call takes any process id, and fails when this
        // process may not take the foreground.
        unsafe { AllowSetForegroundWindow(app) };
    }
}

impl Instance {
    /// Opens a window with `open` for each later start, until the app stops.
    pub async fn serve<F>(mut self, open: F)
    where
        F: Fn(Vec<String>) -> Result<(), String> + Send + Sync + 'static,
    {
        let _lock = self.lock;
        let open = Arc::new(open);
        loop {
            match self.listener.accept().await {
                Ok(stream) => {
                    let open = open.clone();
                    tokio::spawn(async move {
                        let _ = answer(stream, open).await;
                    });
                }
                // A process of another user, or a client that left at once.
                Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
            }
        }
    }
}

async fn answer<F>(stream: ServerStream, open: Arc<F>) -> io::Result<()>
where
    F: Fn(Vec<String>) -> Result<(), String> + Send + Sync + 'static,
{
    let mut reader = BufReader::new(stream);
    let mut message = Vec::new();
    tokio::time::timeout(
        ANSWER,
        (&mut reader)
            .take(MAX_FOLDERS)
            .read_until(b'\n', &mut message),
    )
    .await
    .map_err(|_| io::Error::from(io::ErrorKind::TimedOut))??;
    let folders: Vec<String> = serde_json::from_slice(&message)?;
    // The window that owns the first folder comes from its real path, which
    // reads the file system, so `open` runs off the async threads.
    let opened = crate::blocking::run(move || open(folders)).await;
    let reply = if matches!(opened, Ok(Ok(()))) {
        OPENED
    } else {
        FAILED
    };
    reader.get_mut().write_all(reply).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    fn endpoint_in(folder: &Path, settings: &str) -> Endpoint {
        Endpoint::in_folder(folder.join("run")).app(settings)
    }

    #[tokio::test]
    async fn a_second_start_hands_its_folders_to_the_running_app() {
        let base = tempfile::tempdir().unwrap();
        let endpoint = endpoint_in(base.path(), "one");
        let Start::First(first) = start(&endpoint, &[]).await.unwrap() else {
            panic!("the first start runs the app");
        };
        let opened = Arc::new(Mutex::new(Vec::new()));
        let windows = opened.clone();
        tokio::spawn(first.serve(move |folders| {
            windows.lock().unwrap().push(folders);
            Ok(())
        }));
        let folders = vec!["/home/alex/projects/atlas-api".to_owned()];
        assert!(matches!(
            start(&endpoint, &folders).await.unwrap(),
            Start::Handed
        ));
        assert!(matches!(
            start(&endpoint, &[]).await.unwrap(),
            Start::Handed
        ));
        assert_eq!(*opened.lock().unwrap(), vec![folders, Vec::new()]);
    }

    #[tokio::test]
    async fn apps_of_other_settings_folders_run_alone() {
        let base = tempfile::tempdir().unwrap();
        let first = start(&endpoint_in(base.path(), "one"), &[]).await.unwrap();
        let other = start(&endpoint_in(base.path(), "two"), &[]).await.unwrap();
        assert!(matches!(first, Start::First(_)));
        assert!(matches!(other, Start::First(_)));
    }

    #[tokio::test]
    async fn a_start_after_the_app_stopped_runs_the_app() {
        let base = tempfile::tempdir().unwrap();
        let endpoint = endpoint_in(base.path(), "one");
        let first = start(&endpoint, &[]).await.unwrap();
        assert!(matches!(first, Start::First(_)));
        drop(first);
        assert!(matches!(
            start(&endpoint, &[]).await.unwrap(),
            Start::First(_)
        ));
    }
}
