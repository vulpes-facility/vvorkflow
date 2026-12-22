# A passive sampler of the processes of a run of the performance baseline
# (docs/conventions/performance.md). Every -Interval milliseconds, it reads
# the process ids in the file -Roots, one for each line, and writes a JSON
# line to -Out for each process in their trees: the time in ms since the
# epoch, the root, the process id, its parent, its name, its working set and
# private bytes, and its processor time and the part of it in the kernel,
# in ms. It stops when the file -Stop
# exists, and by itself after two hours. It shows no window, takes no
# foreground, presses no key and changes no setting.
param([string]$Out, [string]$Roots, [string]$Stop, [int]$Interval = 1000)
$ErrorActionPreference = 'Stop'
$writer = [System.IO.StreamWriter]::new($Out, $true)
$deadline = (Get-Date).AddHours(2)
try {
  while (-not (Test-Path $Stop) -and (Get-Date) -lt $deadline) {
    $ids = @()
    if (Test-Path $Roots) {
      $ids = @(Get-Content $Roots | Where-Object { $_ -match '^\d+$' } | ForEach-Object { [int]$_ })
    }
    if ($ids.Count -gt 0) {
      $children = @{}
      # CIM gives UInt32 ids, and a hashtable never matches them with the
      # Int32 ids of Get-Process: each key is an Int32.
      foreach ($p in Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId) {
        $parentId = [int]$p.ParentProcessId
        if (-not $children.ContainsKey($parentId)) { $children[$parentId] = @() }
        $children[$parentId] += [int]$p.ProcessId
      }
      $processes = @{}
      foreach ($p in Get-Process) { $processes[$p.Id] = $p }
      $t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
      $seen = @{}
      foreach ($root in $ids) {
        $queue = [System.Collections.Generic.Queue[object]]::new()
        $queue.Enqueue(@($root, 0))
        while ($queue.Count -gt 0) {
          $id, $parent = $queue.Dequeue()
          $id = [int]$id
          if ($seen.ContainsKey($id) -or -not $processes.ContainsKey($id)) { continue }
          $seen[$id] = $true
          $p = $processes[$id]
          $cpu = 0
          $kernel = 0
          try {
            $cpu = [math]::Round($p.TotalProcessorTime.TotalMilliseconds)
            $kernel = [math]::Round($p.PrivilegedProcessorTime.TotalMilliseconds)
          } catch { }
          $line = @{ t = $t; root = $root; pid = $id; ppid = $parent; name = $p.ProcessName;
            ws = $p.WorkingSet64; private = $p.PrivateMemorySize64; cpu = $cpu; kernel = $kernel } |
            ConvertTo-Json -Compress
          $writer.WriteLine($line)
          if ($children.ContainsKey($id)) {
            foreach ($child in $children[$id]) { $queue.Enqueue(@($child, $id)) }
          }
        }
      }
      $writer.Flush()
    }
    Start-Sleep -Milliseconds $Interval
  }
} finally {
  $writer.Dispose()
}
