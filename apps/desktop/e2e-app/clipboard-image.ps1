# Reads the image of the clipboard as Claude Code does on Windows, through
# System.Windows.Forms in Windows PowerShell, for system-input.test.ts, and
# prints its size.
Add-Type -AssemblyName System.Windows.Forms
$image = [System.Windows.Forms.Clipboard]::GetImage()
if ($null -eq $image) { 'clipboard-empty' } else { "clipboard-image $($image.Width)x$($image.Height)" }
