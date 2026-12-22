# A passive observer of the windows that the programs on this desktop show,
# for the test of the helper programs of the app (app.test.ts). It writes a
# JSON line to -Out for each process that starts, with its parent, its start
# and its command line, for each top-level window that a process shows, with
# its class, its title and its process, and for each file that the test
# writes in the folder -Marks, until the file -Stop exists. It writes the
# file -Ready when it observes, and stops by itself after 10 minutes. It
# shows no window, takes no foreground, presses no key and changes no
# setting.
param([string]$Out, [string]$Ready, [string]$Stop, [string]$Marks)
$ErrorActionPreference = 'Stop'
# The default terminal of this user, which can take each new console.
$startup = Get-ItemProperty -Path 'HKCU:\Console\%%Startup' -ErrorAction SilentlyContinue
$terminal = "console $($startup.DelegationConsole) terminal $($startup.DelegationTerminal)"
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class WindowProbe {
  delegate void WinEventProc(IntPtr hook, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time);
  [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr module, WinEventProc proc, uint pid, uint thread, uint flags);
  [DllImport("user32.dll")] static extern bool UnhookWinEvent(IntPtr hook);
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int x; public int y; }
  [DllImport("user32.dll")] static extern bool PeekMessage(out MSG msg, IntPtr hwnd, uint min, uint max, uint remove);
  [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG msg);
  [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref MSG msg);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder text, int size);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int size);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct PROCESSENTRY32W {
    public uint dwSize; public uint cntUsage; public uint th32ProcessID; public IntPtr th32DefaultHeapID;
    public uint th32ModuleID; public uint cntThreads; public uint th32ParentProcessID; public int pcPriClassBase;
    public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
  }
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snapshot, ref PROCESSENTRY32W entry);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snapshot, ref PROCESSENTRY32W entry);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr process, out long creation, out long exit, out long kernel, out long user);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int kind, IntPtr data, int size, out int needed);

  /// The command line of a process (ProcessCommandLineInformation), or null.
  static string CommandLine(IntPtr process) {
    int size;
    NtQueryInformationProcess(process, 60, IntPtr.Zero, 0, out size);
    if (size <= 0) return null;
    var data = Marshal.AllocHGlobal(size);
    try {
      if (NtQueryInformationProcess(process, 60, data, size, out size) != 0) return null;
      // UNICODE_STRING: the length in bytes, then the buffer after alignment.
      int length = (ushort)Marshal.ReadInt16(data);
      return Marshal.PtrToStringUni(Marshal.ReadIntPtr(data, IntPtr.Size), length / 2);
    } finally { Marshal.FreeHGlobal(data); }
  }

  /// The start of a process in ms since the observer started, and its
  /// command line, as JSON members.
  static string Details(uint pid) {
    var process = OpenProcess(0x1000, false, pid);
    if (process == IntPtr.Zero) return "";
    try {
      long creation, exit, kernel, user;
      var created = GetProcessTimes(process, out creation, out exit, out kernel, out user)
        ? ",\"created\":" + (long)(DateTime.FromFileTimeUtc(creation) - start).TotalMilliseconds : "";
      var line = CommandLine(process);
      return created + (line == null ? "" : ",\"command\":" + Quote(line));
    } finally { CloseHandle(process); }
  }

  static StreamWriter output;
  static readonly HashSet<string> seen = new HashSet<string>();
  static readonly DateTime start = DateTime.UtcNow;
  static WinEventProc keep;

  static string Quote(string text) {
    var json = new StringBuilder("\"");
    foreach (var c in text ?? "") {
      if (c == '"' || c == '\\') json.Append('\\').Append(c);
      else if (c < ' ') json.AppendFormat("\\u{0:x4}", (int)c);
      else json.Append(c);
    }
    return json.Append('"').ToString();
  }

  static long Now() { return (long)(DateTime.UtcNow - start).TotalMilliseconds; }

  /// Writes each process that started since the last look.
  static void Processes() {
    var snapshot = CreateToolhelp32Snapshot(2, 0);
    if (snapshot == new IntPtr(-1)) return;
    var entry = new PROCESSENTRY32W();
    entry.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32W));
    for (var more = Process32FirstW(snapshot, ref entry); more; more = Process32NextW(snapshot, ref entry)) {
      var key = entry.th32ProcessID + "/" + entry.th32ParentProcessID + "/" + entry.szExeFile;
      if (seen.Add(key))
        output.WriteLine("{\"kind\":\"process\",\"t\":" + Now() + ",\"pid\":" + entry.th32ProcessID +
          ",\"ppid\":" + entry.th32ParentProcessID + ",\"name\":" + Quote(entry.szExeFile) +
          Details(entry.th32ProcessID) + "}");
    }
    CloseHandle(snapshot);
  }

  static void Shown(IntPtr hook, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time) {
    // A top-level window, not one of its parts.
    if (idObject != 0 || idChild != 0 || GetAncestor(hwnd, 2) != hwnd || !IsWindowVisible(hwnd)) return;
    Processes();
    uint pid;
    GetWindowThreadProcessId(hwnd, out pid);
    var name = new StringBuilder(256);
    GetClassName(hwnd, name, name.Capacity);
    var title = new StringBuilder(512);
    GetWindowText(hwnd, title, title.Capacity);
    output.WriteLine("{\"kind\":\"window\",\"t\":" + Now() + ",\"pid\":" + pid + ",\"class\":" +
      Quote(name.ToString()) + ",\"title\":" + Quote(title.ToString()) + "}");
  }

  static readonly HashSet<string> marked = new HashSet<string>();

  /// Writes each mark that the test wrote since the last look.
  static void Marks(string folder) {
    foreach (var file in Directory.GetFiles(folder))
      if (marked.Add(file))
        output.WriteLine("{\"kind\":\"mark\",\"t\":" + Now() + ",\"name\":" + Quote(Path.GetFileName(file)) + "}");
  }

  public static void Run(string path, string ready, string stop, string marks, string terminal) {
    output = new StreamWriter(path, false, new UTF8Encoding(false));
    output.AutoFlush = true;
    output.WriteLine("{\"kind\":\"setting\",\"t\":0,\"name\":" + Quote(terminal) + "}");
    keep = Shown;
    // EVENT_OBJECT_SHOW, out of context, without the windows of this process.
    var hook = SetWinEventHook(0x8002, 0x8002, IntPtr.Zero, keep, 0, 0, 2);
    if (hook == IntPtr.Zero) throw new InvalidOperationException("SetWinEventHook failed");
    Processes();
    File.WriteAllText(ready, "");
    while (!File.Exists(stop) && Now() < 600000) {
      MSG msg;
      while (PeekMessage(out msg, IntPtr.Zero, 0, 0, 1)) { TranslateMessage(ref msg); DispatchMessage(ref msg); }
      Processes();
      Marks(marks);
      Thread.Sleep(10);
    }
    UnhookWinEvent(hook);
    output.Dispose();
  }
}
'@
[WindowProbe]::Run($Out, $Ready, $Stop, $Marks, $terminal)
