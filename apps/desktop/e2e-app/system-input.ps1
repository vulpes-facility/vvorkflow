# Real input of the system for the window of the app (system-input.test.ts),
# only on a runner of CI: it moves the mouse, presses keys, and puts the
# window on top. A press on the window gives it the foreground, as a press of
# a user does. It sends the steps of the JSON list in VVORKFLOW_INPUT_STEPS
# to the window of the process -App (app-window.ps1). Each point is in CSS
# pixels of the page, which fills the window, and -Scale is the device pixels
# of one. The
# thread of the script is per-monitor DPI aware, as the app is, so a display
# with a scale other than 100% gets no virtualized coordinates:
#   { "click": [x, y] }           a press and a release of the left button
#   { "move": [x, y] }            a move without a press
#   { "doubleClick": [x1, y1, x2, y2] } two close clicks of the left button
#   { "xButton": 1 }              a click of the Back (1) or Forward (2) button
#   { "drag": [x1, y1, x2, y2] }  a press, moves in small steps, a release
#   { "drag": [...], "hold": ["Control"] }  the same with keys held down
#   { "keys": ["Control", "Tab"] } keys that go down together and then up
#   { "doubleClick": [x1, y1, x2, y2, dx, dy] } two presses of the left
#                                   button, the second at the next point,
#                                   within the time of a double-click; the
#                                   first press moves by dx, dy before its
#                                   release, as a hand can
#   { "move": [x, y] }            moves with no button, in small steps
param([int]$App, [double]$Scale = 1, [switch]$LoadOnly)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;

public static class SystemInput {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit, Size = 40)] struct INPUT { [FieldOffset(0)] public uint type; [FieldOffset(8)] public MOUSEINPUT mi; [FieldOffset(8)] public KEYBDINPUT ki; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window, ref POINT point);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);

  /// Makes the coordinates of this thread device pixels on each display.
  public static void DpiAware() {
    // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
    if (SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero)
      throw new InvalidOperationException("The thread cannot be DPI aware.");
  }

  static void Send(INPUT input) {
    if (SendInput(1, new[] { input }, Marshal.SizeOf(typeof(INPUT))) != 1)
      throw new InvalidOperationException("SendInput: " + Marshal.GetLastWin32Error());
  }

  /// Puts the window on top of the windows that are not topmost.
  public static void Top(IntPtr window) {
    // HWND_TOPMOST, then HWND_NOTOPMOST; SWP_NOSIZE | SWP_NOMOVE | SWP_SHOWWINDOW.
    SetWindowPos(window, new IntPtr(-1), 0, 0, 0, 0, 0x43);
    SetWindowPos(window, new IntPtr(-2), 0, 0, 0, 0, 0x43);
  }

  /// The point of the screen of a point of the client area, in device pixels.
  public static POINT Screen(IntPtr window, double x, double y) {
    var point = new POINT { X = (int)Math.Round(x), Y = (int)Math.Round(y) };
    ClientToScreen(window, ref point);
    return point;
  }

  /// A point of the screen, in device pixels.
  public static POINT Point(double x, double y) {
    return new POINT { X = (int)Math.Round(x), Y = (int)Math.Round(y) };
  }

  /// The point of the pointer on the screen, in device pixels.
  public static POINT Current() {
    POINT point;
    GetCursorPos(out point);
    return point;
  }

  /// Moves the pointer to a point of the screen, as a mouse does.
  public static void Move(POINT point) {
    // SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN.
    int left = GetSystemMetrics(76), top = GetSystemMetrics(77);
    int width = GetSystemMetrics(78), height = GetSystemMetrics(79);
    var input = new INPUT { type = 0 };
    input.mi.dx = (int)((point.X - left) * 65535L / (width - 1));
    input.mi.dy = (int)((point.Y - top) * 65535L / (height - 1));
    // MOUSEEVENTF_MOVE | MOUSEEVENTF_VIRTUALDESK | MOUSEEVENTF_ABSOLUTE.
    input.mi.dwFlags = 0x1 | 0x4000 | 0x8000;
    Send(input);
  }

  /// Presses (`down`) or releases the left button.
  public static void Button(bool down) {
    var input = new INPUT { type = 0 };
    // MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP.
    input.mi.dwFlags = down ? 0x2u : 0x4u;
    Send(input);
  }

  /// Presses or releases XBUTTON1 (Back) or XBUTTON2 (Forward).
  public static void XButton(uint button, bool down) {
    if (button != 1 && button != 2) throw new ArgumentOutOfRangeException("button");
    var input = new INPUT { type = 0 };
    input.mi.mouseData = button;
    // MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP.
    input.mi.dwFlags = down ? 0x80u : 0x100u;
    Send(input);
  }

  /// Presses or releases a key, with the scan code of its position.
  public static void Key(ushort code, bool up) {
    var input = new INPUT { type = 1 };
    input.ki.wVk = code;
    input.ki.wScan = (ushort)MapVirtualKey(code, 0);
    // KEYEVENTF_EXTENDEDKEY for Page Up, Page Down and Insert, KEYEVENTF_KEYUP.
    input.ki.dwFlags = (code == 0x21 || code == 0x22 || code == 0x2d ? 0x1u : 0u) | (up ? 0x2u : 0u);
    Send(input);
  }

  public static void Pause(int ms) { Thread.Sleep(ms); }
}
'@
if ($LoadOnly) { return }

