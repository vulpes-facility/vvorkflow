//! Antigravity can mount a private directory for one invocation. Its shell
//! need not reach the engine socket. Only the mailbox operations for this
//! run cross these FIFOs. Keep a separate lane for the blocking wait.
use super::*;
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Read};
use std::os::unix::ffi::OsStrExt;

const LIMIT: u64 = 256 * 1024;

fn pipe(path: &Path) -> std::io::Result<File> {
    let name = std::ffi::CString::new(path.as_os_str().as_bytes())?;
    // SAFETY: name is a live NUL-terminated path for the call.
    if unsafe { libc::mkfifo(name.as_ptr(), 0o600) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    // Keep the two ends open across commands, including before the first.
    OpenOptions::new().read(true).write(true).open(path)
}

fn receive<T: serde::de::DeserializeOwned>(reader: &mut impl BufRead) -> Result<T, String> {
    let mut line = String::new();
    let size = reader.take(LIMIT).read_line(&mut line).map_err(error)?;
    if size == 0 || size as u64 >= LIMIT {
        return Err("Mailbox channel closed.".into());
    }
    serde_json::from_str(&line).map_err(error)
}

pub(super) fn install(directory: &Path, cli: &Path, process: &mut Process) -> Result<(), String> {
    let key = directory.join("access");
    let access = std::fs::read_to_string(&key)
        .map_err(error)?
        .parse()
        .map_err(error)?;
    std::fs::remove_file(key).map_err(error)?;
    let folder = directory.parent().ok_or("Missing runtime folder.")?;
    let endpoint = Endpoint::in_folder(folder.into());
    for name in ["wait", "command"] {
        let mut input = BufReader::new(pipe(&directory.join(name)).map_err(error)?);
        let mut output = pipe(&directory.join(format!("{name}.out"))).map_err(error)?;
        File::create_new(directory.join(format!("{name}.lock"))).map_err(error)?;
        let handle = tokio::runtime::Handle::current();
        let endpoint = endpoint.clone();
        // The launcher owns these workers and their descriptors. They exit
        // with the launcher even when the shell has a pending read.
        std::thread::Builder::new()
            .spawn(move || {
                while let Ok((id, command)) = receive::<(Uuid, Command)>(&mut input) {
                    if matches!(command, Command::Listen) != (name == "wait") {
                        break;
                    }
                    let response = handle
                        .block_on(async {
                            let mut ws = request(
                                &endpoint,
                                Request::Call {
                                    access,
                                    thread: None,
                                    command,
                                },
                            )
                            .await?;
                            read(&mut ws).await
                        })
                        .unwrap_or_else(Response::Error);
                    if writeln!(output, "{}", json!([id, response])).is_err() {
                        break;
                    }
                }
            })
            .map_err(error)?;
    }
    // Expose only the standalone command in the run's folder. The project,
    // installation directory and engine runtime remain outside this mount.
    let local = directory.join("vvorkflow-server");
    std::fs::copy(cli, &local).map_err(error)?;
    process
        .arg("--add-dir")
        .arg(directory)
        .env("VVORKFLOW_CLI", local)
        .env("VVORKFLOW_MAIL_PIPE", directory)
        .env_remove("VVORKFLOW_ACCESS");
    Ok(())
}

pub(super) fn exchange(directory: &Path, command: Command) -> Result<Response, String> {
    let name = if matches!(command, Command::Listen) {
        "wait"
    } else {
        "command"
    };
    let lock = File::open(directory.join(format!("{name}.lock"))).map_err(error)?;
    lock.lock().map_err(error)?;
    let id = Uuid::new_v4();
    let mut request = OpenOptions::new()
        .write(true)
        .open(directory.join(name))
        .map_err(error)?;
    let mut reply =
        BufReader::new(File::open(directory.join(format!("{name}.out"))).map_err(error)?);
    let line = json!([id, command]).to_string();
    if line.len() >= LIMIT as usize - 1 {
        return Err("Message too large.".into());
    }
    writeln!(request, "{line}").map_err(error)?;
    loop {
        let (received, response) = receive::<(Uuid, Response)>(&mut reply)?;
        // A canceled command can leave its answer in the pipe.
        if received == id {
            return Ok(response);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_wait_does_not_block_inbox_reads_or_consume_a_canceled_reply() {
        let dir = tempfile::tempdir().unwrap();
        let pair = |name: &str| {
            File::create_new(dir.path().join(format!("{name}.lock"))).unwrap();
            let input = pipe(&dir.path().join(name)).unwrap();
            let output = pipe(&dir.path().join(format!("{name}.out"))).unwrap();
            (BufReader::new(input), output)
        };
        let (mut waits, mut notice) = pair("wait");
        let (mut calls, mut answers) = pair("command");
        let path = dir.path().to_owned();
        let (tx, rx) = std::sync::mpsc::channel();
        let run = |command| {
            let tx = tx.clone();
            let path = path.clone();
            std::thread::spawn(move || tx.send(exchange(&path, command)).unwrap());
        };
        // Bound the test if a future change blocks the second command.
        let (done, finished) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let (wait, Command::Listen) = receive::<(Uuid, Command)>(&mut waits).unwrap() else {
                panic!()
            };
            let (call, Command::Inbox) = receive::<(Uuid, Command)>(&mut calls).unwrap() else {
                panic!()
            };
            writeln!(
                answers,
                "{}",
                json!([Uuid::new_v4(), Response::Error("old".into())])
            )
            .unwrap();
            writeln!(answers, "{}", json!([call, Response::Data(json!([]))])).unwrap();
            finished.recv_timeout(Duration::from_secs(5)).unwrap();
            writeln!(notice, "{}", json!([wait, Response::Notice])).unwrap();
        });
        run(Command::Listen);
        run(Command::Inbox);
        let next = || rx.recv_timeout(Duration::from_secs(5)).unwrap().unwrap();
        assert!(matches!(next(),Response::Data(value) if value==json!([])));
        done.send(()).unwrap();
        assert!(matches!(next(), Response::Notice));
    }
}
