# A window of another program for the foreground test of a handed start
# (foreground.test.ts). It takes the foreground and a key, so that the
# system gives it the foreground lock. Then a later start of the app hands a
# folder to the running app twice:
#
# 1. The probe starts it, as the program in the foreground, which may let
#    the app take the foreground.
# 2. The probe takes the foreground and a key again, and writes the file
#    -Ready. The test starts it, as a program that may not, and writes the
#    file -Done when it stops.
#
# For each, it prints as JSON the presses of an Alt key that another
# process sent, the program in the foreground when the start stopped, and
# whether the taskbar button of the app flashed; or that it could not observe
# them. It takes the foreground and presses a key, so it does nothing when
# the user gave input in the last 5 minutes. With -Check, it only prints the
# seconds since the last input.
param([string]$Exe, [string]$Folder, [string]$Ready, [string]$Done, [int]$App, [switch]$Check)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class ForegroundProbe {
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
  /// The seconds since the last input, or -1 when the system does not tell,
  /// so that a failure never looks idle.
  public static long IdleSeconds() { var i = new LASTINPUTINFO(); i.cbSize = (uint)Marshal.SizeOf(i); if (!GetLastInputInfo(ref i)) return -1; return ((uint)Environment.TickCount - i.dwTime) / 1000; }

  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  public static uint ForegroundProcess() { uint pid; GetWindowThreadProcessId(GetForegroundWindow(), out pid); return pid; }

  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit, Size = 40)] struct INPUT { [FieldOffset(0)] public uint type; [FieldOffset(8)] public KEYBDINPUT ki; }
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  /// Presses and releases a key that is not Alt.
  public static void Type(ushort vk) {
    var inputs = new INPUT[2];
    inputs[0].type = 1; inputs[0].ki.wVk = vk;
    inputs[1].type = 1; inputs[1].ki.wVk = vk; inputs[1].ki.dwFlags = 2;
    SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
  }

  /// The injected presses and releases of an Alt key.
  public static int SyntheticAlt;
  delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);
  [StructLayout(LayoutKind.Sequential)] struct KBDLLHOOKSTRUCT { public uint vkCode; public uint scanCode; public uint flags; public uint time; public IntPtr extra; }
  [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, HookProc proc, IntPtr module, uint thread);
  [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr wParam, IntPtr lParam);
  [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);
  static HookProc keep;
  static IntPtr hook;
  /// Starts to count the Alt keys, and returns whether the hook started.
  public static bool Watch() {
    keep = (code, wParam, lParam) => {
      var k = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
      // LLKHF_INJECTED, and VK_MENU, VK_LMENU or VK_RMENU.
      if ((k.flags & 0x10) != 0 && (k.vkCode == 0x12 || k.vkCode == 0xA4 || k.vkCode == 0xA5)) SyntheticAlt++;
      return CallNextHookEx(hook, code, wParam, lParam);
    };
    // WH_KEYBOARD_LL
    hook = SetWindowsHookEx(13, keep, GetModuleHandle(null), 0);
    return hook != IntPtr.Zero;
  }
  public static void Unwatch() { UnhookWindowsHookEx(hook); }

  /// The flashes of a taskbar button of the app, which the shell reports to
  /// a window that registers as a shell hook window.
  public static int Flashes;
  delegate IntPtr WndProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] static extern IntPtr SetWindowProc(IntPtr hWnd, int index, WndProc proc);
  [DllImport("user32.dll")] static extern IntPtr CallWindowProc(IntPtr previous, IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool RegisterShellHookWindow(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool DeregisterShellHookWindow(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterWindowMessage(string name);
  static WndProc keepProc;
  static IntPtr previousProc;
  /// Starts to count the flashes of the app, and returns whether the shell
  /// takes the window as a shell hook window.
  public static bool WatchFlashes(IntPtr window, uint app) {
    var shell = RegisterWindowMessage("SHELLHOOK");
    keepProc = (hWnd, msg, wParam, lParam) => {
      // HSHELL_FLASH: the taskbar button of the window lParam flashes.
      if (msg == shell && (long)wParam == 0x8006) {
        uint pid;
        GetWindowThreadProcessId(lParam, out pid);
        if (pid == app) Flashes++;
      }
      return CallWindowProc(previousProc, hWnd, msg, wParam, lParam);
    };
    // GWLP_WNDPROC
    previousProc = SetWindowProc(window, -4, keepProc);
    return previousProc != IntPtr.Zero && RegisterShellHookWindow(window);
  }
  public static void UnwatchFlashes(IntPtr window) { DeregisterShellHookWindow(window); }

  [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint action, uint param, ref uint value, uint flags);
  /// The time after the last input in which the system keeps the foreground
  /// for the program that got it (SPI_GETFOREGROUNDLOCKTIMEOUT).
  public static uint LockTimeout() { uint value = 0; SystemParametersInfo(0x2000, 0, ref value, 0); return value; }
}
'@

$idle = [ForegroundProbe]::IdleSeconds()
if ($Check) { @{ idle = $idle } | ConvertTo-Json -Compress; exit 0 }
if ($idle -lt 0) { @{ skipped = 'the idle time is unknown' } | ConvertTo-Json -Compress; exit 0 }
if ($idle -lt 300) { @{ skipped = "the user gave input $idle s ago" } | ConvertTo-Json -Compress; exit 0 }
$before = [ForegroundProbe]::GetForegroundWindow()
$form = [System.Windows.Forms.Form]::new()
$form.Text = 'Foreground probe'
$form.Width = 360; $form.Height = 100; $form.StartPosition = 'CenterScreen'; $form.TopMost = $true
$box = [System.Windows.Forms.TextBox]::new(); $box.Dock = 'Fill'
$form.Controls.Add($box)
$result = [ordered]@{ lockTimeout = [ForegroundProbe]::LockTimeout() }
function Foreground {
  if ([ForegroundProbe]::GetForegroundWindow() -eq $form.Handle) { 'probe' }
  elseif ([ForegroundProbe]::ForegroundProcess() -eq $App) { 'app' }
  else { 'other' }
}
function Note-Foreground([string]$name) {
  $result[$name] = [ordered]@{
    syntheticAlt = [ForegroundProbe]::SyntheticAlt
    foreground = Foreground
    flashed = [ForegroundProbe]::Flashes -gt 0
  }
  [ForegroundProbe]::SyntheticAlt = 0
  [ForegroundProbe]::Flashes = 0
}
function Take-Foreground {
  [void][ForegroundProbe]::SetForegroundWindow($form.Handle)
  [void]$box.Focus()
  $script:waited = 0
}
# Presses the key only while the probe has the foreground, so that the key
# never goes to the window of another program. It waits up to 1 s for the
# foreground, and returns whether it pressed the key.
function Type-Key {
  if ([ForegroundProbe]::GetForegroundWindow() -eq $form.Handle) {
    [ForegroundProbe]::Type(0x41)
    return $true
  }
  if (++$script:waited -lt 10) { return $null }
  return $false
}
function Stop-Probe {
  [ForegroundProbe]::UnwatchFlashes($form.Handle)
  $timer.Stop(); $form.Close()
}
# Each step runs on a tick of the timer once its condition holds.
$step = 'take'
$timer = [System.Windows.Forms.Timer]::new(); $timer.Interval = 100
$timer.add_Tick({
  switch ($script:step) {
    'take' { Take-Foreground; $script:step = 'type' }
    'type' {
      switch (Type-Key) {
        $true { $script:typed = 0; $script:step = 'first' }
        $false { $script:result = @{ skipped = 'the probe did not get the foreground' }; Stop-Probe }
      }
    }
    'first' {
      # The key gives the probe the foreground lock only if it arrives.
      if (-not $box.Text) {
        if (++$script:typed -ge 50) { $script:result = @{ skipped = 'the desktop takes no synthetic key' }; Stop-Probe }
        return
      }
      Note-Foreground 'before'
      $script:handed = Start-Process -FilePath $Exe -ArgumentList "`"$Folder`"" -WindowStyle Hidden -PassThru
      $script:step = 'first stops'
    }
    'first stops' {
      if ($script:handed.HasExited) { Note-Foreground 'fromForeground'; Take-Foreground; $script:step = 'retype' }
    }
    'retype' {
      # Without the foreground, the probe ends here, and the test shows that
      # the app kept it.
      switch (Type-Key) {
        $true { $script:step = 'second' }
        $false { Note-Foreground 'again'; Stop-Probe }
      }
    }
    'second' { Note-Foreground 'again'; Set-Content -Path $Ready -Value 'ready'; $script:step = 'second stops' }
    'second stops' {
      if (Test-Path $Done) { $script:waited = 0; $script:step = 'flash' }
    }
    # When the probe keeps the foreground, the flash of the app can come a
    # moment after the start stops.
    'flash' {
      if ((Foreground) -ne 'probe' -or [ForegroundProbe]::Flashes -gt 0 -or ++$script:waited -ge 50) {
        Note-Foreground 'fromOther'
        Stop-Probe
      }
    }
  }
})
# Without its observers, the probe measures nothing, which is not a zero.
$form.add_Shown({
  if (-not [ForegroundProbe]::Watch()) {
    $script:result = @{ unavailable = 'the keyboard hook did not start' }
    Stop-Probe
  } elseif (-not [ForegroundProbe]::WatchFlashes($form.Handle, $App)) {
    $script:result = @{ unavailable = 'the shell hook window did not start' }
    Stop-Probe
  } else {
    $timer.Start()
  }
})
[System.Windows.Forms.Application]::Run($form)
[ForegroundProbe]::Unwatch()
[void][ForegroundProbe]::SetForegroundWindow($before)
$result | ConvertTo-Json -Compress
