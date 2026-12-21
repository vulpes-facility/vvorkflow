# A trial for the window test of the Agents view (app.test.ts): it starts
# -Program without a console window (CREATE_NO_WINDOW) on a desktop of its
# own in the window station of this user, which no one sees, waits until it
# ends, for at most 30 seconds, and closes the desktop. Each window of the program and of the
# programs that it starts opens on that desktop, unless one of them chooses
# another desktop. It prints the exit code of the program.
param([string]$Program)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class HiddenDesktop {
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateDesktopW(string name, IntPtr device, IntPtr mode, uint flags, uint access, IntPtr attributes);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct STARTUPINFO {
    public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
    public int dwX; public int dwY; public int dwXSize; public int dwYSize; public int dwXCountChars;
    public int dwYCountChars; public int dwFillAttribute; public int dwFlags; public short wShowWindow;
    public short cbReserved2; public IntPtr lpReserved2; public IntPtr hStdInput; public IntPtr hStdOutput; public IntPtr hStdError;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct PROCESS_INFORMATION { public IntPtr hProcess; public IntPtr hThread; public int dwProcessId; public int dwThreadId; }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcessW(string application, string commandLine, IntPtr processAttributes, IntPtr threadAttributes,
    bool inherit, uint flags, IntPtr environment, string directory, ref STARTUPINFO info, out PROCESS_INFORMATION process);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process, uint code);

  public static uint Run(string program) {
    // GENERIC_ALL on a desktop of this window station.
    var desktop = CreateDesktopW("vvorkflow-helpers", IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, IntPtr.Zero);
    if (desktop == IntPtr.Zero) throw new InvalidOperationException("CreateDesktop failed: " + Marshal.GetLastWin32Error());
    try {
      var info = new STARTUPINFO();
      info.cb = Marshal.SizeOf(info);
      info.lpDesktop = "WinSta0\\vvorkflow-helpers";
      PROCESS_INFORMATION process;
      // CREATE_NO_WINDOW, as the app starts a helper.
      if (!CreateProcessW(program, "\"" + program + "\"", IntPtr.Zero, IntPtr.Zero, false, 0x08000000, IntPtr.Zero, null, ref info, out process))
        throw new InvalidOperationException("CreateProcess failed: " + Marshal.GetLastWin32Error());
      // WAIT_TIMEOUT: the program did not end in time.
      if (WaitForSingleObject(process.hProcess, 30000) == 0x102) TerminateProcess(process.hProcess, 1);
      uint code;
      GetExitCodeProcess(process.hProcess, out code);
      CloseHandle(process.hThread);
      CloseHandle(process.hProcess);
      return code;
    } finally { CloseDesktop(desktop); }
  }
}
'@
"exit code $([HiddenDesktop]::Run($Program))"