$codes = @{ Control = 0x11; Shift = 0x10; Alt = 0x12; Tab = 0x09; PageUp = 0x21; PageDown = 0x22; Insert = 0x2d; F5 = 0x74; F10 = 0x79; Q = 0x51; R = 0x52; V = 0x56 }
[SystemInput]::DpiAware()
. (Join-Path $PSScriptRoot 'app-window.ps1')
$window = [AppWindows]::Find($App)
if ($window -eq [IntPtr]::Zero) { throw "The process $App has no window." }
[SystemInput]::Top($window)
function At([double]$x, [double]$y) { [SystemInput]::Screen($window, $x * $Scale, $y * $Scale) }
foreach ($step in ($env:VVORKFLOW_INPUT_STEPS | ConvertFrom-Json)) {
  if ($step.click) {
    [SystemInput]::Move((At $step.click[0] $step.click[1]))
    [SystemInput]::Pause(50)
    [SystemInput]::Button($true)
    [SystemInput]::Pause(50)
    [SystemInput]::Button($false)
  } elseif ($step.doubleClick) {
    $x1, $y1, $x2, $y2, $dx, $dy = $step.doubleClick
    [SystemInput]::Move((At $x1 $y1))
    [SystemInput]::Pause(50)
    [SystemInput]::Button($true)
    [SystemInput]::Pause(30)
    if ($dx -or $dy) {
      for ($n = 1; $n -le 3; $n++) {
        [SystemInput]::Move((At ($x1 + $dx * $n / 3) ($y1 + $dy * $n / 3)))
        [SystemInput]::Pause(10)
      }
    }
    [SystemInput]::Button($false)
    [SystemInput]::Pause(60)
    [SystemInput]::Move((At $x2 $y2))
    [SystemInput]::Pause(30)
    [SystemInput]::Button($true)
    [SystemInput]::Pause(30)
    [SystemInput]::Button($false)
  } elseif ($step.move) {
    $x, $y = $step.move
    $from = [SystemInput]::Current()
    $to = At $x $y
    for ($n = 1; $n -le 5; $n++) {
      [SystemInput]::Move([SystemInput]::Point($from.X + ($to.X - $from.X) * $n / 5, $from.Y + ($to.Y - $from.Y) * $n / 5))
      [SystemInput]::Pause(20)
    }
    [SystemInput]::Pause(50)
  } elseif ($step.drag) {
    $x1, $y1, $x2, $y2 = $step.drag
    [SystemInput]::Move((At $x1 $y1))
    foreach ($name in @($step.hold | Where-Object { $_ })) { [SystemInput]::Key($codes[$name], $false) }
    [SystemInput]::Pause(50)
    [SystemInput]::Button($true)
    for ($n = 1; $n -le 20; $n++) {
      [SystemInput]::Pause(20)
      [SystemInput]::Move((At ($x1 + ($x2 - $x1) * $n / 20) ($y1 + ($y2 - $y1) * $n / 20)))
    }
    # The target takes a move over it before the release.
    [SystemInput]::Pause(50)
    [SystemInput]::Move((At $x2 $y2))
    [SystemInput]::Pause(50)
    [SystemInput]::Button($false)
    foreach ($name in @($step.hold | Where-Object { $_ })) { [SystemInput]::Key($codes[$name], $true) }
  } elseif ($step.xButton) {
    [SystemInput]::XButton($step.xButton, $true)
    [SystemInput]::Pause(50)
    [SystemInput]::XButton($step.xButton, $false)
  } elseif ($step.keys) {
    foreach ($name in $step.keys) { [SystemInput]::Key($codes[$name], $false) }
    [SystemInput]::Pause(30)
    for ($n = $step.keys.Count - 1; $n -ge 0; $n--) { [SystemInput]::Key($codes[$step.keys[$n]], $true) }
  } else { throw "An unknown step: $($step | ConvertTo-Json -Compress)" }
  [SystemInput]::Pause(200)
}
