# The native picker is outside the WebView. Use the controls of this app only.
param([int]$Application, [string]$Folder)
$ErrorActionPreference = 'Stop'
$process = Get-Process -Id $Application
if ($process.Path -ne [IO.Path]::GetFullPath($env:VVORKFLOW_APP)) { throw 'Unexpected app' }
$dir = Get-Item -LiteralPath $Folder
if ($dir.Name -ne 'return-here' -or $dir.Parent.Name -ne 'projects' -or
    !$dir.PSIsContainer -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
  throw 'Unexpected folder'
}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
# UI Automation can report both controls as panes without a Value or
# Invoke pattern. Send the path and the click to their native handles.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FolderPicker {
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, string text,
                                         uint flags, uint ms, out IntPtr result);
  [DllImport("user32.dll")]
  static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  public static void Open(IntPtr field, IntPtr button, string path) {
    IntPtr ok;
    if (SendMessageTimeout(field, 0x000C, IntPtr.Zero, path, 2, 3000, out ok) == IntPtr.Zero
        || ok == IntPtr.Zero) throw new Exception("The picker refused the folder");
    if (!PostMessage(button, 0x00F5, IntPtr.Zero, IntPtr.Zero))
      throw new Exception("Cannot select the folder");
  }
}
'@
$element = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]
$pidFilter = [System.Windows.Automation.PropertyCondition]::new($element::ProcessIdProperty, $Application)
$classFilter = [System.Windows.Automation.PropertyCondition]::new($element::ClassNameProperty, '#32770')
$filter = [System.Windows.Automation.AndCondition]::new($pidFilter, $classFilter)
function Find-PickerControl([string]$id) {
  $condition = [System.Windows.Automation.PropertyCondition]::new($element::AutomationIdProperty, $id)
  $dialog.FindFirst($scope::Descendants, $condition)
}

$limit = [DateTime]::UtcNow.AddSeconds(10)
do {
  if ($process.HasExited) { throw 'The app closed' }
  $dialog = $null
  foreach ($window in $element::RootElement.FindAll($scope::Children, $pidFilter)) {
    if ($window.Current.ClassName -eq '#32770') { $dialog = $window; break }
    $dialog = $window.FindFirst($scope::Children, $filter)
    if ($dialog) { break }
  }
  if ($dialog) {
    $edit = Find-PickerControl '1152'
    $ok = Find-PickerControl '1'
    if ($edit -and $ok -and $edit.Current.IsEnabled -and $ok.Current.IsEnabled) {
      if ($edit.Current.ProcessId -ne $Application -or $edit.Current.ClassName -ne 'Edit' -or
          $ok.Current.ProcessId -ne $Application -or $ok.Current.ClassName -ne 'Button') {
        throw 'Unexpected controls'
      }
      [FolderPicker]::Open($edit.Current.NativeWindowHandle, $ok.Current.NativeWindowHandle, $dir.FullName)
      return
    }
  }
  Start-Sleep -Milliseconds 100
} while ([DateTime]::UtcNow -lt $limit)
throw 'No folder picker for the app'
