# Runs a new installer as the updater does, over the installed app of the
# latest release while its engine runs: the installer must write the new
# engine, and the engine of the earlier version must run on from its program
# moved aside (apps/desktop/src-tauri/windows/installer-hooks.nsh).
param([string]$Setup, [string]$NewEngine)

$latest = gh release list --repo $env:GITHUB_REPOSITORY --exclude-drafts --exclude-pre-releases --limit 1 --json tagName --jq '.[0].tagName'
$folder = Join-Path $env:RUNNER_TEMP 'latest'
gh release download $latest --repo $env:GITHUB_REPOSITORY --pattern '*_x64-setup.exe' --dir $folder
Start-Process -FilePath (Get-ChildItem $folder -Filter '*_x64-setup.exe').FullName -ArgumentList '/S' -Wait
$keys = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
$entry = Get-ItemProperty $keys -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -eq 'vvorkflow' } | Select-Object -First 1
$app = ($entry.DisplayIcon -split ',')[0].Trim('"')
$dir = Split-Path $app
Write-Output "Installed $latest in $dir"

$env:VVORKFLOW_ROOT = Join-Path $env:RUNNER_TEMP 'projects'
New-Item -ItemType Directory -Force $env:VVORKFLOW_ROOT | Out-Null
Start-Process -FilePath $app
$program = Join-Path $dir 'vvorkflow-server.exe'
$deadline = (Get-Date).AddSeconds(90)
do {
  Start-Sleep -Seconds 1
  $running = Get-CimInstance Win32_Process -Filter "Name='vvorkflow-server.exe'" | Where-Object { $_.ExecutablePath -eq $program } | Select-Object -First 1
} until ($running -or (Get-Date) -gt $deadline)
if (-not $running) { throw 'The engine of the installed app did not start.' }
Write-Output "The engine of $latest runs as process $($running.ProcessId)."

# The updater ends the app, not its engine, before it runs the installer.
Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $app } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
# Model a file handle left open during shutdown. A persistent lock must not
# move the running engine or truncate the desktop executable.
$oldApp = (Get-FileHash $app).Hash
$oldEngine = (Get-FileHash $program).Hash
$lock = [System.IO.File]::Open($app, 'Open', 'Read', 'Read')
try {
  $blocked = Start-Process -FilePath $Setup -ArgumentList '/S', '/UPDATE' -Wait -PassThru
  if ($blocked.ExitCode -ne 32 -or (Get-FileHash $app).Hash -ne $oldApp -or (Get-FileHash $program).Hash -ne $oldEngine) {
    throw 'The installer did not leave the locked installation intact.'
  }
  $retry = Start-Process -FilePath $Setup -ArgumentList '/P', '/UPDATE' -PassThru
  Start-Sleep -Seconds 4
} finally {
  $lock.Dispose()
}
if (-not $retry.WaitForExit(120000) -or $retry.ExitCode -ne 0) {
  throw 'The installer did not recover after the desktop executable was released.'
}
Get-ChildItem $dir | Format-Table Name, Length, LastWriteTime

if ((Get-FileHash $program).Hash -ne (Get-FileHash $NewEngine).Hash) {
  throw 'The installer kept the program of the engine of the earlier version.'
}
$earlier = Get-CimInstance Win32_Process -Filter "ProcessId=$($running.ProcessId)"
if (-not $earlier) { throw 'The engine of the earlier version ended.' }
Write-Output "The installer wrote the new engine; the earlier engine runs on from $($earlier.ExecutablePath)."
Stop-Process -Id $running.ProcessId -Force
