# Trials for the window test of the Agents view (app.test.ts): it starts
# -Program, a program with windows that starts a console program without
# creation flags (helper-shapes.ps1), as a helper under each way to start a
# process that could keep the console of that console program out of sight.
# Before each trial, it writes the file `<trial>-<terminal>` in -Marks, so
# that the observer of the windows places each window in its trial. Each
# trial waits for its program at most 30 seconds, stops it after them, and
# then waits 6 seconds for the windows of its console program.
#
# With -Conhost, it first sets the default terminal of this user to the
# console host, and sets it back in the end. That runs only on a runner of
# CI, which the test checks.
param([string]$Program, [string]$Marks, [switch]$Conhost)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

public static class HelperTrials {
  const uint NO_WINDOW = 0x08000000, SUSPENDED = 0x00000004, EXTENDED = 0x00080000;
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct STARTUPINFOEX {
    public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
    public int dwX; public int dwY; public int dwXSize; public int dwYSize; public int dwXCountChars;
    public int dwYCountChars; public int dwFillAttribute; public int dwFlags; public short wShowWindow;
    public short cbReserved2; public IntPtr lpReserved2; public IntPtr hStdInput; public IntPtr hStdOutput; public IntPtr hStdError;
    public IntPtr lpAttributeList;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct PROCESS_INFORMATION { public IntPtr hProcess; public IntPtr hThread; public int dwProcessId; public int dwThreadId; }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcessW(string application, string commandLine, IntPtr processAttributes, IntPtr threadAttributes,
    bool inherit, uint flags, IntPtr environment, string directory, ref STARTUPINFOEX info, out PROCESS_INFORMATION process);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateJobObjectW(IntPtr attributes, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref uint info, int size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CreatePipe(out IntPtr read, out IntPtr write, IntPtr attributes, int size);
  [StructLayout(LayoutKind.Sequential)] struct COORD { public short X; public short Y; }
  [DllImport("kernel32.dll")] static extern int CreatePseudoConsole(COORD size, IntPtr input, IntPtr output, uint flags, out IntPtr console);
  [DllImport("kernel32.dll")] static extern void ClosePseudoConsole(IntPtr console);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returned);
  [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool ReadFile(IntPtr file, byte[] buffer, int size, out int read, IntPtr overlapped);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateDesktopW(string name, IntPtr device, IntPtr mode, uint flags, uint access, IntPtr attributes);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateWindowStationW(string name, uint flags, uint access, IntPtr attributes);
  [DllImport("user32.dll")] static extern bool CloseWindowStation(IntPtr station);
  [DllImport("user32.dll")] static extern IntPtr GetProcessWindowStation();
  [DllImport("user32.dll", SetLastError = true)] static extern bool SetProcessWindowStation(IntPtr station);

  static STARTUPINFOEX Info() { var info = new STARTUPINFOEX(); info.cb = Marshal.SizeOf(info); return info; }

  /// Starts a process, waits for it at most 30 seconds, and stops it after
  /// them. It returns what happened, for the log.
  static string Run(string program, string line, uint flags, ref STARTUPINFOEX info, IntPtr job) {
    PROCESS_INFORMATION process;
    if (!CreateProcessW(program, line, IntPtr.Zero, IntPtr.Zero, false, flags | (job != IntPtr.Zero ? SUSPENDED : 0),
        IntPtr.Zero, null, ref info, out process))
      return "CreateProcess failed: " + Marshal.GetLastWin32Error();
    var note = "started";
    if (job != IntPtr.Zero) {
      note = AssignProcessToJobObject(job, process.hProcess) ? "started in the job" : "AssignProcessToJobObject failed: " + Marshal.GetLastWin32Error();
      ResumeThread(process.hThread);
    }
    if (WaitForSingleObject(process.hProcess, 30000) == 0x102) { TerminateProcess(process.hProcess, 1); note += ", stopped after 30 s"; }
    CloseHandle(process.hThread);
    CloseHandle(process.hProcess);
    return note;
  }

  static string Quoted(string program) { return "\"" + program + "\""; }

  /// The current way: CREATE_NO_WINDOW.
  public static string Baseline(string program) {
    var info = Info();
    return Run(program, Quoted(program), NO_WINDOW, ref info, IntPtr.Zero);
  }

  /// CREATE_NO_WINDOW with a hidden show state in the startup data.
  public static string HiddenShow(string program) {
    var info = Info();
    info.dwFlags = 0x1; // STARTF_USESHOWWINDOW
    info.wShowWindow = 0; // SW_HIDE
    return Run(program, Quoted(program), NO_WINDOW, ref info, IntPtr.Zero);
  }

  /// A job with each restriction of the user interface.
  public static string Job(string program) {
    var job = CreateJobObjectW(IntPtr.Zero, null);
    if (job == IntPtr.Zero) return "CreateJobObject failed: " + Marshal.GetLastWin32Error();
    try {
      uint limits = 0xFF; // JOB_OBJECT_UILIMIT_* : all
      if (!SetInformationJobObject(job, 4, ref limits, 4)) return "SetInformationJobObject failed: " + Marshal.GetLastWin32Error();
      var info = Info();
      return Run(program, Quoted(program), NO_WINDOW, ref info, job);
    } finally { CloseHandle(job); }
  }

  /// A console program in a pseudo console, which starts the program.
  public static string PseudoConsole(string program) {
    IntPtr inRead, inWrite, outRead, outWrite, console;
    if (!CreatePipe(out inRead, out inWrite, IntPtr.Zero, 0) || !CreatePipe(out outRead, out outWrite, IntPtr.Zero, 0))
      return "CreatePipe failed: " + Marshal.GetLastWin32Error();
    var size = new COORD(); size.X = 80; size.Y = 25;
    var result = CreatePseudoConsole(size, inRead, outWrite, 0, out console);
    if (result != 0) return "CreatePseudoConsole failed: " + result;
    // The output of the pseudo console must be read, or its client waits.
    var reader = new Thread(() => { var buffer = new byte[4096]; int read; while (ReadFile(outRead, buffer, buffer.Length, out read, IntPtr.Zero) && read > 0) { } });
    reader.IsBackground = true;
    reader.Start();
    var listSize = IntPtr.Zero;
    InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref listSize);
    var list = Marshal.AllocHGlobal(listSize);
    try {
      if (!InitializeProcThreadAttributeList(list, 1, 0, ref listSize)) return "InitializeProcThreadAttributeList failed";
      // PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE
      if (!UpdateProcThreadAttribute(list, 0, (IntPtr)0x00020016, console, (IntPtr)IntPtr.Size, IntPtr.Zero, IntPtr.Zero))
        return "UpdateProcThreadAttribute failed: " + Marshal.GetLastWin32Error();
      var info = Info();
      info.lpAttributeList = list;
      var cmd = Environment.GetEnvironmentVariable("ComSpec");
      return Run(cmd, "cmd.exe /d /c \"" + Quoted(program) + "\"", EXTENDED, ref info, IntPtr.Zero);
    } finally {
      DeleteProcThreadAttributeList(list);
      Marshal.FreeHGlobal(list);
      ClosePseudoConsole(console);
      CloseHandle(inRead); CloseHandle(inWrite); CloseHandle(outWrite); CloseHandle(outRead);
    }
  }

  /// CREATE_NO_WINDOW on a desktop of its own in the window station of this
  /// user.
  public static string Desktop(string program) {
    var desktop = CreateDesktopW("vvorkflow-helpers", IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, IntPtr.Zero);
    if (desktop == IntPtr.Zero) return "CreateDesktop failed: " + Marshal.GetLastWin32Error();
    try {
      var info = Info();
      info.lpDesktop = "WinSta0\\vvorkflow-helpers";
      return Run(program, Quoted(program), NO_WINDOW, ref info, IntPtr.Zero);
    } finally { CloseDesktop(desktop); }
  }

  /// CREATE_NO_WINDOW on a desktop of a window station of its own.
  public static string Station(string program) {
    var station = CreateWindowStationW("vvorkflow-helpers", 0, 0x10000000, IntPtr.Zero);
    if (station == IntPtr.Zero) return "CreateWindowStation failed: " + Marshal.GetLastWin32Error();
    var own = GetProcessWindowStation();
    IntPtr desktop = IntPtr.Zero;
    try {
      // A desktop opens in the window station of the calling process.
      if (!SetProcessWindowStation(station)) return "SetProcessWindowStation failed: " + Marshal.GetLastWin32Error();
      desktop = CreateDesktopW("default", IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, IntPtr.Zero);
      SetProcessWindowStation(own);
      if (desktop == IntPtr.Zero) return "CreateDesktop failed: " + Marshal.GetLastWin32Error();
      var info = Info();
      info.lpDesktop = "vvorkflow-helpers\\default";
      return Run(program, Quoted(program), NO_WINDOW, ref info, IntPtr.Zero);
    } finally {
      SetProcessWindowStation(own);
      if (desktop != IntPtr.Zero) CloseDesktop(desktop);
      CloseWindowStation(station);
    }
  }
}
'@
$terminal = if ($Conhost) { 'conhost' } else { 'default' }
$key = 'HKCU:\Console\%%Startup'
$names = 'DelegationConsole', 'DelegationTerminal'
$saved = @{}
try {
  if ($Conhost) {
    if (-not ($env:CI -and $env:GITHUB_ACTIONS)) { throw 'The default terminal changes only on a runner of CI.' }
    if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }
    $before = Get-ItemProperty -Path $key
    foreach ($name in $names) {
      $saved[$name] = $before.$name
      Set-ItemProperty -Path $key -Name $name -Value '{B23D10C0-E52E-411E-9D5B-C09FDF709C7D}'
    }
    "the default terminal of this user changed to the console host"
  }
  $trials = [ordered]@{
    baseline = { [HelperTrials]::Baseline($Program) }
    'hidden-show' = { [HelperTrials]::HiddenShow($Program) }
    job = { [HelperTrials]::Job($Program) }
    'pseudo-console' = { [HelperTrials]::PseudoConsole($Program) }
    desktop = { [HelperTrials]::Desktop($Program) }
    station = { [HelperTrials]::Station($Program) }
  }
  foreach ($name in $trials.Keys) {
    $mark = "$name-$terminal"
    Set-Content -Path (Join-Path $Marks $mark) -Value ''
    Start-Sleep -Milliseconds 300
    "${mark}: $(& $trials[$name])"
    Start-Sleep -Seconds 6
  }
} finally {
  if ($Conhost) {
    foreach ($name in $names) {
      if ($null -eq $saved[$name]) { Remove-ItemProperty -Path $key -Name $name -ErrorAction SilentlyContinue }
      else { Set-ItemProperty -Path $key -Name $name -Value $saved[$name] }
    }
    "the default terminal of this user restored"
  }
}
