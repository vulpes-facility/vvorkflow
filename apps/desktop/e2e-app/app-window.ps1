# The windows of a process that the user sees, for the tests of the real app
# on Windows: dot-source this file, and then [AppWindows]::Find($pid) gives
# the top window of the process that the taskbar shows, a visible top-level
# window with no owner that is not a tool window, or [IntPtr]::Zero, and
# [AppWindows]::Shown($pid) tells whether it has one. It only reads the list
# of the windows. The main window of .NET (MainWindowHandle) does not tell
# it: the event loop of tao keeps a tool window with WS_VISIBLE and no size
# in each app, which can come first, and which is the only one after the last
# window of the app closes.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class AppWindows {
  delegate bool Visit(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(Visit visit, IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint command);
  [DllImport("user32.dll")] static extern IntPtr GetWindowLongPtrW(IntPtr window, int index);
  const uint GW_OWNER = 4;
  const int GWL_EXSTYLE = -20;
  const long WS_EX_TOOLWINDOW = 0x80;

  /// The first window of the process `id` in the order of the windows on
  /// the screen, from the top, that the taskbar shows, or IntPtr.Zero.
  public static IntPtr Find(uint id) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((window, data) => {
      uint process;
      GetWindowThreadProcessId(window, out process);
      if (process == id && IsWindowVisible(window) &&
          GetWindow(window, GW_OWNER) == IntPtr.Zero &&
          (GetWindowLongPtrW(window, GWL_EXSTYLE).ToInt64() & WS_EX_TOOLWINDOW) == 0)
        found = window;
      return found == IntPtr.Zero;
    }, IntPtr.Zero);
    return found;
  }

  public static bool Shown(uint id) { return Find(id) != IntPtr.Zero; }
}
'@
