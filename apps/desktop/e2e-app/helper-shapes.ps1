# Fake helper programs for the window test of the Agents view (app.test.ts),
# in the folder -Folder, which the test puts first on PATH. Run it with
# Windows PowerShell, whose Add-Type builds a program with windows:
#
# - agy.cmd, which the engine starts for the usage of Antigravity. Only while
#   the file `active` is in the folder, it runs Windows PowerShell in
#   `for /f` and then a console program, as a launcher does, and then
#   gui.exe.
# - gui.exe, a program with windows (the GUI subsystem) that starts a console
#   program without creation flags, as a runner of commands can.
param([string]$Folder)
$ErrorActionPreference = 'Stop'
Add-Type -OutputType WindowsApplication -OutputAssembly (Join-Path $Folder 'gui.exe') -TypeDefinition @'
using System.Diagnostics;

public static class Gui {
  public static void Main() {
    var start = new ProcessStartInfo("cmd.exe", "/d /c ping -n 3 127.0.0.1 >nul");
    start.UseShellExecute = false;
    using (var child = Process.Start(start)) child.WaitForExit();
  }
}
'@
Set-Content -Path (Join-Path $Folder 'agy.cmd') -Encoding ascii -Value @'
@echo off
if not exist "%~dp0active" goto done
for /f "delims=" %%I in ('powershell.exe -NoLogo -NoProfile -NonInteractive -Command "Write-Output launcher"') do set "SHAPE=%%I"
ping -n 2 127.0.0.1 >nul
"%~dp0gui.exe"
:done
echo {}
'@
