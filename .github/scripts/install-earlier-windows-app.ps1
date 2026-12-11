# Installs the Windows app of the release before the latest, for the check of
# its update to the latest, and names the installed program and the version
# of the latest release in VVORKFLOW_INSTALLED_APP and
# VVORKFLOW_UPDATE_VERSION.
$tags = gh release list --repo $env:GITHUB_REPOSITORY --exclude-drafts --exclude-pre-releases --limit 2 --json tagName --jq '.[].tagName'
$latest, $earlier = $tags
Write-Output "Update from $earlier to $latest"
$folder = Join-Path $env:RUNNER_TEMP 'earlier'
gh release download $earlier --repo $env:GITHUB_REPOSITORY --pattern '*_x64-setup.exe' --dir $folder
$setup = (Get-ChildItem $folder -Filter '*_x64-setup.exe').FullName
Start-Process -FilePath $setup -ArgumentList '/S' -Wait
$app = (Get-ChildItem (Join-Path $env:LOCALAPPDATA 'vvorkflow') -Filter 'vvorkflow.exe' -Recurse -Depth 1 | Select-Object -First 1).FullName
if (-not $app) { throw 'The installer put no vvorkflow.exe in %LOCALAPPDATA%\vvorkflow.' }
Write-Output "Installed $app, version $((Get-Item $app).VersionInfo.ProductVersion)"
Get-ChildItem (Split-Path $app) | Select-Object Name | Format-Table -HideTableHeaders
"VVORKFLOW_INSTALLED_APP=$app" >> $env:GITHUB_ENV
"VVORKFLOW_UPDATE_VERSION=$($latest.TrimStart('v'))" >> $env:GITHUB_ENV
