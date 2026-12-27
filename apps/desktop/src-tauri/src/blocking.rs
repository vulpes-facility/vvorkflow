//! The one way of the app core to run work that can wait
//! (`docs/conventions/engineering.md`, "Keep blocking work off the main
//! thread"): a read or a write of a file, the credential store of the
//! system, a new key, the entries of a folder, or a wait for a process.

use vvorkflow_protocol::{EngineError, ErrorCode};

/// Runs `work` on a blocking thread of the async runtime, so that it holds
/// neither the main thread, which runs the windows, nor a worker of the
/// runtime, which runs the async commands and tasks.
///
/// Fails (`failedPrecondition`) only when the work panics or the runtime
/// stops: never `unavailable`, so that the web UI shows the failure and
/// does not wait for an engine that it reaches (`docs/architecture/protocol.md`,
/// rule 14).
pub(crate) async fn run<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, EngineError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| EngineError {
            code: ErrorCode::FailedPrecondition,
            message: format!("A task of the app stopped: {error}."),
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn the_work_runs_off_the_calling_thread_and_a_panic_is_an_error() {
        let caller = std::thread::current().id();
        let worker = run(|| std::thread::current().id()).await.unwrap();
        assert_ne!(worker, caller);
        let stopped = run(|| -> u8 { panic!("the work fails") })
            .await
            .unwrap_err();
        // A stopped task is no engine that the app cannot reach.
        assert_eq!(stopped.code, ErrorCode::FailedPrecondition);
        assert_ne!(stopped.code, ErrorCode::Unavailable);
    }
}
