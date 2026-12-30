# Workspaces and the local engine

A workspace is a group of projects that opens in one window.\
The engine is a separate program that reads your files and runs your terminals.\
Your terminals continue when you close the app or open a different workspace.

## Open a workspace

Open a folder on its own or open a workspace file.\
Use **File > New window**, the command palette or `Cmd+Shift+N` on macOS (`Ctrl+Shift+N` on Windows and Linux) for another workspace.\
The new window starts on Welcome.\
Opening the same workspace on the same engine focuses its existing window.

The engine keeps the projects in `~/vvorkflow`.\
To use a different folder, set `VVORKFLOW_ROOT` to its absolute path before the engine starts, as [`.env.example`](../../.env.example) shows.

## Save and recover your work

Use Save to write the original file.\
Closing a file tab directly still asks whether to save or discard your edits.

When you switch workspaces or close the window, vvorkflow backs up open tabs and unsaved text.\
For local work, the engine keeps this backup.\
For a remote workspace, this app keeps a separate backup under `peer-workspaces` in its configuration folder.

The local engine stores plain text under `VVORKFLOW_ROOT/.vvorkflow/state/`, separate from the workspace file.\
Keep that directory private and out of version control.\
If a backup fails or exceeds 16 MiB, save the affected files and retry before leaving.\
After a crash, edits since the last successful backup can be lost.

## Close the app

The app connects to its local engine even when all workspaces are remote.\
Closing the last window releases that connection.\
A running terminal keeps the engine alive even after you close the app.\
The local engine stops 5 minutes after its last client disconnects and all terminal sessions end.\
To skip this wait, turn on **Settings > Engine > Stop the local engine when idle**.\
An engine that accepts [remote connections](remote-engines.md) stays available even with no clients.

While a local engine runs, the app stays available after you close the last window.

- On Windows, the app stays in the notification area.\
  Select its icon to open a window, or open its menu to stop the engine or to quit.
- On macOS, the app stays in the menu bar.\
  Select its icon to open the menu.
- On Linux, the app stays only if the desktop shows AppIndicator icons.\
  On GNOME, this can require an extension.

**Quit** ends the app, but the engine and its terminals keep running.

## Update the app

A desktop update restarts the app.\
The new engine opens the workspace and starts new terminals.\
The new engine connects directly to each earlier engine that still has a terminal.\
After the update, a paired device with terminal access can reconnect to those terminals when both engines support the handover.

Restarting the computer that runs the engine ends those processes.\
You can still recover files and drafts from the workspace backup.
