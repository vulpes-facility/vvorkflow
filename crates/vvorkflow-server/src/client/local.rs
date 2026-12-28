//! This part of the desktop client can start an engine on this computer.
use super::*;
use crate::endpoint::BUSY;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::process::{Child, ExitStatus, Stdio};

impl EngineClient {
    /// Prevent a superseded desktop from launching another process. Existing
    /// connections and sessions on a draining engine remain available.
    #[must_use]
    pub fn start_when(mut self, allowed: fn() -> bool) -> Self {
        if let Target::Local { can_start, .. } = &mut self.target {
            *can_start = allowed;
        }
        self
    }

    pub(super) async fn establish_local(&self) -> Result<Connection, EngineError> {
        let other_version =
            |refusal: Option<EngineError>| other_protocol(refusal.as_ref(), "the engine");
        match self.open().await {
            Ok(connection) => return Ok(connection),
            Err(Refused::Failed(error)) => return Err(error),
            Err(Refused::OtherVersion(refusal)) => return Err(other_version(refusal)),
            Err(Refused::Absent) => {}
        }
        // Another app can start the engine while this one waits for its
        // turn: ask again, and use the engine of that app.
        let _turn = self.turn().await?;
        match self.open().await {
            Ok(connection) => return Ok(connection),
            Err(Refused::Failed(error)) => return Err(error),
            Err(Refused::OtherVersion(refusal)) => return Err(other_version(refusal)),
            Err(Refused::Absent) => {}
        }
        if let Target::Local { can_start, .. } = &self.target
            && !can_start()
        {
            return Err(EngineError::failed(
                "A newer engine took over. Relaunch vvorkflow.",
            ));
        }
        self.start().await?;
        match self.open().await {
            Ok(connection) => Ok(connection),
            Err(Refused::Failed(error)) => Err(error),
            Err(Refused::OtherVersion(refusal)) => Err(other_version(refusal)),
            Err(Refused::Absent) => Err(EngineError::unavailable(
                "The engine that the app started does not answer.",
            )),
        }
    }

    /// Waits for the turn of this app to start the engine.
    async fn turn(&self) -> Result<File, EngineError> {
        let (endpoint, _) = self.local()?;
        endpoint.prepare().map_err(EngineError::failed)?;
        let deadline = tokio::time::Instant::now() + TURN;
        loop {
            if let Some(turn) = endpoint.turn().map_err(EngineError::failed)? {
                return Ok(turn);
            }
            if tokio::time::Instant::now() > deadline {
                return Err(EngineError::unavailable(
                    "Another app starts the engine, and does not finish.",
                ));
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// The endpoint and the program of the engine of this version. Refuses
    /// the engine of another version and a remote engine, which the app never
    /// starts.
    fn local(&self) -> Result<(&Endpoint, &(dyn Fn() -> Command + Send + Sync)), EngineError> {
        match &self.target {
            Target::Local {
                endpoint, program, ..
            } => Ok((endpoint, program.as_ref())),
            Target::Other { .. } | Target::Remote { .. } | Target::Direct { .. } => Err(
                EngineError::failed("The app starts only the engine of its own version."),
            ),
        }
    }

    /// Starts an engine process, detached from the app, with its stderr in
    /// the log of the endpoint, and waits until it listens.
    ///
    /// Fails with the last line of the log when the process stops first, for
    /// example because the projects root is not correct. When the process
    /// does not listen in the start time, or when the caller no longer
    /// waits, the client stops the process.
    async fn start(&self) -> Result<(), EngineError> {
        // An engine at the end of its idle time can still hold the lock for a
        // moment: then the new engine stops at once, and the client tries
        // again.
        for _ in 0..2 {
            match self.start_once().await {
                Err(error) if error.message.starts_with(BUSY) => {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
                other => return other,
            }
        }
        self.start_once().await
    }

    async fn start_once(&self) -> Result<(), EngineError> {
        let (endpoint, program) = self.local()?;
        endpoint.prepare().map_err(EngineError::failed)?;
        let log_path = endpoint.log().map_err(lost)?;
        let mut log = std::fs::File::options()
            .create(true)
            .truncate(true)
            .read(true)
            .write(true)
            .open(&log_path)
            .map_err(|error| {
                EngineError::failed(format!(
                    "The app cannot open {}: {error}.",
                    log_path.display()
                ))
            })?;
        let mut command = program();
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(log.try_clone().map_err(lost)?);
        detach(&mut command);
        let mut process = Starting(Some(command.spawn().map_err(|error| {
            EngineError::failed(format!("The app cannot start the engine: {error}."))
        })?));
        let deadline = tokio::time::Instant::now() + self.start;
        loop {
            if endpoint.connect().await.is_ok() {
                break;
            }
            if let Some(status) = process.stopped() {
                // Another engine can start at the same time, for example from
                // a command line: when this one stops because the other
                // listens, use the other one.
                if endpoint.connect().await.is_ok() {
                    break;
                }
                let mut text = String::new();
                let _ = log.seek(SeekFrom::Start(0));
                let _ = log.read_to_string(&mut text);
                let message = text
                    .lines()
                    .rev()
                    .find(|line| !line.trim().is_empty())
                    .map_or_else(
                        || format!("The engine stopped at start ({status})."),
                        str::to_owned,
                    );
                return Err(EngineError::failed(message));
            }
            if tokio::time::Instant::now() > deadline {
                return Err(EngineError::unavailable(
                    "The engine did not start in time.",
                ));
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        process.keep();
        Ok(())
    }
}

/// An engine process that does not listen yet. When this value drops, for
/// example because the start time is over or the caller no longer waits, the
/// process stops.
struct Starting(Option<Child>);

impl Starting {
    /// The exit status, when the process stopped.
    fn stopped(&mut self) -> Option<ExitStatus> {
        let status = self.0.as_mut()?.try_wait().ok()??;
        self.0 = None;
        Some(status)
    }

    /// Lets the process continue after this value drops.
    fn keep(mut self) {
        if let Some(child) = self.0.take() {
            collect(child);
        }
    }
}

impl Drop for Starting {
    fn drop(&mut self) {
        if let Some(mut child) = self.0.take() {
            let _ = child.kill();
            collect(child);
        }
    }
}

/// Collects the exit status of the process when it stops, so that it does
/// not stay as a zombie while the app runs.
fn collect(mut child: Child) {
    std::thread::spawn(move || child.wait());
}

/// Starts the process in a group of its own, so that it continues when the
/// app, or the terminal that started the app, stops.
fn detach(command: &mut Command) {
    vvorkflow_engine::process::detach(command);
}
