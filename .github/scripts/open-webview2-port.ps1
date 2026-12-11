# Opens the port of remote debugging 9222 for the WebView2 of each program
# that the arguments name, such as vvorkflow.exe, and names it in
# VVORKFLOW_WEBVIEW2_PORT. WebView2 ignores the WEBVIEW2_* variables in an
# elevated process, as on the runners, and keeps the policies of HKLM.
$key = 'HKLM:\SOFTWARE\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments'
New-Item -Path $key -Force | Out-Null
foreach ($program in $args) {
  New-ItemProperty -Path $key -Name $program -Value '--remote-debugging-port=9222' -PropertyType String -Force | Out-Null
}
'VVORKFLOW_WEBVIEW2_PORT=9222' >> $env:GITHUB_ENV
