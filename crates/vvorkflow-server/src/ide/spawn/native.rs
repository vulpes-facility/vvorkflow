//! The shell only runs the private CLI. It never parses an agent argument.
use serde::{Deserialize, Serialize};

pub(super) const HELPER: &str = "VVORKFLOW_LAUNCH";
pub(super) const PROGRAM: &str = "VVORKFLOW_LAUNCH_PROGRAM";
pub(super) const PROMPT: &str = "VVORKFLOW_LAUNCH_PROMPT";

/// The engine has already checked the arguments. Pass them to the child
/// unchanged and remove the temporary variables from its environment.
#[derive(Serialize, Deserialize)]
pub(crate) struct Program {
    pub(super) path: String,
    pub(super) args: Vec<String>,
}

/// The private CLI runs this command in the terminal of a launch.
pub fn run_agent() -> Result<(), String> {
    let value = std::env::var(PROGRAM).map_err(|_| "Missing agent launch arguments.")?;
    let program: Program =
        serde_json::from_str(&value).map_err(|_| "Invalid agent launch arguments.")?;
    let prompt = std::env::var(PROMPT).map_err(|_| "Missing first prompt.")?;
    // The agent shares the terminal of the helper, with its Ctrl+C.
    let mut command = vvorkflow_engine::process::in_terminal(&program.path);
    command
        .args(program.args)
        .arg(prompt)
        .env_remove(PROMPT)
        .env_remove(PROGRAM)
        .env_remove(HELPER);
    let failed = |err: std::io::Error| format!("Could not start the agent program: {err}.");
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        Err(failed(command.exec()))
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Console::{
            CTRL_BREAK_EVENT, CTRL_C_EVENT, SetConsoleCtrlHandler,
        };

        // Both processes receive console events. Keep the helper alive
        // while the agent handles Ctrl+C. A handler, unlike a global
        // ignore flag, is private to this process.
        unsafe extern "system" fn control(event: u32) -> i32 {
            i32::from(matches!(event, CTRL_C_EVENT | CTRL_BREAK_EVENT))
        }
        // SAFETY: control has the console callback signature, uses no
        // process state and stays valid until this helper exits.
        if unsafe { SetConsoleCtrlHandler(Some(control), 1) } == 0 {
            return Err(failed(std::io::Error::last_os_error()));
        }
        // Use normal arguments for batch programs too. The standard
        // library escapes them or fails if it cannot pass them safely.
        let status = command.status().map_err(failed)?;
        std::process::exit(status.code().unwrap_or(1))
    }
}
