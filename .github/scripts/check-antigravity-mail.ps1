# Only a disposable Windows account can test the real Known Folder paths.
# Do not start an agent conversation or use a developer's plugin directory.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if (-not $IsWindows -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
  throw 'Use a fresh GitHub-hosted Windows runner.'
}

$engine = Join-Path (Split-Path $env:VVORKFLOW_INSTALLED_APP) 'vvorkflow-server.exe'
if ((& $engine --version) -ne "vvorkflow-server $env:VVORKFLOW_UPDATE_VERSION") {
  throw 'The installed engine does not match the update.'
}
$previous = Join-Path $env:GITHUB_WORKSPACE 'previous/plugins/vvorkflow-mail'
$oldName = 'vvorkflow-mail'
$name = 'vpager'

$plugins = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.gemini/config/plugins'
$directory = Join-Path $plugins $name
if (Test-Path -LiteralPath $directory) { throw 'The plugin folder must be empty.' }

# The Windows x64 payload and SHA-512 from Google's Antigravity CLI installer.
$base = 'https://storage.googleapis.com/antigravity-public/antigravity-cli'
$uri = "$base/1.5.31-6688508300099584/windows-x64/cli_windows_x64.exe"
$sha512 = '3908c615d207cade5a119d94c91dfd00de7e23013fffa5fc7892911991de0fe9a24bd4b0a68a191fdf0cc510d44eb03dfd1ddd801973ee62bc5218986782a65f'
$bin = New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP 'agy-check')
$agy = Join-Path $bin 'agy.exe'
Invoke-WebRequest -Uri $uri -OutFile $agy
if ((Get-FileHash $agy -Algorithm SHA512).Hash -ne $sha512) {
  throw 'Unexpected Antigravity CLI checksum.'
}
$env:PATH = "$bin;$env:PATH"

function Get-MailPlugin {
  $entries = & $agy plugin list --json | ConvertFrom-Json
  $entries | Where-Object { ($_.name -eq $name -or $_.name -eq $oldName) -and $_.enabled }
}

function Confirm-MailPlugin {
  param([string]$Expected = $name)
  $directory = Join-Path $plugins $Expected
  $active = @(Get-MailPlugin)
  if ($active.Count -ne 1 -or $active[0].name -ne $Expected) {
    throw 'Expected one active mail plugin.'
  }
  $skill = Join-Path $directory "skills/$Expected/SKILL.md"
  if (-not (Test-Path -LiteralPath $skill -PathType Leaf)) {
    throw 'The mail skill is missing from the installed plugin.'
  }
  if (-not (Test-Path -LiteralPath (Join-Path $directory 'hooks.json') -PathType Leaf)) {
    throw 'The mail hooks are missing from the installed plugin.'
  }
  return $active[0].version
}

Set-Location $bin
if (@(Get-MailPlugin).Count -ne 0) { throw 'Expected a new account.' }
'yes' | & $engine plugin install agy
$current = Confirm-MailPlugin
Write-Output "New installation of $name $current passed."

'yes' | & $engine plugin uninstall agy
if (@(Get-MailPlugin).Count -ne 0) { throw 'The plugin was not removed.' }
& $agy plugin install $previous
$old = Confirm-MailPlugin $oldName
if ($old -ne '1.1.1') { throw 'Expected the plugin from 0.11.0.' }
'yes' | & $engine plugin install agy
if ((Confirm-MailPlugin) -ne $current -or $old -eq $current) {
  throw 'Reinstallation did not get the bundled version.'
}
Write-Output "Reinstallation from $old to $current passed with one active copy."
