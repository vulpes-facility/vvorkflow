# Engine connections

[Architecture](../architecture.md) / [Roadmap](../roadmap.md)

## Remote access

A headless engine on a remote machine is the same process, `vvorkflow-server`, with remote access on.\
The [owner](../core-values.md#decisions) controls network access.\
The owner can select [direct access](#direct-remote-access-m31) with a device certificate.\
For an existing token connection, the owner provides secure forwarding between the computers, for example through SSH.\
The app does not start or manage a tunnel.

```text
app core ──WSS with mutual TLS──► engine on a selected network interface
app core ──WebSocket──► 127.0.0.1:7878 ══secure forwarding══► 127.0.0.1:7878 of the remote machine ──► engine
```

### Remote engine

1. Remote access is off by default.\
   The loopback listener is on when the environment variable `VVORKFLOW_REMOTE_PORT` has a port from 1024 to 65535.\
   The engine then listens on `127.0.0.1` at that port, in addition to its local endpoint.\
   The direct listener has a separate setting.
2. The loopback listener needs the token in the environment variable `VVORKFLOW_TOKEN`: 32 to 256 characters, each a letter, a digit, `-`, or `_`.\
   For example, `openssl rand -base64 32 | tr '+/' '-_' | tr -d '='` makes one.\
   When the port is not correct, or when the token is missing or not correct, the engine writes the message to stderr and stops with exit code 1.\
   Without the port, the engine does not read the token, and it never writes the token to its log.
3. An app client on the loopback listener sends the token in the WebSocket handshake, in the header `Authorization: Bearer <token>`.\
   The engine compares it in constant time.\
   When the header is missing or the token is different, the engine refuses the handshake with the HTTP status 401.\
   No app request, including `hello` or `shutdown`, can run before the check.\
   The separate [Pager path](mail.md#pager-between-engines) uses mutual authentication and accepts no app requests.
4. A remote client has the limits of a local client ([Engine process](engine.md#engine-process), rule 7), and the pools of the clients and of the mail connections are for all listeners.
5. A remote client can open and reach only the projects root and the projects of the [shared workspaces](#shared-workspaces), also after a symbolic link (`permissionDenied`).\
   For a path out of that reach, also through a symbolic link, the answer is the same whether or not the path exists.\
   The engine tells that a path is missing only when the part of it that exists leads, after its links, into the reach; a link that leads nowhere gets the answer of a path out of the reach, so no answer tells whether the target of a link exists.\
   A local client can open each folder of its computer, as in VS Code.\
   `folder.browse` reads the folders of one folder for the folder picker of a window on another computer, and never its files.\
   For a device with no terminal permission, it reads only in the reach of this rule.\
   A device with the terminal permission, or a client with the token of the loopback listener, can already run each command on the engine computer, so it reads each folder of a volume of that computer, except the private folder of the projects root.\
   The same device, with the read permission, can also open one file outside the shared projects, from a link that the user clicks in a terminal ([Files outside the worktrees](files.md#files-outside-the-worktrees)), because a command in that terminal can read the same file.\
   It only reads the file, and gets no reach to the folder of the file.\
   For `entry.locate` too, the private folder, a `.git` name, a share, a place that is not on a volume of the engine computer, and an entry that is not a regular file give the answer of a path that does not exist, for each device.\
   A device with the terminal permission alone gets no file, and a device with the read permission alone keeps the reach of the shared projects, with the same answer for a file that is not there and a file out of its reach.\
   So the app and `vvorkflow-server pair` MUST tell, where the owner grants the terminal permission, that such a device can read and change files outside the shared projects.\
   The engine process gives that grant to the engine through a port (`vvorkflow_engine::Grant`), and a request with no grant has the reach of a device with no terminal.\
   A browse needs the read permission, and answers the real path of the folder, the folder above it when the device reaches that folder too, its folders by name up to the [limit](limits.md#memory-limits), whether the folder can open as a workspace, why not, and whether that open shares it.\
   A link counts only when it leads to a folder in the reach, on a volume of the engine computer, so an answer never names a link that leads out.\
   A device with no terminal can open only a folder that it can open today, and its open never shares; a workspace that the owner hid does not open from the picker, for each device.
6. With remote access on, the engine does not stop when no client is connected, because no app can start an engine on another machine: only `shutdown` stops it.

### Transfer connections

The app core records the current connection of the remote window before it opens a transfer dialog or accepts a drop.\
The selection MUST stay on that connection while the user chooses and while the job waits.\
Only the first job of that window opens a transfer connection.\
For that job it opens a second connection to the same listener with the same loopback token or the same device identity and pinned peer certificate.\
It uses one of the normal client places.\
The engine checks the grant and the reach of the worktree on each request.\
A list, a read or a request to stop a read needs `files.read`.\
Creation of a folder and each upload request, including commit and abort, need `files.write`.\
The engine checks the current sharing policy again before publication.

The transfer MUST stop when either connection ends, including when the owner removes a grant or disables remote access.\
A new connection of the window MUST NOT resume a queued or active job.\
The app core closes the second connection as soon as the job ends, also on cancellation.\
This releases the engine's open folder handles without waiting for the idle timeout.\
The transfer has no terminal sessions, events for the web UI or new listening port.

### Shared workspaces

The owner decides which workspaces the other devices see, and which projects outside the projects root they reach.

1. A remote client can name a workspace in `workspace.open`, `workspace.write`, `workspace.saveState`, `workspace.forget` and `ide.watch` only when the workspace is visible: the owner did not hide it, and its key is in the projects root or the owner shared it.\
   `workspace.recent` lists only the visible workspaces.\
   A workspace that the client cannot name, a path out of the reach, a folder that is not open out of the reach and a path that does not exist give one answer (`permissionDenied`).\
   The engine decides that answer from the text of the path before it looks up an entry or a link.\
   A hidden key matches in any letter case.
   On Windows, a drive or a share with a [plain form](../conventions/engineering.md#normalize-paths-at-each-boundary) matches with or without the verbatim prefix.
   For example, `\\?\UNC\server\share\secret` and `\\server\share\secret` hide the same workspace.\
   The engine looks up a path only when its text is in the projects root, out of its private folder, or in a shared project, or when it is the key of a shared workspace.
   The check of a folder uses only the part of the path up to that folder.
   Thus a name after the folder that needs the verbatim form cannot change the check.\
   The same holds for the file of a `workspace.write` and for each project that a workspace file lists: a project whose text is out of the reach is left out of the remote list with no lookup, also when a link would lead into the reach, and the list then has no version.\
   `notFound` comes only for a path in the reach.\
   A `workspace.open` with `pickedFolderVersion` is the open of the folder picker (rule 2): it names only a folder that the browse of the device can open ([Remote engine](#remote-engine), rule 5), with the same checks of the text first, and refuses a watch (`invalidArgument`).
2. The owner shares a workspace on the computer of the engine.\
   For each open that the user asks for, the desktop app sends `approve` with `workspace.open`, and the engine then keeps an approval of the workspace with the projects outside the projects root that it shows then.\
   The read of the workspace, its approval and its place in the recent workspaces happen under one hold of the lock of the changes, and the approval takes the identity of the file that this read read: a file that changes during the open gives `conflict`.\
   The restore of the last workspace at the start of the app sends no `approve`, so recency alone never shares a workspace.\
   The engine ignores `approve` from a remote client, except in the open of the folder picker of a remote window.\
   A device with the terminal permission, or a client with the token, can already run each command on the engine computer, so its `workspace.open` with `approve` and `pickedFolderVersion` shares the folder as an open of the owner does.\
   `pickedFolderVersion` MUST be the identity that `folder.browse` read of that folder: another folder at the same path gives `conflict`, and the user reads the folder again.\
   It proves no permission: the open opens only a folder, never a workspace file, and under one hold of the lock of the changes the engine checks the admission, the hidden workspaces, the private folder, the path, and the volume and the identity on one handle of the folder again.\
   Just before the approval and the recent workspace land, under the same hold, the path MUST still lead to that handle (`conflict`), and then the engine checks the grant of the device once, with no work on the file system after it.\
   The approval takes the identity of that handle for the folder and for its one project.\
   Any other open with `pickedFolderVersion`, also after the device lost the terminal permission, has the reach of rule 1 and shares nothing.\
   Each paired device with the read permission, also a phone, then reaches the folder and its files, so the picker shows the path and a warning before **OK**; sharing a drive or a home folder shares much more than one project.\
   A later loss of the terminal permission does not undo the approval; a hide, a forget, an eviction and a change of the folder do (rules 4 and 7).\
   The owner can also share a recent workspace without an open, with **Share** in Settings or in the Workspaces view (rule 13): the engine reads it and approves it in the same way, and it stays where it is in the recent workspaces.
3. A workspace in the projects root is visible with no approval, but its projects outside the projects root are in the reach only with an approval, as for a workspace outside the root.
4. The engine keeps the approvals in `.vvorkflow/state/shared.json` of the projects root.\
   For each one, it keeps the identity of the file or folder of the workspace, and each of its projects outside the projects root with the identity of its folder.\
   The identity of a folder is its volume and its file index, and the identity of a file also has its size and the time of its last change.\
   So a workspace file that another program changes or replaces is no longer shared, and a project folder that another folder replaces at the same path leaves the reach while the workspace stays shared, until the owner opens the workspace again.
5. The reach of a remote client is the projects root, except its private folder `.vvorkflow`, and the approved projects of the visible workspaces.\
   Hiding hides the workspace, not the files: a folder of the projects root stays in the reach when the owner hides its workspace.\
   A workspace file outside the reach is usable only through the requests of rule 1, and its watch reports only that file, never its folder.\
   A shared folder that holds the projects root keeps the private folder of the root out of each request, also through a link, and refuses a copy, a move or a delete of a folder that holds it.\
   Two requests have a larger reach for a device with the terminal permission, because it can already run each command as the user: the folder picker, and a file that the user opens from a link of a terminal ([Remote engine](#remote-engine), rule 5).\
   No other request does.
6. A remote `workspace.write` can list only projects in the reach, and it never adds an approved project: the engine keeps only the approved projects that the file still lists.\
   Under the lock of the changes, just before the write lands, the engine reads the hidden list, the approvals and the recent workspaces again, and refuses the write when the workspace is no longer visible.\
   A write of a client on the computer of the engine approves what the owner wrote.\
   A new workspace file of a remote client goes only in the projects root.
7. A workspace stops being shared when the owner forgets it, when it leaves the recent workspaces, when its file or folder changes as rule 4 says, or when the owner hides it.\
   A forget and an eviction remove the approval first, and then the recent workspace, under one hold of the lock of the changes.\
   The policy shares only a workspace that is in both files, and the engine removes each approval of a workspace that is not recent when it makes the policy, also at its start.\
   A file of the state that cannot be read shares nothing outside the projects root, and the next change of the approvals starts from an empty list.
8. The engine process gives the engine the list of the hidden workspaces: `.vvorkflow/state/hidden-workspaces.json` in the projects root, one list of workspace keys for the engines of this root, beside its approvals and its recent workspaces.\
   The marker `.vvorkflow/access-initialized` of the same root tells that a list was made, and both stay out of each remote request with the private folder.\
   With no list and no marker, the engine writes an empty list and then the marker.\
   With the marker, a list that is missing or that cannot be read hides each workspace, also each one in the projects root, until the owner resets the list in Settings after a question.\
   With a valid list and no marker, the engine writes the marker again; a list that cannot be read never makes the marker.\
   Each read and each change of the list holds the lock of the file `.vvorkflow/state/hidden-workspaces.lock` for the whole read, change and write, also the first one that writes the list and the marker, so two engines or two stores of one root never lose a change of the other.\
   A store that cannot take the lock in 2 seconds fails, and so hides each workspace.\
   A reset replaces only a list that cannot be read: a list that reads again under the lock keeps its hidden workspaces, also when the owner confirmed the reset before.\
   The requests and the policy compare a key with the list in one way, so a hidden key in another letter case also takes the projects of its workspace out of the reach.
9. The engine keeps one immutable policy with its generation, and replaces it under the lock of the changes.\
   A policy that reaches less than the one before it is a contraction, and has the next generation.\
   After a contraction, the engine process ends each remote connection, as the removal of a grant does.
10. The engine process admits each remote connection once, under the generation of the policy then, after it subscribes to the contractions.\
    Each request of the connection runs under that admission, also on the threads that a search, a watch and a forget use.\
    A remote write fails at its commit under the lock of the changes when a contraction came after its admission (`permissionDenied`), so such a write lands before the contraction, and then its connection ends, or it never lands.\
    Each remote change, also `project.create`, checks the admission under the lock before it changes anything, because a check after it cannot undo it.\
    A remote request that a contraction came during gives `permissionDenied` in place of its answer, a remote watch that a contraction came during does not stay, and the connection delivers no answer, page or event after a contraction.\
    A watch that a worker registers after the end of its connection never comes.
11. A check that finds a shared entry that changed makes the policy again at once, on another thread.\
    An engine that takes over from an earlier engine on the same computer makes its policy again after the claim, because the earlier engine served until then.
12. The engine refuses each shared project and workspace file that is not on a volume of its computer, each entry that a remote request opens in a root, and the folder of each entry that a remote request makes, moves or reads, and a probe that fails is a refusal.\
    For a remote request, it also checks each folder that `folder.open` opens before git reads it, each folder that `folder.browse` reads, each workspace file and folder that `workspace.open` reads, also a picked folder before its approval, and the folder of a workspace file before `workspace.write` makes anything in it.\
    It checks the folder of a new entry again under the lock of the changes, because a folder can change in between.\
    So a mount in a root that leads to another volume is refused at each child that a remote request opens.\
    On Windows, the path MUST have a drive letter, and its volume, also a volume in a folder, MUST be a removable, fixed, CD-ROM or RAM drive (`GetVolumePathNameW` and `GetDriveTypeW`); an open entry is checked by the final path of its handle (`GetFinalPathNameByHandleW`).\
    So a share (`\\server\share`), a mapped network drive, a device (`\\.\`) and a volume with no letter are refused.\
    On macOS and Linux, the engine checks the path with `statfs` and each open entry through its descriptor with `fstatfs`.\
    On macOS, the volume MUST have `MNT_LOCAL`.\
    On Linux, the file system of an open entry MUST NOT be NFS, CIFS, SMB, SMB2, 9p (also the host drives of WSL), Ceph or AFS.\
    Known limit: on Linux, FUSE cannot tell a network file system such as sshfs or rclone from a local one, so the engine allows FUSE.\
    The engine does not check the volume of the projects root, which the owner chose.
13. The owner changes the list of the hidden workspaces and shares a workspace, except with the folder picker of rule 2, only on the computer of the engine, with the actions `readSharing`, `hideWorkspace`, `showWorkspace`, `shareWorkspace` and `resetHidden` of the local access endpoint `/access/v1`, which no remote client reaches.\
    Only the primary engine, which holds the listeners of the other devices, makes a change, between its handovers: the manager of the access settings runs it, so a handover comes before it or after it, and the next owner reads the list again after its claim and before it serves (rule 11).\
    A secondary engine refuses a change, as it refuses a change of the other access settings, and changes nothing.\
    The engine changes the list and makes the policy again under one hold of the lock of the changes, and a show takes out each spelling of the key that hides it.\
    The engine process admits a remote connection and registers it for this wait in one step, and keeps it registered until the writer of the connection stopped and its socket closed.\
    The answer of a change comes only after each registered remote connection that a contraction ends is gone, and it holds the recent workspaces of the engine with what the other devices see of each one: **Shared**, **Hidden** or **Not shared**.\
    A change that is saved but waits too long for a connection fails with that problem, and each window reads the list again.\
    Each engine process watches the list of its root and makes its policy again when the file changes, so an earlier engine that keeps the connections of other devices after a handover ends the ones that a hide on the primary engine takes away, soon after the answer.\
    A workspace in the projects root is **Shared** when it lists no project outside the root or when its approval holds, and a workspace outside the root is **Shared** only when its approval holds.\
    The **Engine** category of Settings shows them in one row, **Shared workspaces**, which the search of Settings finds: the number of the workspaces in each state, such as `2 shared, 1 hidden, 1 not shared`, and the button **Manage…**.\
    The row keeps one height and shows the summary from the base engine until the live read succeeds.\
    With no earlier answer it shows **Reading…** during the first read or **Unavailable** after a failure.\
    A connection failure keeps the last summary.\
    A corrupt list invalidates the stored summary and disables changes until the owner resets the list.\
    **Manage…** opens a modal dialog that reads the list again and shows each workspace with its state and the action that changes it, **Hide**, **Show** or **Share**.\
    An action keeps the focus on its button, and the footer of the dialog tells a failed action and the problems of the list in two lines that scroll, so the rows never move.\
    The status bar tells the problems of this list while the Settings tab is the active one, and a list that cannot be read has the action **Reset list** there.\
    The menu of a row of the local engine in the Workspaces view has the same action ([Workspaces view](workbench.md#workspaces-view), rule 4).

Status: testing.\
The engine tests in `crates/vvorkflow-engine/tests/sharing.rs` cover the rules above with real folders, also a write, a read and a handover that a contraction comes during, past their admission.\
The engine tests in `crates/vvorkflow-engine/tests/browse.rs` cover the browse and the open of the folder picker for each grant, also a folder that changed, a watch, a workspace file, the private folder, a hidden workspace and a grant that changed.\
The unit tests in `crates/vvorkflow-engine/src/sharing.rs` cover the commit after a contraction, a watch that a contraction comes during, the spellings of a hidden key and the volume checks on Windows, macOS and Linux, and the unit test in `crates/vvorkflow-server/src/connection.rs` covers a watch that a worker registers while its connection ends.\
The unit tests in `crates/vvorkflow-server/src/hidden.rs` cover the rules of the list and its marker, the lock with eight stores of one root, a late reset, two roots and the watch of an engine; the unit test in `crates/vvorkflow-server/src/sharing.rs` covers the wait for the connections that a change ends, the one in `crates/vvorkflow-server/src/direct/access/primary.rs` covers the refusal of a secondary engine, the one in `crates/vvorkflow-server/src/connection.rs` covers the stop of the writer before the end of its connection, and `crates/vvorkflow-server/tests/server.rs` covers a hide and a show on the local access endpoint with a remote client.\
The screen tests in `apps/desktop/e2e/engines.spec.ts` and `apps/desktop/e2e/workbench.spec.ts` cover the row and the dialog of Settings and the menu of the Workspaces view, and the unit tests in `apps/desktop/tests/sharing.test.ts` cover the numbers of the row.\
The [workspace commands](../guides/linux-engine.md#manage-workspace-visibility) run against a disposable engine in `crates/vvorkflow-server/tests/admin.rs`.

### Permissions for workspace resume

A device MUST have Read files for `workspace.resume`.
The engine uses the same recent list, picker identity, workspace approval, sharing and volume checks as the individual requests.
It filters the workspace before it assigns project slots.
A project outside the device's reach has no slot, path or error in the reply.
Each checkout MUST pass the same reach checks as for `folder.open`.
The engine MUST use the selected checkout's name if the main checkout is outside the reach.

Only the terminal permission allows the session section on a paired device.
A read-only device receives `permissionDenied` in that section and can still open a permitted workspace.
The engine MUST check the grant and the admission again before delivery.
It MUST omit saved tab and draft data on a remote route.
The desktop owns those backups by peer and canonical workspace key.

### Local administration

The [server CLI](../guides/linux-engine.md#connect-another-device) and the desktop app use the same local access client.\
Only the primary of the selected profile can change the listener, pair devices or change permissions.\
The CLI checks the endpoint lock, primary status, profile header and `hello` release, protocol and projects root.\
It then requests the managed state from `/access/v1`.\
The profile key uses the canonical projects root, the path of `listener.json` beside the desktop settings and the build type, as in [Engine versions](engine.md#engine-versions).\
The first explicit bind can initialize the trust file. Restoring a listener MUST NOT replace saved grants.

The [desktop display requests](protocol.md#desktop-display-values) are available only on `/workbench/v1` through the local endpoint of the same OS user.\
The engine MUST check the origin of the connection before it reads or changes the store.\
It MUST refuse a TCP client with a token and a paired device with any grant, including administration.\
The local path `/` for earlier engines also has no access.

Both pairing commands require terminal input and a terminal for the code.\
A permission list does not confirm the code.\
Rejection, end of input, interruption or timeout cancels the review.\
This check helps prevent accidental approval. A process of the same OS user can already use the local access endpoint.\
The `workspaces` commands use the sharing actions on the same local endpoint.
A reset requires confirmation in a terminal within 90 seconds or an explicit `--yes`.
After a prompt, the client checks the owner again.
If a handover interrupts a change, the client looks up the current owner for the error and MUST NOT repeat the change automatically.\
The agent command `vv` MUST refuse `device`, `devices`, `remote`, `workspaces`, `pair`, `update`, `service` and `--service`.
Installing the [standalone engine](../conventions/release.md#linux-engine-packages) does not open a listener or change device grants.\
The [Linux user service](engine.md#linux-user-service) shares the desktop listener settings and keeps both `trusted.json` and `routes.json` on removal.

A [service update](engine.md#linux-engine-updates) checks the saved listener on the new primary before it disables automatic startup of the earlier unit.
The update preserves the device identity, permissions and routes.

### Connection manager

1. The **Engine** category of Settings lists the local engine and each remote engine that the user added with a name, an address, and a device certificate or token.
2. A direct address starts with `wss://` and contains a host and a port.\
   The host is a DNS name, such as `wss://build-box:7879`, an IPv4 address, such as `wss://100.64.0.2:7879`, or an IPv6 address in brackets, such as `wss://[fd7a:115c:a1e0::1]:7879`.\
   A short name, a Tailscale MagicDNS name, a full domain name, and a dynamic DNS name are all DNS names: the resolver of the operating system finds them, with its search domains and its hosts file.\
   A name MUST NOT end with a label that is a number, such as `10.1`, because some resolvers read it as an IPv4 address.\
   The app and the engine keep a name in lowercase and find its addresses again at each connection, so a new IP of the other computer does not need a new pairing.\
   The client tries each address of the answer, IPv6 and IPv4 in turn, and starts the next address 250 ms after the previous start, or 10 ms after it when an attempt failed, while the earlier attempts continue ([RFC 8305](https://www.rfc-editor.org/rfc/rfc8305.html)).\
   The client MUST NOT connect to an unspecified or multicast address or to port zero, in an answer, as a literal or in a saved route.\
   An IPv6 link-local address keeps its scope, such as `[fe80::1%7]:7879`.\
   The pinned device certificate identifies the other engine, not its address.\
   A token connection uses a port on the loopback interface of the app computer: `127.0.0.1`, `[::1]`, or `localhost`, with the port.\
   The app MUST check each saved address before it reads the token.\
   The client MUST reject a non-loopback address before it opens a plain WebSocket.
3. The app core keeps each token in the credential store of the system: the Keychain on macOS, the Credential Manager on Windows, and the Secret Service on Linux.\
   The web UI sends a token once, when the user adds the engine, and never gets it back.\
   On macOS, startup and mail synchronization MUST read saved credentials without a Keychain dialog.\
   The app core reuses validated credentials in memory until it exits, the user removes the connection or the user turns off remote connections.\
   The credential store can be slow or wait for the user.\
   So the app core MUST NOT hold the list of engines or the credentials in memory while it reads, writes or deletes a credential, and the list of the manager MUST NOT be read on the UI thread.\
   A read of a credential that can show a dialog of the store MUST NOT hold the lock of the engine changes, so that no other change waits behind the dialog ([Engineering](../conventions/engineering.md#keep-blocking-work-off-the-main-thread)).\
   At start, the app core reads the credential of the first window on a thread of its own and opens that window after the read, so the thread that starts the app and runs its windows never waits for the store.\
   If a read fails, Settings shows **Retry access** for that connection.\
   A retry for an engine that this window does not use MUST keep the window on its engine.\
   A retry for the engine of this window writes its backup, reads the credential, and connects the window to that engine again, which loads it again.\
   A window that has no connection to its engine MUST keep **Retry access** until it connects, also when the connection fails after the read or another window reads the credential.
4. The workbench shows one engine at a time, and the manager has no action that moves a window to another engine.\
   A window moves to another engine only when it opens a workspace or a folder of that engine ([Workspaces view](workbench.md#workspaces-view), rules 3 and 10), and the first window of a later start opens on that engine ([Workspace](workspaces.md#workspace), rule 7).\
   The engine in use shows **In use**.\
   **Remove** of an engine and **Forget** of a device refuse while a window uses that engine, and tell the user to close those windows or open a workspace on another engine in them first.\
   A removed or forgotten engine is no longer the engine of the first window of a later start, and neither is a remote engine when the user turns off remote connections.\
   Pairing a device MUST keep the current workbench active.
5. The app does not start, stop, or replace a remote engine.\
   When the protocol version of a remote engine differs, the app shows the error, and the user updates the engine on that machine.
6. The manager reads the local engine version and outgoing mail connections from the private local access endpoint when it opens or the user requests a refresh.\
   The snapshot contains no credentials.\
   During a read, the manager can show the last version of each engine and the [local access summary](protocol.md#desktop-display-values).\
   The summary MUST NOT enable changes to local access.\
   An earlier reachability check cannot confirm a Pager connection.\
   A link is connected after authentication and the first roster exchange, even if the remote roster is empty.\
   Older engines can omit the snapshot.\
   The manager MUST distinguish missing status from a disconnected link.
7. For the current remote connection, compare the stable `engineVersion` from the current authenticated greeting with the release of the app.\
   If the engine is older, **Server update available** takes the place of the engine icon and opens the [Linux update commands](../guides/linux-engine.md#update-the-service) over the list.\
   The header of the section of that engine in the [Workspaces view](workbench.md#workspaces-view) (rule 12) has the same button.\
   Each command has its own copy button.\
   The app MUST NOT use a display label for the comparison, query a release feed for this notice or run a command on the server.\
   A local engine, a missing or invalid version and a connection that is recovering have no notice.\
   Read the greeting again after recovery.

Status: done (M6): the remote engine in `crates/vvorkflow-server/src/remote.rs`, the remote client in `crates/vvorkflow-server/src/client.rs`, the engines and their tokens in `apps/desktop/src-tauri/src/engines.rs`, and the connection manager in `apps/desktop/src/pages/workbench/ui/engines/`.\
CI checks the credential store of macOS, Windows, and Linux with gnome-keyring (`apps/desktop/src-tauri/src/engines.rs`), and a remote engine through a real SSH tunnel to the `sshd` of a Linux runner (`crates/vvorkflow-server/tests/ssh_tunnel.rs`).\
The `app` and `app-windows` jobs of CI check the connection manager in the real app on Linux and Windows: they add a remote engine with its token, open a folder of its projects root from the Workspaces view, which moves the window, and after a new start open its file and a terminal in the same window.

### Direct remote access (M31)

The owner SHOULD use a private WireGuard network such as Tailscale.\
A LAN behind a router is also an option.\
The owner controls routing, inbound firewall rules, NAT and IPv6 access.\
vvorkflow MUST NOT open router ports, change firewall rules or require a specific network provider.

1. Remote access MUST stay off by default.\
   The owner MUST explicitly select a listen address and port for direct connections.\
   The engine MUST NOT switch to a wildcard address if the selected interface disappears.
2. The app and the mail client MUST support direct WebSocket connections with mutual TLS.\
   The owner verifies the device identity once before granting access.\
   A changed address MUST NOT change the trusted identity.\
   A changed or revoked key MUST stop access until the owner approves a new key.\
   Store private keys in the OS credential store or a protected key file on a headless host.
3. The engine MUST enforce device permissions on each request.\
   Separate mail, file reads, file writes, terminal control and administration.\
   The `mail` permission alone MUST NOT allow file access, shell input or engine shutdown.\
   Terminal access can run commands with the OS user's permissions, and so read and change files outside the shared projects.\
   Revocation MUST close active connections and reject new ones.
4. Keep existing loopback connections during migration.\
   A direct connection MUST NOT fall back to a plain WebSocket or send an old bearer token to a new address.\
   Reconnect to the same engine without starting a replacement terminal or agent run.
5. Test the workbench and mail on macOS and Windows with no SSH service.\
   Cover unknown and revoked devices, a changed certificate, denied actions, network loss, terminal reattachment and mail retries.\
   Keep the existing SSH test as a compatibility check for external forwarding.

#### Desktop access and pairing

The desktop starts with **Remote connections** off.\
This switch controls incoming and outgoing workbench connections, pairing and mail together.\
The first use requires a specific local IP address and port.\
A listener address is always an IP address of this computer, never a name.\
The app keeps the preferred address when the switch is off.\
The engine reads an existing listener address as an enabled preference.\
Only the local native client uses the private `/access/v1` endpoint to configure its engine.\
The engine MUST bind the selected address before saving it in `listener.json` beside the app settings.\
If it cannot restore that address, local work MUST remain available.\
While the engine changes the direct listener, also while it waits for an earlier release, the local and loopback listeners MUST take new connections.\
The switch shows the saved choice, and the connection address shows only an active listener.\
If the address is busy or unavailable, the engine MUST keep the choice and retry with a delay of 1 to 15 seconds.\
It reads the preference again before each attempt.\
The owner can turn off the switch during the wait or select a different address.\
[Engine versions](engine.md#engine-versions) gives the rules for a port handover during an update.\
An explicit headless listener remains under the control of its operator.\
Turning off remote connections disconnects the peers, cancels pairing and restores the idle policy.\
An open remote workbench keeps its edits and pauses its transport.\
When connections resume, the workbench MUST restore file watches and terminal attachments without replaying writes.\
It MUST NOT end terminal sessions.

The owner opens a two-minute window for one incoming [pairing request](../guides/remote-engines.md#pair-two-computers).\
A pairing socket has a separate prefix and MUST NOT carry workbench or mail requests.\
Both devices exchange public certificates and prove possession with mutual TLS 1.3.\
The temporary pins only apply to this socket.\
A separate [TLS exporter](https://www.rfc-editor.org/rfc/rfc8446.html#section-7.5) binds the comparison to this connection.\
The initiator commits to a random nonce before the receiver supplies its nonce.\
Each side calculates the same eight digits locally.\
Both owners MUST compare and confirm the digits within 90 seconds.\
Each computer MUST select its own grants with no initial selection.\
The `VVP2` handshake sends the listening port over TLS.\
The receiving engine uses the source IP it observed on the connection for the return route.\
The initiator keeps the address that its owner entered, also a name, as its route to the receiver.\
The initiator connects from the IP of its listener, so it tries only the addresses of the same IP version.\
A device MUST NOT take a return route from an address that the other device sends.\
The owner can change the saved route of a paired device on this computer with **Change address** in Settings > Engine, to a host name or to another IP.\
A name MUST resolve when the owner saves it.\
`trusted.json` keeps an IP for each route, and `routes.json` beside it keeps the name, because an engine of an earlier version still reads `trusted.json` for its sessions and refuses unknown fields ([Engine versions](engine.md#engine-versions)).\
Each name in `routes.json` is bound to the device and to its exact IP in `trusted.json`, and it counts only while both match, so a failed or partial write never gives an old IP a new name.\
A save that keeps `trusted.json` as it is replaces `routes.json` in one atomic write, or in none when the names do not change.\
Any other save makes `trusted.json` its last write that can fail it.\
Before it, one write of `routes.json` puts each name of the new entries in force and keeps the names of the old entries.\
The save leaves this write out only when the names in force and the whole file are already these names, so a name that a stopped save or a failed cleanup left never meets the new trust file.\
After it, one more write drops the names that no entry uses any longer.\
That write cannot fail the save, because a name that no entry uses counts for nothing.\
So a save that fails leaves the old grants, and a save that succeeds has the new grants with their names.\
A `routes.json` that cannot be read is an error, never an empty list.\
Two paired devices MUST NOT have the same IP or the same route, also when a name resolves again to another IP.\
Each connection checks the pinned certificate, whatever the route.\
Both peers MUST confirm the code before either can save a new grant and return route.\
A failed exchange MUST roll back the new pairing on the side that detected the failure.\
A grant stays unconfirmed until the other engine confirms that it saved its own grant.\
The device and the pairing identify an unconfirmed grant: an edit of its permissions does not confirm it, and the end of an earlier exchange does not change a new pairing of the same device.\
An unconfirmed grant MUST NOT survive a [handover](engine.md#engine-versions): the previous owner removes it before it releases the lock, so the new owner never loads it.\
After a handover, the pairing has expired on that side, and the earlier engine MUST NOT write `trusted.json` for it.\
A computer can keep its route with no local grants.\
Forgetting the peer removes its local route and grants.\
An older grant without a return address continues to work in its original direction.\
Update both engines before a new two-way pairing.\
An [Android client](android.md#connection) has no listener or return route.\
The PC grants read access and can allow file changes or terminal access.

#### Pairing permissions

The desktop and the local CLI use the same [presets](../../crates/vvorkflow-protocol/pairing-presets.json).\
**Full** selects `mail`, `files.read`, `files.write`, `terminal` and `admin`.\
**Work** selects all of these except `admin`.\
**Read only** selects `files.read` and `mail`.\
**Pager only** selects `mail`.

For a workspace client, only **Work** and **Read only** are available and both omit `mail`.\
The PC chooses the permissions. The phone only confirms or rejects the code.

A preset MUST replace only the current selection in the form.\
The user can change each checkbox before **Codes match** or **Save permissions**.\
On `pair allow` and `pair connect`, `--grant` MUST replace `--preset` in either order, even for `--grant none`.\
The CLI MUST show the selected permissions before it asks the user to confirm the code.\
Without either option, it asks for a list after confirmation.\
The pairing exchange MUST use the final permission list and keep the same code check and client restrictions.

#### How the engine checks permissions

The [setup guide](../guides/remote-engines.md#connect-with-device-certificates) shows how to exchange public certificates.\
For manual setup, `VVORKFLOW_DIRECT_ADDR` selects the listener.\
The app stores the expected engine certificate in the OS credential store.\
The local app and daemon share a device identity per OS account.\
Windows stores it in Credential Manager.\
macOS and Linux use a private device file in a user-only folder.

During TLS 1.3 setup, each side MUST validate the certificate chain and match the exact peer certificate before it sends WebSocket messages.\
The address selects the route.\
The certificate identifies the device.\
The listener loads the device grants from `trusted.json` and watches its folder for replacements.\
Each handshake reads the grants in memory, so the engine reads and writes `trusted.json`, with its fsync, outside the lock of the grants.\
A lock of the file covers each read or write of the file and the change of the grants in memory that follows it.\
The grants in memory then change in the order of the file, so a read of an earlier version of the file never restores a revoked grant.\
This lock also keeps Windows from refusing to replace a file that another handle reads.\
Each active connection has a reference to its grant.\
Removing a grant or changing its permissions closes the affected connections.\
An invalid trust file disables incoming direct access and paired mail routes.\
The connection manager then lists the saved engines without the paired devices, and each window shows the error of the read as a notice in the status bar ([Status bar notices](workbench.md#status-bar-notices)).

The authenticated device is the principal for direct requests.\
The engine checks the WebSocket path first.\
The peer mail path requires `mail`.\
A device with only that permission cannot open the workbench.\
The agent CLI uses a separate local endpoint and session credentials.\
The engine MUST NOT accept CLI requests over a direct WebSocket.

For workbench requests, [the permission map](../../crates/vvorkflow-server/src/direct/permissions.rs) matches every Rust `Request` variant before dispatch.\
The JSON file lists grants, with no expressions or shell command rules.\
A new request variant MUST specify its required permission.\
For example, `file.write` requires `files.write`, `session.write` and `agent.usage` require `terminal`, and `mail.read`, `mail.history`, `mail.clear` and `shutdown` require `admin`.\
`session.stageImage` and `session.finishImage` each require both `terminal` and `files.write`.\
`agent.launchPolicy`, `agent.setLaunchPolicy`, `agent.setCommands` and `agent.catalog` require `admin`, because they control what agents may launch.\
`ide.watch` requires `files.read`, and names the workspace; the connection gets `session.created` only when it has `terminal` too.\
`workspace.forget` requires `files.write`, as `workspace.saveState` does.\
The permissions do not imply one another.\
The OS checks file access by a shell under the engine user's account.\
A terminal can use all privileges of that account, including local services.\
The user handles elevation in the terminal.

Status: testing.\
The direct client tests cover authentication, permissions, revocation and reattachment to the original terminal.\
The mail tests use two real shells and retry a delivery over a new connection.\
The macOS and Windows CI jobs run both tests without an SSH server.\
A live check between a Mac and a Windows PC remains open.
