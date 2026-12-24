# A real drag of a file from another program into the window of the app
# (system-input.test.ts), only on a runner of CI. A small window of Windows
# Forms starts a drag of the file -Path with DoDragDrop, as File Explorer
# does, while a thread of the script moves the mouse from it to the point
# -X, -Y in CSS pixels of the page of the window of the process -App
# (app-window.ps1), and releases the button there. -Scale is the device
# pixels of one CSS pixel. The process is per-monitor DPI aware, as the app is, so a display
# with a scale other than 100% gets no virtualized coordinates. The window
# is on the half of the screen away from the point, so it never covers the
# point, and closes after the drop, or after 30 seconds with no drop. Run it
# with `pwsh -STA`, because a drag of OLE needs a single-threaded apartment.
# It writes the windows under the point, with their process and whether they
# take drops (`RegisterDragDrop`), and the effect that DoDragDrop gives.
param([int]$App, [double]$Scale = 1, [double]$X, [double]$Y, [string]$Path)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class FileDrag {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit, Size = 40)] struct INPUT { [FieldOffset(0)] public uint type; [FieldOffset(8)] public MOUSEINPUT mi; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window, ref POINT point);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetProp(IntPtr window, string name);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);

  /// The windows under a point of the screen, from the deepest: the class,
  /// the process, and whether OLE has a drop target of the window.
  public static string Under(POINT point) {
    var parts = new List<string>();
    for (var window = WindowFromPoint(point); window != IntPtr.Zero; window = GetParent(window)) {
      var name = new StringBuilder(256);
      GetClassName(window, name, name.Capacity);
      uint process;
      GetWindowThreadProcessId(window, out process);
      var drop = GetProp(window, "OleDropTargetInterface") != IntPtr.Zero ? ", drop target" : "";
      parts.Add(name + " (process " + process + drop + ")");
    }
    return string.Join(" < ", parts);
  }

  /// Makes the coordinates of the process device pixels on each display.
  public static void DpiAware() {
    // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
    SetProcessDpiAwarenessContext(new IntPtr(-4));
    if (SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero)
      throw new InvalidOperationException("The thread cannot be DPI aware.");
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

  static void Send(uint flags, int x, int y) {
    var input = new INPUT { type = 0 };
    if (flags == 0) {
      // SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN.
      int left = GetSystemMetrics(76), top = GetSystemMetrics(77);
      int width = GetSystemMetrics(78), height = GetSystemMetrics(79);
      input.mi.dx = (int)((x - left) * 65535L / (width - 1));
      input.mi.dy = (int)((y - top) * 65535L / (height - 1));
      // MOUSEEVENTF_MOVE | MOUSEEVENTF_VIRTUALDESK | MOUSEEVENTF_ABSOLUTE.
      input.mi.dwFlags = 0x1 | 0x4000 | 0x8000;
    } else input.mi.dwFlags = flags;
    if (SendInput(1, new[] { input }, Marshal.SizeOf(typeof(INPUT))) != 1)
      throw new InvalidOperationException("SendInput: " + Marshal.GetLastWin32Error());
  }

  /// On a thread of its own, presses the left button at `from`, moves in
  /// small steps to `to`, and releases the button there. The press starts
  /// the drag of the window under `from`, whose loop waits for the moves.
  public static void Glide(POINT from, POINT to) {
    var thread = new Thread(() => {
      SetThreadDpiAwarenessContext(new IntPtr(-4));
      Thread.Sleep(300);
      Send(0, from.X, from.Y);
      Thread.Sleep(100);
      // MOUSEEVENTF_LEFTDOWN
      Send(0x2, 0, 0);
      for (int n = 1; n <= 30; n++) {
        Thread.Sleep(30);
        Send(0, from.X + (to.X - from.X) * n / 30, from.Y + (to.Y - from.Y) * n / 30);
      }
      // The target takes moves over it before the release.
      for (int n = 0; n < 5; n++) {
        Thread.Sleep(60);
        Send(0, to.X + n % 2, to.Y);
      }
      Send(0, to.X, to.Y);
      Thread.Sleep(200);
      // MOUSEEVENTF_LEFTUP
      Send(0x4, 0, 0);
    });
    thread.IsBackground = true;
    thread.Start();
  }
}
'@
Add-Type -AssemblyName System.Windows.Forms

if ([Threading.Thread]::CurrentThread.GetApartmentState() -ne 'STA') {
  throw 'A drag needs a single-threaded apartment: run pwsh with -STA.'
}
[FileDrag]::DpiAware()
. (Join-Path $PSScriptRoot 'app-window.ps1')
$window = [AppWindows]::Find($App)
if ($window -eq [IntPtr]::Zero) { throw "The process $App has no window." }
[FileDrag]::Top($window)
$target = [FileDrag]::Screen($window, $X * $Scale, $Y * $Scale)

$area = [Windows.Forms.Screen]::FromPoint([Drawing.Point]::new($target.X, $target.Y)).WorkingArea
$size = 200
$left = if ($target.X -lt $area.Left + $area.Width / 2) { $area.Right - $size - 20 } else { $area.Left + 20 }
$top = if ($target.Y -lt $area.Top + $area.Height / 2) { $area.Bottom - $size - 20 } else { $area.Top + 20 }
$form = [Windows.Forms.Form]::new()
$form.Text = 'Drag source'
$form.TopMost = $true
$form.StartPosition = 'Manual'
$form.Location = [Drawing.Point]::new($left, $top)
$form.Size = [Drawing.Size]::new($size, $size)
$data = [Windows.Forms.DataObject]::new()
$files = [Collections.Specialized.StringCollection]::new()
[void]$files.Add((Resolve-Path -LiteralPath $Path).ProviderPath)
$data.SetFileDropList($files)
$script:effect = 'no drag'
$form.Add_MouseDown({
    $script:effect = $form.DoDragDrop($data, [Windows.Forms.DragDropEffects]::Copy)
    $form.Close()
  })
$form.Add_Shown({
    $client = $form.ClientRectangle
    $center = $form.PointToScreen([Drawing.Point]::new($client.Width / 2, $client.Height / 2))
    $from = [FileDrag+POINT]@{ X = $center.X; Y = $center.Y }
    # An event handler gives no output to the pipeline.
    [Console]::Out.WriteLine("Target: $($target.X), $($target.Y) of the screen; app process $App; source $($from.X), $($from.Y) in $($form.Bounds)")
    [Console]::Out.WriteLine("Under the target: $([FileDrag]::Under($target))")
    [FileDrag]::Glide($from, $target)
  })
$timer = [Windows.Forms.Timer]::new()
$timer.Interval = 30000
$timer.Add_Tick({ $form.Close() })
$timer.Start()
[Windows.Forms.Application]::Run($form)
# The test reads the result of the drop in the app; the effect helps to tell
# a drag that never started from a drop that the app refused.
Write-Output "Drag effect: $script:effect"
