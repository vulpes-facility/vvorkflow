# Keyboard input to the real Save As dialog of the app on the Windows runner.
# No destination means that the user presses Esc.
param([int]$App, [string]$Destination)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:VVORKFLOW_SYSTEM_INPUT -ne '1') {
  throw 'Run only in the system input job.'
}
. (Join-Path $PSScriptRoot 'system-input.ps1') -App $App -LoadOnly
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class SaveDialog {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);

  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder name, int size);
  // The Windows CI runner uses English. A warning on top of Save As is
  // also a #32770 dialog of the app. Never send it a key.
  public static IntPtr Active(uint app) {
    var window = GetForegroundWindow();
    var name = new StringBuilder(128);
    uint id;
    GetWindowThreadProcessId(window, out id);
    if (id != app || !IsWindowVisible(window) || !IsWindowEnabled(window))
      return IntPtr.Zero;
    GetClassName(window, name, name.Capacity);
    if (name.ToString() != "#32770") return IntPtr.Zero;
    GetWindowText(window, name, name.Capacity);
    if (name.Length == 0) return IntPtr.Zero;
    if (name.ToString() != "Save As")
      throw new InvalidOperationException("Unexpected dialog: " + name);
    return window;
  }
}
'@
$limit = [DateTime]::UtcNow.AddSeconds(10)
while (($dialog = [SaveDialog]::Active($App)) -eq [IntPtr]::Zero) {
  if ([DateTime]::UtcNow -gt $limit) { throw 'Save As did not take the foreground.' }
  Start-Sleep -Milliseconds 100
}
function Press-DialogKey([uint16]$Code, [switch]$Control) {
  if ([SaveDialog]::Active($App) -ne $dialog) { throw 'Save As lost the foreground.' }
  if ($Control) { [SystemInput]::Key(0x11, $false) }
  [SystemInput]::Key($Code, $false)
  [SystemInput]::Pause(40)
  [SystemInput]::Key($Code, $true)
  if ($Control) { [SystemInput]::Key(0x11, $true) }
  [SystemInput]::Pause(200)
}
if ($Destination) {
  if (Test-Path -LiteralPath $Destination) { throw 'The copy must be new.' }
  Set-Clipboard -Value $Destination
  Press-DialogKey 0x41 -Control # Select all
  Press-DialogKey 0x56 -Control # Paste
  Press-DialogKey 0x0D # Enter
} else {
  Press-DialogKey 0x1B # Escape
}
$limit = [DateTime]::UtcNow.AddSeconds(10)
while ([SaveDialog]::IsWindowVisible($dialog)) {
  if ([DateTime]::UtcNow -gt $limit) { throw 'The native Save As dialog stayed open.' }
  Start-Sleep -Milliseconds 100
}
