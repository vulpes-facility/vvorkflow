# A reader of the console input records, as a program that does not ask for
# the VT input of the console reads the keys, for system-input.test.ts. It
# turns on bracketed paste, prints `<Name>-ready`, keeps each key record
# until the press of `q`, and writes them to -Log as a JSON list of
# [virtual key, scan code, character, down, control key state].
param([string]$Name, [string]$Log)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class ConsoleRecords {
  [StructLayout(LayoutKind.Explicit, Size = 20)]
  struct INPUT_RECORD {
    [FieldOffset(0)] public ushort EventType;
    [FieldOffset(4)] public int KeyDown;
    [FieldOffset(10)] public ushort Vk;
    [FieldOffset(12)] public ushort Sc;
    [FieldOffset(14)] public char Uc;
    [FieldOffset(16)] public uint Cs;
  }
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr GetStdHandle(int handle);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetConsoleMode(IntPtr handle, out uint mode);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetConsoleMode(IntPtr handle, uint mode);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool ReadConsoleInputW(IntPtr handle, [Out] INPUT_RECORD[] records, uint length, out uint read);

  public static string Read() {
    // STD_INPUT_HANDLE
    var input = GetStdHandle(-10);
    uint mode;
    if (!GetConsoleMode(input, out mode)) throw new InvalidOperationException("GetConsoleMode: " + Marshal.GetLastWin32Error());
    // ENABLE_EXTENDED_FLAGS | ENABLE_WINDOW_INPUT: no line input, no echo,
    // no processed input and no VT input.
    SetConsoleMode(input, 0x88);
    var log = new StringBuilder("[");
    var records = new INPUT_RECORD[64];
    try {
      for (;;) {
        uint read;
        if (!ReadConsoleInputW(input, records, (uint)records.Length, out read))
          throw new InvalidOperationException("ReadConsoleInputW: " + Marshal.GetLastWin32Error());
        for (var i = 0; i < read; i++) {
          var record = records[i];
          // KEY_EVENT
          if (record.EventType != 1) continue;
          if (log.Length > 1) log.Append(',');
          log.AppendFormat("[{0},{1},{2},{3},{4}]", record.Vk, record.Sc, (int)record.Uc, record.KeyDown, record.Cs);
          if (record.KeyDown != 0 && record.Uc == 'q') return log.Append(']').ToString();
        }
      }
    } finally {
      SetConsoleMode(input, mode);
    }
  }
}
'@
[Console]::Out.Write("`e[?2004h$Name-ready`r`n")
$records = [ConsoleRecords]::Read()
[Console]::Out.Write("`e[?2004l")
[IO.File]::WriteAllText($Log, $records)
