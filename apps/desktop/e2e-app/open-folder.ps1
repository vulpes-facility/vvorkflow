# The native picker is outside the WebView. Use the controls of this app only.
param([int]$Application, [string]$Folder)
$ErrorActionPreference = 'Stop'
$process = Get-Process -Id $Application
if ($process.Path -ne [IO.Path]::GetFullPath($env:VVORKFLOW_APP)) { throw 'Unexpected app' }
$dir = Get-Item -LiteralPath $Folder
if ($dir.Name -ne 'return-here' -or $dir.Parent.Name -ne 'projects' -or
    $dir.Parent.Parent.Name -ne 'same-window' -or $dir.Parent.Parent.Parent.Name -notlike 'vv-app-*' -or
    !$dir.PSIsContainer -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
  throw 'Unexpected folder'
}
# A UI Automation ID can repeat under other parents in the same dialog.
# Match the native control ID, class, process and dialog together.
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class FolderPicker {
  delegate bool Visit(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(Visit visit, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Visit visit, IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern int GetClassName(IntPtr window, StringBuilder name, int size);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, string text,
                                         uint flags, uint ms, out IntPtr result);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, StringBuilder text,
                                         uint flags, uint ms, out IntPtr result);
  [DllImport("user32.dll")]
  static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);

  static List<IntPtr> Find(uint app, IntPtr parent, string type, int id) {
    var matches = new List<IntPtr>();
    Visit visit = (window, data) => {
      uint process;
      GetWindowThreadProcessId(window, out process);
      if (process != app || !IsWindowVisible(window)) return true;
      if (parent != IntPtr.Zero && GetDlgCtrlID(window) != id) return true;
      var name = new StringBuilder(128);
      GetClassName(window, name, name.Capacity);
      if (name.ToString() == type) matches.Add(window);
      return true;
    };
    if (parent == IntPtr.Zero) EnumWindows(visit, IntPtr.Zero);
    else EnumChildWindows(parent, visit, IntPtr.Zero);
    return matches;
  }

  // Return a diagnostic while the picker is opening. Once the path has
  // been sent, never retry against a different window.
  public static string TryOpen(uint app, string path) {
    var dialogs = Find(app, IntPtr.Zero, "#32770", 0);
    if (dialogs.Count != 1) return "Visible dialogs: " + dialogs.Count;
    var dialog = dialogs[0];
    var fields = Find(app, dialog, "Edit", 1152);
    var buttons = Find(app, dialog, "Button", 1);
    if (fields.Count != 1 || buttons.Count != 1)
      return "Folder fields: " + fields.Count + ", select buttons: " + buttons.Count;
    var field = fields[0];
    var button = buttons[0];
    if (!IsWindowEnabled(dialog) || !IsWindowEnabled(field) || !IsWindowEnabled(button))
      return "The folder picker is disabled";

    IntPtr ok;
    if (SendMessageTimeout(field, 0x000C, IntPtr.Zero, path, 2, 3000, out ok) == IntPtr.Zero
        || ok == IntPtr.Zero) throw new Exception("The picker refused the folder");
    var text = new StringBuilder(path.Length + 2);
    if (SendMessageTimeout(field, 0x000D, (IntPtr)text.Capacity, text, 2, 3000, out ok) == IntPtr.Zero
        || text.ToString() != path) throw new Exception("The picker changed the folder");
    dialogs = Find(app, IntPtr.Zero, "#32770", 0);
    buttons = Find(app, dialog, "Button", 1);
    if (dialogs.Count != 1 || dialogs[0] != dialog || !IsWindowEnabled(dialog) ||
        buttons.Count != 1 || buttons[0] != button || !IsWindowEnabled(button))
      throw new Exception("The picker changed before selection");
    if (!PostMessage(button, 0x00F5, IntPtr.Zero, IntPtr.Zero))
      throw new Exception("Cannot select the folder");
    return null;
  }
}
'@
$limit = [DateTime]::UtcNow.AddSeconds(10)
do {
  if ($process.HasExited) { throw 'The app closed' }
  $pending = [FolderPicker]::TryOpen($Application, $dir.FullName)
  if (!$pending) { return }
  Start-Sleep -Milliseconds 100
} while ([DateTime]::UtcNow -lt $limit)
throw "No unique folder picker for the app. $pending"
