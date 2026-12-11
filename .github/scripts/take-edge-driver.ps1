# Downloads the WebDriver of Edge of the version of the WebView2 runtime of
# the runner, which drives WebView2 only at its own version, and names it in
# VVORKFLOW_NATIVE_DRIVER for the next steps.
$key = 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
$version = (Get-ItemProperty $key).pv
Write-Output "WebView2 runtime $version"
Invoke-WebRequest "https://msedgedriver.microsoft.com/$version/edgedriver_win64.zip" -OutFile "$env:RUNNER_TEMP\edgedriver.zip"
Expand-Archive "$env:RUNNER_TEMP\edgedriver.zip" -DestinationPath "$env:RUNNER_TEMP\edgedriver" -Force
& "$env:RUNNER_TEMP\edgedriver\msedgedriver.exe" --version
"VVORKFLOW_NATIVE_DRIVER=$env:RUNNER_TEMP\edgedriver\msedgedriver.exe" >> $env:GITHUB_ENV
