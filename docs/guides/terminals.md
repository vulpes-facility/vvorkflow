# Terminals

A terminal continues when you close the app, as [Close the app](workspaces.md#close-the-app) explains.

## Paste into a remote terminal

To send text or an image, put the cursor in the remote terminal and select **Paste** in its menu.\
You can also press Ctrl+V on Windows, Command+V on macOS or Ctrl+Shift+V on Linux.\
If the clipboard has both text and an image, the terminal pastes the text.\
The remote computer gets only what you paste.\
A shortcut of a program that reads its own clipboard still uses the clipboard of the remote computer.

For a screenshot, use an image that the clipboard can supply as a PNG of up to 16 MiB.\
The connection needs [permission to run terminals and write files](remote-engines.md#permissions).\
Use a program that accepts bracketed paste and a file path, such as an agent that can attach images.\
If the terminal runs on an earlier engine, update both computers and start a new terminal.

The status bar shows the transfer.\
Press Escape or Ctrl+C to cancel while the image uploads.\
If you cancel or leave the terminal during the upload, characters you typed while it was busy are discarded too.\
The program gets the path to the remote copy once.\
Check the attachment before you press Enter.

The engine keeps the copy until the terminal session ends.\
Closing the app can leave the session running.\
If the terminal reaches its limit of 256 images or 64 MiB, start a new terminal.\
Close a terminal when you no longer need its images.

## Open files from the output

Right-click a file link in terminal output to open the file, even for a local file outside the open folders.\
The menu has the actions of [Open a file in another app](files-and-search.md#open-a-file-in-another-app).

With a remote engine, use **Open in default app** or **Open with…** in this menu to open a checked copy of the file.\
Programs and folders from another computer do not open, and the file manager does not show a copy.

## View images

The built-in terminal can display Kitty graphics sent directly (`t=d`), SIXEL and iTerm2 inline images.\
The program that runs in the terminal selects the image format.\
If a program sends images through shared memory, the terminal cannot display them.\
To see an image at its original size, open the file in the Explorer.

### Images on Windows

The Windows desktop package includes [Microsoft ConPTY](https://www.nuget.org/packages/Microsoft.Windows.Console.ConPTY/1.25.261109001).\
If you move the Windows engine to another computer, keep `conpty.dll`, `OpenConsole.exe` and `LICENSE-conpty.txt` next to `vvorkflow-server.exe`.\
The console host that comes with Windows can discard SIXEL data.\
When a program offers iTerm2 inline PNG output, you can also use it in PowerShell and cmd.

### Images from Codex

**Settings > Agents > Codex > Start** and `vv ide launch codex` do not enable image previews.\
On macOS and Linux, you can ask [Codex CLI 0.180.0](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/terminal_capabilities/images.rs#L136-L138) to send Kitty graphics for one session.

```sh
env KITTY_WINDOW_ID=0 codex
```

Child processes of Codex inherit `KITTY_WINDOW_ID`.
