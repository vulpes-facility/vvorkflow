//! A PowerShell hook can pass duplicate output handles to its children.
//! Restrict the long-lived owner to its private reply pipe and NUL.
//! Keeping even one other copy open prevents Codex from seeing EOF.
use super::*;
use std::fs::OpenOptions;
use std::io;
use std::os::windows::io::{AsHandle, AsRawHandle, OwnedHandle};
use windows_sys::Win32::System::Threading::TerminateProcess;

pub(super) fn start(name: &str, native: Uuid, scope: &str, _parent: u32) -> Result<Uuid, String> {
    let (reply, owner) = spawn(name, native, scope).map_err(error)?;
    let mut line = String::new();
    if BufReader::new(reply)
        .take(4096)
        .read_line(&mut line)
        .is_ok()
        && let Ok(id) = line.trim().parse()
    {
        return Ok(id);
    }
    // SAFETY: This handle refers to our child, which failed to register.
    unsafe { TerminateProcess(owner.as_raw_handle(), 1) };
    Err(failure(&line))
}

fn spawn(name: &str, native: Uuid, scope: &str) -> io::Result<(io::PipeReader, OwnedHandle)> {
    // The caller has validated the agent name. The absolute executable
    // path is passed separately and no shell parses this command.
    let arguments = format!("vvorkflow-server agent owner {name} {native} 0 {scope}");
    let (reply, output) = io::pipe()?;
    let nul = OpenOptions::new().read(true).write(true).open("NUL")?;
    let owner = vvorkflow_engine::process::helper_with_only(
        &std::env::current_exe()?,
        &arguments,
        nul.as_handle(),
        output.as_handle(),
        nul.as_handle(),
    )?;
    Ok((reply, owner))
}
