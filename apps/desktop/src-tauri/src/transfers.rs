//! Remote Explorer transfers. One native ticket owns one selection and
//! one connection. The page only gives worktree paths and opaque IDs.

mod download;
mod job;
mod queue;
#[cfg(test)]
mod tests;
mod upload;

use super::Workbenches;
use job::{Job, Report};
pub(crate) use queue::Owner;
use queue::{Answer, Jobs, Progress, Ticket};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{Emitter, Manager, State, Window};
use tauri_plugin_dialog::DialogExt;
use vvorkflow_protocol::{EngineError, Permission, TRANSFER_ENTRIES};
use vvorkflow_server::{EngineRouter, TransferTarget};

/// Maximum concurrent sync and origin checks for a small download batch.
const SMALL_SEALS: usize = 4;

type Result<T> = std::result::Result<T, EngineError>;
async fn disk<T: Send + 'static>(work: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    crate::blocking::run(work).await?
}
pub(crate) type Route = (Arc<EngineRouter>, Arc<Jobs>);

fn stopped() -> EngineError {
    EngineError::unavailable("The transfer stopped.")
}

fn disconnected() -> EngineError {
    EngineError::unavailable("The connection closed. Start a new transfer.")
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Direction {
    Upload,
    Download,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub(crate) struct Remote {
    worktree: String,
    path: String,
}

impl Remote {
    fn child(&self, name: &str) -> Self {
        Self {
            worktree: self.worktree.clone(),
            path: job::join(&self.path, name),
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Request {
    Download {
        entries: Vec<Remote>,
        #[serde(rename = "singleFile")]
        single_file: bool,
    },
    UploadFiles {
        destination: Remote,
    },
    UploadFolder {
        destination: Remote,
    },
    Drop {
        destination: Remote,
        token: String,
    },
}

enum Selection {
    Download(Vec<Remote>, bool),
    Upload(Remote, Option<Vec<PathBuf>>, Picker),
}

enum Picked {
    Download(download::Choice),
    Upload(Remote, Vec<vvorkflow_engine::transfer::LocalItem>),
}

impl Selection {
    async fn choose(self, dialogs: &impl Dialogs) -> Result<Option<Picked>> {
        match self {
            Self::Download(entries, single_file) => {
                Ok(download::choose(entries, single_file, dialogs)
                    .await?
                    .map(Picked::Download))
            }
            Self::Upload(destination, paths, picker) => {
                let paths = match paths {
                    Some(dropped) => dropped,
                    None => dialogs.choose(picker).await?,
                };
                if paths.is_empty() {
                    return Ok(None);
                }
                if paths.len() > TRANSFER_ENTRIES {
                    return Err(EngineError::too_large(
                        "The transfer exceeds 100,000 entries.",
                    ));
                }
                let entries = disk(move || {
                    Ok(vvorkflow_engine::transfer::LocalEntry::pick_many(
                        paths.iter().map(PathBuf::as_path),
                    ))
                })
                .await?;
                Ok(Some(Picked::Upload(destination, entries)))
            }
        }
    }
}

enum Picker {
    Files,
    Folder,
    Destination,
    Save(String),
}

trait Dialogs: Sync {
    fn choose(&self, picker: Picker) -> impl Future<Output = Result<Vec<PathBuf>>> + Send;
}

struct Native(Window);

impl Dialogs for Native {
    async fn choose(&self, picker: Picker) -> Result<Vec<PathBuf>> {
        let window = self.0.clone();
        crate::blocking::run(move || {
            let dialog = window.dialog().file().set_parent(&window);
            let files = match picker {
                Picker::Files => dialog
                    .set_title("Upload files")
                    .blocking_pick_files()
                    .unwrap_or_default(),
                Picker::Folder => dialog
                    .set_title("Upload folder")
                    .blocking_pick_folder()
                    .into_iter()
                    .collect(),
                Picker::Destination => dialog
                    .set_title("Download to folder")
                    .blocking_pick_folder()
                    .into_iter()
                    .collect(),
                Picker::Save(name) => dialog
                    .set_title("Download")
                    .set_file_name(name)
                    .blocking_save_file()
                    .into_iter()
                    .collect(),
            };
            files
                .into_iter()
                .map(|file| {
                    file.into_path().map_err(|_| {
                        EngineError::invalid("Select a folder or file on this computer.")
                    })
                })
                .collect()
        })
        .await?
    }
}

#[derive(Serialize, Clone)]
struct NativeDrop {
    token: String,
    x: f64,
    y: f64,
}

pub(super) fn received(window: &Window, paths: &[PathBuf], x: f64, y: f64) {
    let views = window.state::<Workbenches>();
    let label = window.label();
    if let Ok((_, jobs)) = views.transfers(label) {
        if let Ok(token) = jobs.receive(paths) {
            let _ = window.emit_to(label, "explorer-transfer-drop", NativeDrop { token, x, y });
        }
    } else {
        views.receive_drop(label, paths);
    }
}

#[tauri::command]
pub(crate) fn transfer_state(window: Window, views: State<'_, Workbenches>) -> Option<Progress> {
    views.transfers(window.label()).ok()?.1.snapshot()
}

#[tauri::command]
pub(crate) fn cancel_transfer(
    window: Window,
    views: State<'_, Workbenches>,
    id: String,
) -> Result<()> {
    views.transfers(window.label())?.1.cancel(&id);
    Ok(())
}

#[tauri::command]
pub(crate) fn answer_transfer(
    window: Window,
    views: State<'_, Workbenches>,
    id: String,
    key: String,
    answer: Answer,
) -> Result<()> {
    views.transfers(window.label())?.1.answer(&id, &key, answer)
}

#[tauri::command]
pub(crate) async fn start_transfer(
    window: Window,
    views: State<'_, Workbenches>,
    request: Request,
) -> Result<Option<Report>> {
    let (router, jobs) = views.transfers(window.label())?;
    let selection = match request {
        Request::Download {
            entries,
            single_file,
        } => {
            if entries.is_empty() || entries.len() > TRANSFER_ENTRIES {
                return Err(EngineError::invalid("Select 1 to 100,000 entries."));
            }
            Selection::Download(entries, single_file)
        }
        Request::UploadFiles { destination } => Selection::Upload(destination, None, Picker::Files),
        Request::UploadFolder { destination } => {
            Selection::Upload(destination, None, Picker::Folder)
        }
        Request::Drop { destination, token } => {
            Selection::Upload(destination, Some(jobs.take_drop(&token)?), Picker::Files)
        }
    };
    let tell = window.clone();
    let target = router.transfer_target().await?;
    run::<SMALL_SEALS>(
        &jobs,
        Arc::new(move || {
            let _ = tell.emit_to(tell.label(), "explorer-transfer-changed", ());
        }),
        target,
        selection,
        &Native(window),
        crate::remote_copies::provenance::system(),
    )
    .await
}

async fn run<const SEALS: usize>(
    jobs: &Arc<Jobs>,
    signal: queue::Signal,
    target: TransferTarget,
    selection: Selection,
    dialogs: &impl Dialogs,
    mark: Arc<dyn crate::remote_copies::provenance::Provenance>,
) -> Result<Option<Report>> {
    // Bind the choice to the original connection, but show the picker
    // immediately. A dismissal does not touch the queue or the history.
    let Some(picked) = (tokio::select! {
        biased;
        () = target.closed() => return Err(disconnected()),
        result = selection.choose(dialogs) => result?,
    }) else {
        return Ok(None);
    };
    let direction = match picked {
        Picked::Upload(..) => Direction::Upload,
        Picked::Download(_) => Direction::Download,
    };
    let ticket = jobs.enqueue(direction, signal)?;
    tokio::select! {
        biased;
        () = target.closed() => return Err(disconnected()),
        ready = ticket.wait() => ready?,
    }
    let mut client = tokio::select! {
        biased;
        ()=ticket.stopped()=>return Ok(Some(Report::cancelled())),
        result=target.connect()=>result?,
    };
    let lifetime = client.lifetime();
    let mut job = Job::new(&ticket, &mut client);
    let (left, mut leftovers) = tokio::sync::mpsc::unbounded_channel();
    let result = tokio::select! {
        biased;
        ()=ticket.stopped()=> { job.report.cancelled=true; Ok(()) },
        ()=lifetime.closed()=>Err(disconnected()),
        result=async {
            match picked {
                Picked::Upload(destination, entries) => {
                    job.require(Permission::Write)?;
                    job.upload(destination,entries).await
                }
                Picked::Download(choice) => {
                    job.require(Permission::Read)?;
                    job.download::<SEALS>(choice,mark,left.clone()).await
                }
            }
        }=>result,
    };
    job.finish_uploads().await;
    drop(left);
    while let Some(path) = leftovers.recv().await {
        job.issue(
            &path.to_string_lossy(),
            "Could not remove this incomplete download. Check the file.",
            false,
        );
    }
    let report = job.finish(result);
    client.close().await;
    Ok(Some(report))
}
