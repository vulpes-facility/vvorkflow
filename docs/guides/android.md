# Android

The Android app is a client of the engine on your PC or on a [Linux computer](linux-engine.md).\
Use it to open workspaces, change text files and use terminals.\
The files and the programs stay on that computer.\
The app is a preview.

## Install the app

Each release includes the signed APK `vvorkflow_<version>_arm64.apk`.\
The app needs an ARM64 device with Android 7.0 or later and uses the installed Android System WebView.\
The automated check of the app runs on Android 17.\
The app shows a notice when a newer release or the protocol of the PC asks for an update.

Use the Android app with the desktop app from the same release.\
Both MUST use the same protocol version.\
A PC of another version refuses the connection with an error that names both versions, such as `client 17, engine 18`.

## Pair with a PC

1. On the PC, open **Settings > Engine**, enable **Remote connections** and select the PC address and port on your private network.\
   Use a route the phone can reach, for example a Tailscale address.\
   Select **Allow pairing** and enter that address and port in the app on the phone.
2. Compare all eight digits.\
   On the PC, select **Read only** to read files or **Work** to also change files and run terminals.\
   You can change the selection, but the phone needs **Read files**.\
   A shell runs with the permissions of the PC user.
3. If the codes match, confirm on both devices.

[Permissions](remote-engines.md#permissions) explains the selection on the PC.\
[Shared workspaces](remote-engines.md#shared-workspaces) explains which folders the phone can open.

## Work in a workspace

Select a workspace under **Recent** or a folder under **Projects**.

- **Files** opens text files and keeps drafts on the phone.
- **Terminal** opens an existing session or starts one in a project folder.\
  Back leaves the shell running.

## Use a wide window

At a width of 840 CSS pixels or more, the list stays beside the file, the diff or the terminal.\
Select another row to change the item on the right.\
Use Back in the right pane to close that view.\
When the window gets narrower, the open item fills the window.

Use Tab to reach the list and the Up and Down arrows to move between rows.\
The following shortcuts work when Android sends them to the app.

| Keys         | Action                                      |
| ------------ | ------------------------------------------- |
| Ctrl+Shift+E | Show Files                                  |
| Ctrl+P       | Find a file with Quick Open                 |
| Ctrl+Shift+F | Search the text of the files                |
| Ctrl+Shift+G | Show Changes                                |
| Ctrl+S       | Save the file                               |
| Ctrl+Shift+V | Switch between Edit and Preview in Markdown |

When the terminal has the focus, the program in the terminal gets the keys.\
Connect a physical keyboard to hide the terminal key bar.\
Disconnect it to use the bar again.

Drag the pen over the text in an editor or terminal to select it.\
Use the pen button or a right click for **Copy** and **Select all**.\
If a terminal program takes mouse clicks, hold Shift when you right-click.

## Open a file in another app

In **Files**, tap the button beside a file and select **Open copy** to send the saved version on the PC to another Android app.\
The viewer gets read access to a private copy.\
Unsaved edits stay in vvorkflow.\
Programs and files over 256 MiB cannot open this way.
