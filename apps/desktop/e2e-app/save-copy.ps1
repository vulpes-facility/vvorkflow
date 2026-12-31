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
  delegate bool Visitor(IntPtr window, IntPtr param);
  [DllImport("user32.dll")] static extern bool EnumWindows(Visitor visit, IntPtr param);
  public static string Describe(uint app) {
    var result = new StringBuilder();
    EnumWindows((window, _) => {
      uint id;
      GetWindowThreadProcessId(window, out id);
      if (id == app && IsWindowVisible(window)) {
        var buffer = new StringBuilder(100);
        GetClassName(window, buffer, buffer.Capacity);
        result.AppendFormat("[{0} {1} active={2} enabled={3}", window, buffer, window == GetForegroundWindow(), IsWindowEnabled(window));
        if (buffer.ToString() == "#32770") {
          GetWindowText(window, buffer, buffer.Capacity);
          result.AppendFormat(" title={0}", buffer);
        }
        result.Append("]");
      }
      return true;
    }, IntPtr.Zero);
    return result.ToString();
  }

  public static IntPtr Active(uint app) {
    var window = GetForegroundWindow();
    var name = new StringBuilder(64);
    uint id;
    GetWindowThreadProcessId(window, out id);
    GetClassName(window, name, name.Capacity);
    return id == app && name.ToString() == "#32770" && IsWindowEnabled(window)
      ? window : IntPtr.Zero;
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
[SystemInput]::Pause(300)
Write-Output ([SaveDialog]::Describe($App))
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
[SystemInput]::Pause(300)
Write-Output ([SaveDialog]::Describe($App))
