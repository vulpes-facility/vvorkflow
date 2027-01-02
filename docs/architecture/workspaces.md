# Projects and workspaces

[Architecture](../architecture.md) / [Roadmap](../roadmap.md)

## Projects root

1. The engine has one projects root: `~/vvorkflow`, or the folder in `VVORKFLOW_ROOT`.\
   `VVORKFLOW_ROOT` MUST be an absolute path to a folder.\
   An empty value is the same as no value.\
   The path of the root MUST be UTF-8, because the protocol sends paths as text.
2. At start, the engine checks the root, and stops with a message when it is not correct.\
   It makes `~/vvorkflow` when that folder does not exist.
3. A project is a folder directly in the root.\
   A name that starts with `.`, or that is not UTF-8, is not a project.\
   A symbolic link that leads out of the root is not a project, because the engine reads the root through a directory handle.
4. `project.create` makes a project: a new, empty folder in the root, through the same handle.\
   The engine refuses it when the path of the root no longer leads to that handle, because the answer gives the path of the project.\
   Its name is one name that Linux, macOS, and Windows accept as a file name, and it does not start with `.`.\
   The engine refuses a name that is in the root already, and does not change that folder.\
   The engine does not run `git init`: the user does that in a terminal.
5. Explorer groups the open worktrees of one repository by the hash of its common Git directory.\
   The selected checkout stays current, including a submodule or a checkout with a separate Git directory.\
   `folder.open` tells the main worktree of the repository with the optional field `main`, which an engine before it leaves out; Explorer then marks no worktree.\
   The engine MUST also open each verified local checkout, in any folder.\
   It MUST skip an invalid, duplicate, missing or bare checkout without stopping discovery.\
   For automatic discovery of the main checkout, the common directory MUST be its `.git` directory.\
   The engine reads the [Git registration files](https://git-scm.com/docs/gitrepository-layout) directly because `git worktree list` can look up a target before the engine checks its path.\
   It reads up to 4,096 entries in `worktrees` in the common directory and at most 64 KiB per file.\
   Only regular files without links can supply the registration, the branch and the checkout marker.\
   The engine MUST check the path text before a lookup, refuse device names and network paths to another share, and check the real UTF-8 path, volume and reserved names.\
   The `gitdir` file of each other linked checkout MUST name its `.git` file, which MUST point back to that registration.\
   The registration's `commondir` MUST point to the same common directory.\
   A remote request MUST pass both the text and the real path checks of [Shared workspaces](peers.md#shared-workspaces).\
   The reply gives no path, name, count or error for an omitted checkout.\
   A nested checkout has its own Explorer tree, search results and file events.\
   The parent MUST exclude a registered nested checkout even when its backlink is broken.\
   The app MUST NOT open Git data as a checkout.
6. The desktop app can also open other folders on its own computer, as in VS Code.\
   A remote client can open only the projects in the root and the projects of the workspaces that the owner shared ([Shared workspaces](peers.md#shared-workspaces)).

Status: done (M3), with the methods `project.list` and `project.create`.\
The Welcome tab shows the projects, or the message of a root that is not correct.\
Its New project action asks for a name in a dialog, makes the project, and opens it.\
The engine process stops on a root that is not correct, and the app shows its message.

[`conventions/engine.md`](../conventions/engine.md) gives the rules that keep each request in these folders.

## Workspaces

```text
open a workspace ──► its projects in the Explorer, its tabs back in the editor area
open another one ──► its tabs take the place of the last tabs; the terminals continue in the engine
```

### Workspace

1. A workspace is a group of projects, as a workspace of VS Code or a solution of Visual Studio ([Decisions](../core-values.md#decisions)).\
   A project is a folder of the projects root, or another folder on the computer of the engine ([Projects root](#projects-root), rule 6), with the worktrees of its repository.
2. A workspace file keeps the projects and the settings of a workspace.\
   It is a JSON file with the extension `.vvorkflow-workspace`, which the user saves where they like, also in a repository, as a `.code-workspace` file of VS Code.\
   The name of the workspace is the name of the file without the extension.\
   A relative path is relative to the folder of the file.

   ```json
   {
     "projects": [{ "path": "api" }, { "path": "/Users/me/code/web" }],
     "settings": { "terminalProfile": "zsh" }
   }
   ```

3. A project that the user opens alone is a workspace of one project, with no workspace file.\
   Its name is the name of the project.
4. The key of a workspace is the canonical path of its workspace file, or of the folder of its one project, on the computer of the engine.
5. The window shows one workspace at a time: the current workspace.\
   The Explorer, the Search view, New terminal, and Open in external terminal use the projects of the current workspace.
6. Open project, Open folder, and Open workspace make the workspace that they open the current workspace, in place of the last one.\
   Add project to workspace adds a project to the current workspace, and Remove from workspace takes one away; each one writes the workspace file.\
   Before the first added project of a workspace of one project, the app asks where to save the new workspace file.\
   In a window on a remote engine, Open folder shows the [folder picker](workbench.md#open-folder) of that engine, and Open workspace is unavailable because a workspace file belongs to the computer of the app ([Workspaces view](workbench.md#workspaces-view), rule 10).
7. At start, the current workspace is the workspace of the folder of the command line, or else the last current workspace of the engine.\
   The folders of the command line open on the local engine, also when the first window was last on a remote engine.\
   With no folders, the first window opens on the engine that a window moved to last, or on the local engine when remote connections are off or that engine is gone.\
   A saved engine that does not answer, or whose credential the app cannot read, stays the engine of the window, which shows the error.\
   The [base connection](engine.md#desktop-base-engine) starts independently.\
   The folder of the command line MUST open with no other answer of the engine before it, so a failure of `workspace.recent` never drops it, and a failure of its open shows with the folder.\
   A failure of the reopen of the last workspace shows in the status bar with **Retry**, and the window shows Welcome.\
   The Welcome tab shows the [recent workspaces](workbench.md#workspaces-view) of the desktop and the projects of the active root.
8. `workspace.open` takes the path of a workspace file or of a folder, and answers the key, the name, the projects as absolute paths, the settings, and the state of the workspace.\
   `workspace.write` writes the projects and the settings to a workspace file, and `workspace.recent` lists the recent workspaces of the engine with their keys and their names.\
   An open that the user asks for sends `approve`, which shares the workspace with the other devices; the restore of the last workspace does not.\
   A remote client opens and writes only the workspaces that it can name, and opens only the projects in its reach ([Shared workspaces](peers.md#shared-workspaces)).\
   With `pickedFolderVersion`, `workspace.open` opens the folder that the user picked in the folder picker of a remote window as a workspace of one project, with no watch and never a workspace file; with `approve`, a device with the terminal permission shares it ([Shared workspaces](peers.md#shared-workspaces), rule 2).
9. When a project of a workspace is gone, the workspace opens with its other projects, and the app shows the error for that project.\
   For a remote client too, a gone project in its reach stays in the list, with the version of the file, so the client can write that list back.\
   Only a project out of the reach leaves the list of a remote client.
10. A recent workspace has `drafts`, the number of the unsaved drafts in its last state that a client on the computer of the engine kept.\
    The client counts them and sends the count with `workspace.saveState`, so that the engine never reads the state; the app core counts them with the same rule as the question before the removal of an engine ([Workspace backups](#workspace-backups)).\
    The engine keeps the count in its list of the recent workspaces, so `workspace.recent` reads no state.\
    A remote client gets no count, because its drafts stay on its own device, and the state of a remote client changes no count.\
    The desktop app counts the drafts of its own backups of a remote workspace ([Workspace backups](#workspace-backups)), once for each backup while the app runs, and again at each save.\
    A state of an older client has no count, and the count stays as it was.
11. `workspace.forget` takes a workspace out of the recent workspaces and keeps its state, so that its tabs and its drafts come back when it opens again.\
    It refuses (`failedPrecondition`) while a terminal of the workspace runs, on this engine or on an earlier engine of the same computer, while the count of its last state is more than zero, and while a workbench shows it, so that nothing of it becomes hard to reach.\
    The engine process checks the terminals of the earlier engines and the workbenches ([Engine versions](engine.md#engine-versions)), and the engine checks its own terminals and the count.\
    A remote client forgets only a workspace in its list, and needs `files.write` ([Remote engine](peers.md#remote-engine), rule 5).\
    A forgotten workspace is no longer shared ([Shared workspaces](peers.md#shared-workspaces)).\
    The desktop app refuses to forget a remote workspace while its own backup of it has a draft, before it sends the request.

### Workspace file changes

1. Each window SHOULD subscribe after it opens a workspace file and after it reconnects.\
   A protocol 12 engine that supports this feature includes `version` in the result of `workspace.open`.\
   The value is the SHA-256 hash of the file bytes, or null for a folder or a list filtered by remote access.\
   If the field is absent, the app MUST keep the previous open and save behavior and tell the user to reopen the file to see changes.
2. `workspace.open` with `watch: true` replaces the file watch of this connection before it reads the definition.\
   For a remote client, the engine first checks the whole path, also after its symbolic links, and starts no watch for a path that it refuses.\
   A folder stops the previous watch.\
   This read MUST NOT restore tabs or change recent workspaces.\
   The engine watches the parent folder for edits, removal and replacement.\
   It sends one `workspace.changed` event until the next read, only to a subscribed client.\
   The app reads again on this event.\
   A window starts the watch once for the workspace that it shows, not again at each new `version`.\
   After a write of the window to its workspace, it reads again, so that a read on its way with the earlier version does not replace the new one.\
   If the read fails, the app MUST show the error and keep the last valid list and settings until the file is valid again.
3. Each window MUST apply the new projects and settings without changing its layout, drafts or terminal sessions.\
   If another client or an external editor removes a project, the app MUST identify the removed project and keep open files and terminals available.
4. A client sends the last `version` as `expectedVersion` on `workspace.write`, or an empty string to create a file.\
   For a client that omits this field, the engine uses the version of the same file last opened or saved on that connection.\
   Under the write lock, the engine checks the version before it replaces the file.\
   A stale version MUST give `conflict`.\
   The app retries independent additions, removals and settings changes on the latest definition.\
   A [move of a project](workbench.md#worktree-visibility-and-order) can retry if only settings changed.\
   If the project list changed, the app MUST leave the current order in place, read it again and tell the user to check it.\
   If two users change the same setting to different values, the app shows both choices and lets the user retry or dismiss the change.
5. A remote watch requires `files.read` and a save requires `files.write`.\
   The engine MUST check the reach of the client on each read and write ([Shared workspaces](peers.md#shared-workspaces)).\
   A remote client MUST NOT replace a workspace file with a filtered project list.

### Tabs

1. Welcome, Settings and Pager belong to the window and stay open when the workspace changes.\
   The workspace state MUST NOT restore these tabs or a Pager selection after a restart.
2. Each other tab belongs to the workspace that is current when the tab opens: a file tab with the text, the diff, the Markdown preview, or the media viewer, an [untitled tab](workbench.md#untitled-files), a terminal tab, and a browser tab.\
   Only the tabs of the current workspace show.\
   A tab of a [file outside the worktrees](files.md#files-outside-the-worktrees) closes with its workspace, and the state of the workspace does not keep it.
3. The local engine keeps the state of each local workspace: its tabs, their groups, their order, the active tab, the [preview tab](workbench.md#tabs) of each group, and the pin of each tab.\
   It writes each state to `.vvorkflow/state/` in the projects root, in a file whose name is the SHA-256 of the key.\
   The state is not in a project, so that a change of the tabs changes no file of a repository.\
   The name `.vvorkflow` starts with `.`, so it is not a project ([Projects root](#projects-root), rule 3).
4. The state saved by `workspace.saveState` has a 16 MiB limit, including the key and JSON overhead.\
   A workspace file still has a 1 MiB limit.\
   The engine reads only a regular workspace file, and its open does not wait for a pipe or a device (`invalidArgument`).
5. When a workspace becomes current, the window restores its groups, tab order, active tabs and split sizes.\
   A file comes back with a pane in each group that had one ([Tabs](workbench.md#tabs), rule 18).\
   It waits for the list of live sessions before it restores terminal tabs.\
   A tab with no live session or a missing file without a draft does not come back.\
   An untitled tab has no file, so it comes back with its draft in each workspace.
6. Closing a file tab or an untitled tab with edits MUST ask whether to save, discard or cancel.\
   Switching workspaces and closing the window MUST keep the edits in a [workspace backup](#workspace-backups).\
   No backup keeps the edits of a file outside the worktrees, so a switch and a close MUST ask about them first.

### Workspace backups

A remote workbench keeps its own backup in the app configuration folder under `peer-workspaces`.\
The file name is the SHA-256 hash of the peer ID, a zero byte and the workspace key.\
Each backup has a journal, as each state of a workspace in the engine has, and the app keeps the last backups in memory in the same way.\
The app MUST NOT give the ID of a remote engine to another engine: a new engine gets a random ID, and an engine of an earlier version keeps its ID, so its backups stay with it.\
On Android, the ID of a PC is the hash of its certificate.\
The client MUST use its own state, including when the host grants read access only.\
A failed read MUST preserve the old backup.\
An explicit file save still needs write permission on the host.

The removal of a remote engine, a paired device or an Android PC also deletes its local backups and its agent commands.\
The desktop app and Android use the same rule.\
If the backups contain one or more unsaved drafts, the question before the removal MUST show their number and tell that the drafts go too.\
Without drafts, the question stays the same.\
The app MUST NOT delete anything before the user confirms.\
**Cancel** keeps the engine and its backups.\
The app deletes the backups first, each one with its journal, and then removes the engine.\
If a backup stays, the engine also stays, and the app MUST show how many backups stay.\
A backup that the app cannot read stays, because the app cannot find its engine.\
The app MUST NOT delete the backups of an engine that an earlier version removed without a question to the user.

The window starts a backup 750 ms after the first change.\
It waits for the last write before switching workspaces, closing the window, changing engines or installing an update.\
If an edit arrives during a write, the next backup starts 750 ms after that write, so the window starts at most one backup in each 750 ms while the user types.\
Before the window leaves, it writes the new state immediately after that write.\
Each write is of the workspace that the window shows when the write starts: after a switch during a write, the window writes the new workspace next, and a close waits for that write too.\
An open IME composition MUST NOT stop a backup: the backup takes the text as the screen shows it, and the change at the end of the composition starts the next backup.\
A save still waits for the end of the composition.\
If the engine refuses a write, the window MUST stay open with the edits and show the error as a [notice](../conventions/design.md#shell) in the status bar, with **Retry** and **Dismiss**.\
An unexpected exit can lose changes since the last successful write.

The engine keeps one JSON file per workspace in `.vvorkflow/state/` under the projects root, and a journal beside it, whose name is the name of the file with `.journal` at the end.\
A save adds only the changes since the last save to the journal, as one record, and syncs the journal to the disk once.\
A save of the same state writes nothing.\
A compaction writes the whole state with a new generation number, and then a new journal with that number.\
A save compacts after 64 records, when the journal gets larger than the state or 1 MiB, or when its record is larger than half of the state.\
A record counts only with its end, and only in the journal with the generation of the file.\
So a stop during a save leaves the state of the last save that returned, and the next save compacts.\
The engine is the only writer of its state folder, and it keeps the states of its last saves in memory, up to 16 MiB, so that a save compares the new state with the last one and reads no file.\
An engine of an earlier version reads only the file, so it reads the state of the last compaction.\
So the engine also compacts each state with records when it stops and when it hands its workspaces over to a newer engine, and before it forgets a state from its memory.\
The app core compacts a local backup when no window shows its workspace any more and when the app quits, and Android compacts its backups when it leaves a PC.\
After a normal exit, a reader that knows only the file reads the last state; after an unexpected exit, it can read the state of the last compaction.\
For a compaction, the engine writes a new file with a new name, syncs it to the disk, and replaces the old file by rename; on Unix it then syncs the folder, so that the new name is on the disk too.\
A folder that refuses that sync, as some file systems do, does not fail the write, because the file is already on the disk under its new name; the engine logs the first such refusal.\
So a file that a stopped engine left never stops a later write.\
The engine writes a workspace file in the same way.\
The file contains plain text, including drafts, and only its owner has access on Unix.\
The remote workspace list omits the workspaces that the client cannot name and the private engine folder.\
The engine also filters the project paths in a remote workspace.\
Older clients that send backups to the engine use separate files keyed by device and workspace.\
The device key is the SHA-256 hash of the device certificate, so a device reads the same backup on each connection.\
Legacy token connections share one remote scope.\
Earlier engines keyed these files by the TLS session, so each connection wrote a new file.\
The engine does not read those files again and does not delete them.\
A remote backup MUST NOT replace the local backup.

A file or diff tab records its selection and scroll position.\
A draft also records the edited text and the version of the original file.\
A group keeps its [untitled tabs](workbench.md#untitled-files) in `untitled`, apart from its other tabs: the place of each one in the group, its name, and its text as a draft of the empty text, whose version is `untitled`.\
An app of an earlier version skips that field, as each field of the state that it does not know: it opens the other tabs with their drafts, and its next backup drops only the untitled tabs.\
The counts of the drafts count an untitled tab with text as each other draft, also in a backup of a remote workspace.\
The app keeps the undo and redo history of a draft when its serialized length is below 262144 UTF-16 code units.\
If the original changes, the editor MUST keep the draft and check its original version on Save.\
If the worktree is unavailable, the app retains the draft until that worktree opens again or the user discards the draft.

When a worktree opens again, the window MUST match each draft by worktree and relative path.\
The window MUST also check for these drafts when it keeps the tabs of the same workspace.\
A file tab, its split panes and its editable diff share one text and one undo history.\
A clean preview MUST NOT replace a draft, even when the preview reads the file first.\
The backup MUST keep the draft while the editor reads the file.

If the text or the original version of two drafts differs, the open edit stays in the editor.\
The window keeps the other draft in `unavailable` with `reviewOnly` set to `true`.\
This draft MUST stay separate when the user saves or closes the file, switches workspaces or restarts the app.\
The same rule applies if the open editor has a pending save, an input method composition or edits to undo or redo.

**Review drafts** shows the file path and text, including an edit that leaves the file empty.\
The user can copy the text or save a separate local file. Neither action removes the draft.\
**Discard draft** needs confirmation and a successful write of the backup without that draft.\
The Explorer keeps the expanded folders.\
Search keeps the query and options and reads new results only from the worktrees in this workspace.\
The expanded folders and the query are a change only when they differ from the kept ones, so a view that shows the state that it restored starts no backup.

Removing a project asks about its edited files and lets the user end its terminals or keep them running.\
End terminals ends each terminal of the project, also after one that fails, and then shows the first error.\
The Welcome tab lists the terminals that the user kept.\
A failed terminal close shows the error and leaves the tab available.

### First visit

The desktop uses [workspace resume](protocol.md#workspace-resume) at startup and when switching workspaces.
[Android](android.md#workspaces-and-files) uses it when the user selects a workspace or project.
A command-line path takes precedence over the most recent workspace.
A normal resume remembers the open once and keeps its version for subsequent writes.
If there is no permitted recent workspace, the client shows Welcome.
The session list includes unowned sessions and sessions of earlier engines.
An engine that owns a session watches its end before it returns the ID.

If a local folder no longer exists, the desktop can resume its backup and terminals without opening the folder.\
The engine MUST check the exact key of a recent folder, the absence of the path, and the draft count or a running session for that key.\
The session list includes the earlier engines. A failed list cannot establish that a terminal runs.\
A workspace file, a folder picker result and a remote request cannot use this exception.\
The reply has no projects and grants no access to the path. It MUST NOT record a successful open.\
The window keeps the usual claim. The checks of `workspace.forget` still apply.\
If a declared backup cannot be read, the app MUST NOT replace it with an empty state.

A client that uses resume MUST start collecting session events before the request.
It MUST verify the active connection and reconcile events before restoring terminals.
The desktop MUST keep the outgoing workspace and its watch until the switch can commit.
It MUST verify the active route and switch and claim the returned key.
An unavailable session list requires another `session.list` after the stream catches up.
A deferred project needs only a separate `folder.open`.
Neither fallback may repeat an approval.
The client starts the normal workspace watch after the switch and reconciles any newer definition without restoring the tabs again.
Save As, project changes and reconnection keep their individual requests.

### Workspace switches

A switch shows another workspace in the window.\
Each way to open a workspace or a folder in a window is a switch: **Switch workspace**, **File > Open Recent**, the Welcome tab, the Workspaces view, **Open folder**, a drop of a folder, the command line and the reopen of the last workspace at start.\
A switch to a workspace or a folder of another engine moves the window to that engine, and it is also a switch.

1. The switcher of the window (`WorkspaceSwitch`) MUST keep one state of the switch that runs: the name of its workspace and the time of its start.\
   The name is the name of the workspace file without the extension, or the name of the folder.\
   A newer request of the window replaces the state, also a request that is not a switch, such as a write of the settings.\
   The state ends when the window shows the workspace, when the switch fails and when another window that owns the workspace gets the focus.
2. While a switch runs, the status bar MUST show "Opening" and the name of the workspace, with an indeterminate progress mark (`SwitchProgress`).\
   It shows only after the switch runs for 300 ms, so that a fast switch shows nothing.\
   A switch that replaces a shown switch shows at once, so that the progress does not blink.\
   The progress shows in the place of the status notice, with no layout shift, and has no entry in the notifications ([Status bar notices](workbench.md#status-bar-notices), rule 4).\
   The mark stays still when the user asks for less motion (WCAG 2.2 SC 2.3.3).
3. While the progress shows, the editor area has `aria-busy`, and the status region of the status bar reads the text once (WCAG 2.2 SC 4.1.3).\
   A failure shows as before: the Explorer shows the path that did not open with the message of the engine.
4. Each switch marks the end of each of its phases for the performance tools of the page (User Timing, `markSwitch`): `start`, `read` (the engine read the workspace), `claim` (the app core gave the workspace to the window), `open` (the engine opened the projects, and the window read the saved tabs and the sessions), `flush` (the last [backup](#workspace-backups) write ended), `show` (the window shows the workspace) and `render` (the first paint after it).\
   A switch clears the marks of the last switch at its start, and a newer request, also one that is not a switch, ends the marks of the older one, so a late paint of a replaced switch marks nothing.\
   An app test writes the time of each phase in the log of each run on Windows and Linux.

### Terminals of a workspace

1. A session belongs to the workspace in which the user starts it, and a session that an agent launches belongs to the workspace of that agent.\
   `session.create` takes the key of the current workspace, and `session.list` answers the key of each session.\
   Both fields have been optional since protocol 5, as rule 6 of [Engine versions](engine.md#engine-versions) allows.
2. One rule gives each session at most one window: a session shows only in the window that owns the workspace of its key.\
   A window owns the workspace that it shows and the workspaces that it continues.\
   On each engine, a workspace has at most one window.\
   When the user opens a workspace that another window owns, that window gets the focus, and the workspace does not open again ([Workspace windows](workbench.md#workspace-windows)).\
   A switch claims its workspace before any other step, together with the workspaces that the window shows.\
   So a window that owns the workspace gets the focus at once, and while the switch runs the window owns both, so that no other window can edit either.\
   Each claim of a window goes in the order of its switches, also when the window opens the workspace that it shows already.\
   The window lets go of a workspace only after it stops showing it: the claim that drops the last workspace comes after the window shows the new one.\
   A switch that a newer one replaced, or that fails, gives the claim back to the workspaces that the window shows, unless a newer switch claimed since.\
   A window shows only what it owns: when the app core refuses the workspace that the window shows, the window shows no workspace, and the owner gets the focus.
3. A workspace continues another workspace when it keeps the terminals of that workspace.\
   When the user adds a project to a workspace of one project and saves a workspace file, the new workspace continues the workspace of the project, and each workspace that the project continued.\
   When a workspace opens, it continues the workspaces of the sessions that its saved tabs name.\
   A window owns a workspace that it continues only when no other window owns it.\
   If another window owns it, the sessions of that workspace show only in that window.
4. When a workspace becomes current, each of its sessions has a tab.\
   The window, not the engine, writes the tab of each session in the state of the workspace, also the tab of a session that an agent launched, which opens behind the active tab ([IDE actions of agents](workbench.md#ide-actions-of-agents)).\
   The close of a terminal tab ends its session, after a question with two choices, End terminal and Cancel; the close of the window and a change of the workspace close no session ([Decisions](../core-values.md#decisions)).\
   A tab and its session are one: when the shell of a session ends, its tab closes with no question, and the session leaves the command palette and the list of terminals of the Welcome tab.\
   The command palette has Show terminal for each session of the current workspace that has no tab.
5. A session with no key has no owner, such as a session of an engine of protocol 4 or of a window with no workspace.\
   It shows in the list of terminals of the Welcome tab.\
   It shows in a window only when the user shows it from that list, or when the saved tabs of the current workspace name it.
6. New terminal starts in a worktree of the project that the user views: the project of the last tab or Explorer row that the user chose, else the first project of the workspace.\
   It waits until the project opens, and it does not start in the projects root while the window shows a workspace.\
   In a window with no workspace, it starts in the projects root.\
   When the workspace of the window changes before the session shows, the window does not start the session, or ends it at once.

Status: done (M9).\
The engine part is in `crates/vvorkflow-engine/src/workspaces.rs`: the requests `workspace.open`, `workspace.write`, `workspace.recent`, `workspace.saveState`, and `workspace.forget`, the state in `.vvorkflow/state/`, and the key of the workspace of each session.\
The checks of `workspace.forget` that need the engine process are in `crates/vvorkflow-server/src/connection/workspace.rs`.\
The counts of the drafts and the check of a remote forget in the desktop app are in `apps/desktop/src-tauri/src/drafts.rs`, and the [Workspaces view](workbench.md#workspaces-view) shows the list.\
The owner of each session is in `apps/desktop/src/pages/workbench/model/terminal-owner.ts` and `apps/desktop/src-tauri/src/workbenches.rs`, and `apps/desktop/e2e/engine-windows.spec.ts` checks these rules with the real workbench in two pages on one fake engine.\
The web UI part is in `apps/desktop/src/pages/workbench/api/engine-workspace.ts` and `apps/desktop/src/pages/workbench/model/workspace-tabs.ts`: the dialog of Add project to workspace is a dialog of the computer of the app, so it picks the paths of a remote engine only when the two computers have the same paths.\
The `app` and `app-windows` jobs of CI check in the real app on Linux and Windows that a file tab and a terminal tab of a workspace come back when the app starts again, with the screen of the session.
