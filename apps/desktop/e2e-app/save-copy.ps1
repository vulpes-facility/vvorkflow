# Keyboard input to the real Save As dialog of the app on the Windows runner.
# No destination means that the user presses Esc.
param([int]$App, [string]$Destination)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:VVORKFLOW_SYSTEM_INPUT -ne '1') {
  throw 'Run only in the system input job.'
}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class SaveDialog {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);

  public static bool Active(uint app) {
    var window = GetForegroundWindow();
    var name = new StringBuilder(64);
    uint id;
    GetWindowThreadProcessId(window, out id);
    GetClassName(window, name, name.Capacity);
    return id == app && name.ToString() == "#32770";
  }
}
'@
$limit = [DateTime]::UtcNow.AddSeconds(10)
while (![SaveDialog]::Active($App)) {
  if ([DateTime]::UtcNow -gt $limit) { throw 'Save As did not take the foreground.' }
  Start-Sleep -Milliseconds 100
}
if (!$Destination) {
  [System.Windows.Forms.SendKeys]::SendWait('{ESC}')
  return
}
if (Test-Path -LiteralPath $Destination) { throw 'The copy must be new.' }
Set-Clipboard -Value $Destination
[System.Windows.Forms.SendKeys]::SendWait('^a^v')
if (![SaveDialog]::Active($App)) { throw 'Save As lost the foreground.' }
[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
