//! A PowerShell hook can pass duplicate output handles to its children.
//! Restrict the long-lived owner to its private reply pipe and NUL.
//! Keeping even one other copy open prevents Codex from seeing EOF.
use super::*;
use std::fs::OpenOptions;
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::ptr::{null, null_mut};
use windows_sys::Win32::Foundation::{HANDLE_FLAG_INHERIT, SetHandleInformation};
use windows_sys::Win32::System::Threading::{
    CREATE_NO_WINDOW, CreateProcessW, DeleteProcThreadAttributeList, EXTENDED_STARTUPINFO_PRESENT,
    InitializeProcThreadAttributeList, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, PROCESS_INFORMATION,
    STARTF_USESTDHANDLES, STARTUPINFOEXW, TerminateProcess, UpdateProcThreadAttribute,
};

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
    let exe: Vec<u16> = std::env::current_exe()?
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect();
    // The caller has validated the agent name. The absolute executable
    // path is passed separately and no shell parses this command.
    let mut args: Vec<u16> = format!("vvorkflow-server agent owner {name} {native} 0 {scope}\0")
        .encode_utf16()
        .collect();
    let (reply, output) = io::pipe()?;
    let nul = OpenOptions::new().read(true).write(true).open("NUL")?;
    let handles = [nul.as_raw_handle(), output.as_raw_handle()];
    let mut size = 0;
    // SAFETY: Only these two privately owned handles become inheritable.
    // A null attribute list queries the required storage size.
    unsafe {
        for handle in handles {
            if SetHandleInformation(handle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) == 0 {
                return Err(io::Error::last_os_error());
            }
        }
        InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut size);
    }
    if size == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut storage = vec![0usize; size.div_ceil(size_of::<usize>())];
    let attributes = storage.as_mut_ptr().cast();
    let mut info = STARTUPINFOEXW::default();
    info.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
    info.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    info.StartupInfo.hStdInput = handles[0];
    info.StartupInfo.hStdError = handles[0];
    info.StartupInfo.hStdOutput = handles[1];
    info.lpAttributeList = attributes;
    let mut child = PROCESS_INFORMATION::default();
    // SAFETY: The aligned storage, handle list, terminated strings and
    // startup data stay live through CreateProcessW. Delete the list on
    // both paths after initialization, preserving the original error.
    unsafe {
        if InitializeProcThreadAttributeList(attributes, 1, 0, &mut size) == 0 {
            return Err(io::Error::last_os_error());
        }
        let created = UpdateProcThreadAttribute(
            attributes,
            0,
            PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
            handles.as_ptr().cast(),
            size_of_val(&handles),
            null_mut(),
            null(),
        ) != 0
            && CreateProcessW(
                exe.as_ptr(),
                args.as_mut_ptr(),
                null(),
                null(),
                1,
                CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT,
                null(),
                null(),
                &info.StartupInfo,
                &mut child,
            ) != 0;
        let failure = (!created).then(io::Error::last_os_error);
        DeleteProcThreadAttributeList(attributes);
        if let Some(err) = failure {
            return Err(err);
        }
        // The process and thread handles belong to this caller on success.
        drop(OwnedHandle::from_raw_handle(child.hThread));
        Ok((reply, OwnedHandle::from_raw_handle(child.hProcess)))
    }
}
