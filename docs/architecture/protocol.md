# Transport and protocol

[Architecture](../architecture.md) / [Roadmap](../roadmap.md)

## Transports

| Transport    | Between                                                                                                                                   | Status        |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| Tauri IPC    | The web UI and the app core.                                                                                                              | Done          |
| Local socket | The app core and the engine on the same computer: a Unix socket, or a named pipe on Windows ([Engine process](engine.md#engine-process)). | Done (M3)     |
| TCP          | The app core and a remote engine through a local port. The owner supplies secure forwarding.                                              | Done (M6)     |
| WSS          | The app core or a peer engine and a remote engine over a network the owner controls. Both devices authenticate with TLS.                  | Testing (M31) |

Each connection of the app core carries WebSocket frames, on the local socket or over TCP.\
A text frame holds one JSON message of the protocol.\
A binary frame holds terminal output ([Attach, output, and input](terminals.md#attach-output-and-input)).

## Protocol

Each message is a JSON object.\
The receiver checks each message against the schema, at run time.

```text
→ {"id": 7, "method": "session.attach", "params": {"session": "5f0c2a9e41b7d386", "scrollback": 5000}}
← {"id": 7, "result": {"id": "5f0c2a9e41b7d386", "title": "zsh", "folder": "/code/app", "columns": 120, "rows": 30}}
← {"id": 8, "error": {"code": "permissionDenied", "message": "…"}}
← (binary frame: the screen of the session, then its output)
← {"event": "session.ended", "params": {"session": "5f0c2a9e41b7d386", "exitCode": 0, "signal": null}}
```

1. A request has an `id`, a `method`, and `params`.\
   Its response has the same `id`, and a `result` or an `error`.
2. An event has no `id`.\
   The engine sends the events of a subject only to the clients that watch it.\
   For example, only the attached clients of a session get its output.
3. The first request of a connection is `hello`, with the protocol version of the client.\
   When the engine uses another version, it answers with the error `failedPrecondition`, and closes the connection.\
   The message of the error names both versions and the older side, such as `The protocols differ: client 17, engine 18. Update the client.`\
   An engine before protocol 21 ends the message with `Update the older one.`\
   The client of the engine keeps both versions of the refusal and names the side to update, such as `The protocols differ: client 21, engine 20. Update the engine on that computer.` or `… Update this app.`\
   This refusal MUST stay `failedPrecondition` with a message that starts with `The protocols differ: client`, because a client of each version reads it.\
   A request before `hello` gets `failedPrecondition`, and the connection stays open.\
   The engine accepts `hello` again on the same connection.\
   For a direct peer, the reply includes the permissions that this engine grants to this connection.\
   Local connections and earlier engines omit `permissions`.\
   The client can use the list for its controls.
   The engine MUST check each request, including after a change to the grant.
4. The protocol version changes at each change that an older client or an older engine cannot read.\
   A new method is such a change, because an older engine does not know it.\
   The version changes at most once between two releases: the later changes of the same release keep the new version, because no released client or engine has it.\
   An `invalidArgument` for a method that the engine does not know is an error (rule 6), not a way to find out what an engine can do, and the permissions of `hello` tell only the grants of a device.\
   The session requests keep the required fields from protocol 4, so that an app can use the sessions of an engine of an earlier version ([Engine versions](engine.md#engine-versions)).\
   For example, an earlier engine ignores the optional `pixels` field of [`session.resize`](terminals.md#attach-output-and-input).
5. `shutdown` stops the engine process: the engine stops to listen, answers `{}`, closes the connection, and stops.\
   It is valid before `hello`.\
   Its params are `{}` or `{"force": true}` ([Engine stop with sessions](terminals.md#engine-stop-with-sessions)), and this shape never changes from M4, so that each app can stop an engine of another version.
6. A message that is not a request with an `id` closes the connection.\
   A request with an `id` and a method or params that the engine does not know gets `invalidArgument`.\
   From protocol 21, the error `unavailable` tells that the client cannot reach the engine, for example when the network is down or no engine listens, and that the same request can succeed later.\
   The error `connectionRefused` tells that the client could not open the connection because one side refuses it, for example an engine of another protocol (rule 3), a refused token or certificate, or an engine that does not start, and that the same request fails again until one side changes.\
   Only the client of the engine gives these two errors, in the app core or in a primary engine for an earlier engine.\
   An engine passes them on only to a client after `hello`, which has the protocol of the engine, so an earlier peer never gets them.\
   Each answer of an engine on an open connection, also a refusal, has another code.
7. Over Tauri IPC, the web UI sends only `method` and `params`, and the app core adds the `id`.
8. A client keeps at most 16 requests open on a connection: sent, and not answered yet.\
   The requests of a terminal session that keep their order (rule 10), `session.attach`, `session.detach`, `session.hide`, `session.write`, `session.clear` and `session.resize`, have 16 places of their own, apart from the other requests, so that a key never waits in the app core behind a slow request, such as a save or a search.\
   The engine closes the connection of a client that sends more.
9. An event is a text frame with an `event` and `params`.\
   The engine can send it at any time after `hello`, between the answers.\
   The engine answers a WebSocket ping with a pong.\
   The app core sends a ping after 20 seconds with no byte in either direction, and ends the connection when no byte moves in 20 seconds more ([Limits](limits.md#memory-limits)).\
   A byte that the app core reads counts, and a byte that the connection takes after it made the app core wait, because then the engine took the bytes before it.\
   So a large message that moves over a slow link keeps the connection, and a ping to an engine that is gone does not.\
   A network that drops with no reset gives no error for minutes, or never on an idle connection, so this ends such a connection too, with `connection.closed` (rule 13).\
   The time counts only while the app core reads the connection, not while it waits for the web UI (rule 12).
10. The engine does the requests of a terminal session that must keep their order when it reads them ([Attach, output, and input](terminals.md#attach-output-and-input)).\
    Each other request runs on a worker, and its answer can come in any order.
11. Over Tauri IPC, the web UI gives the app core one channel.\
    On it, the app core sends each event as JSON and each binary frame as bytes, in the order of the connection.\
    It sends them in batches: one channel message holds the events and the frames that are ready, each after its length as 4 bytes in big-endian order, and the web UI splits it in order.\
    The echo and the IME latency come first, so a batch goes at once when the web UI acknowledged every byte of the earlier batches (rule 12).\
    At most one batch goes in each frame while the web UI is busy: while it did not acknowledge them, the next batch waits until 16 ms after the last one ([Limits](limits.md#memory-limits)).\
    A batch holds at most 1 MiB, or one larger frame.
12. The web UI writes the frames to its terminal in their order, one after the end of the other, and tells the app core the bytes that the terminal took.\
    When a terminal closes, the web UI MUST tell at once the bytes of each frame that the terminal did not take yet, so that a closed terminal never stops the channel.\
    It tells the bytes of an event when it has noted what the event asks for, before the requests that follow from it.\
    The app core counts the bytes of the frames and the events that the web UI did not take yet, also those that are on their way to it.\
    When the count is 1 MiB or more, it stops to read the connection, so that the limits of the engine apply, and no queue of the app grows without a limit.\
    One frame can take the count above 1 MiB, and a frame has at most 32 MiB and 21 bytes, so the count stays below 33 MiB and 21 bytes.
13. When the connection of the app core to the engine ends, each open request fails, and the app core sends the event `connection.closed` on the channel:\
    after the last frame of that connection, and before the first frame of the next connection.\
    The attachments and the watches of that connection are gone: the web UI attaches and watches again (rule 14), and the next request opens a new connection.\
    An attach is safe to repeat, so an event that the web UI reads late only brings the screen again.\
    The app core never sends a request again by itself.\
    The engine never sends this event.\
    When the connection of the primary engine to an earlier engine ends, the connection of the app core stays, and the primary does not send `connection.closed` ([Engine versions](engine.md#engine-versions)).\
    It sends `session.detached` (protocol 21) with the sessions of that earlier engine, after the last frame of that connection.\
    The web UI pauses the input of those sessions that the engine did not confirm, and attaches again each of them that a terminal shows, as after `connection.closed`, and restores nothing else.
14. After `connection.closed`, the web UI restores its parts in one place (`apps/desktop/src/shared/api/recovery.ts`).\
    At once, each part forgets what the connection held, and sends no request.\
    Then the web UI sends a probe: on the desktop it lists the sessions, so that the list shows the sessions of the engine again, and on Android it sends `hello`.\
    The first probe goes at once.\
    After a probe that does not reach the engine, the next one waits, first 0.5 seconds, and then twice the last wait, up to 10 seconds ([Limits](limits.md#memory-limits)).\
    A probe reaches the engine when the engine answers it, also with a refusal of the probe, such as for a peer with no permission for it; the app core gives `unavailable` when it cannot reach the engine (rule 6).\
    A probe whose connection is refused (`connectionRefused`, rule 6), such as by an engine of another protocol (rule 3) or by a remote engine that refuses the token, ends the probes, because each next probe gets the same answer until one side changes.\
    A refusal of the probe by an engine that serves the connection, also `failedPrecondition`, is its answer.\
    Then no part asks again, and the web UI shows the refusal with **Retry**, which probes again: the desktop window as a notice of the status bar, so the layout does not move, and the Android app over the page and on the screen of the PCs ([Android](android.md#terminals-and-recovery)).\
    When a probe reaches the engine, each part asks again for what the connection held: the web UI restores its active worktree watches ([Changes](files.md#changes)), attaches each terminal that shows, and reads the mail and the workspace again.\
    A new `connection.closed` starts again from the first probe.\
    So no part sends its requests while the network is down, and each part comes back without an action of the user.

### IDE actions of agents

Protocol 15 adds the requests and the events that let agents use a few IDE actions through `vv ide`, and let the owner control them.\
A client MUST greet an engine of protocol 15 with protocol 15 (rule 3): a client of protocol 4 to 14 cannot use it directly.\
A primary engine of protocol 15 still sends the session requests of its workbench to an earlier engine of protocol 4 to 14 on the same computer ([Engine versions](engine.md#engine-versions)).\
Each new field is optional, so the primary reads the sessions of an earlier engine, which have no `launched`.

1. `agent.launchPolicy` answers the launch policy of the engine ([Limits](limits.md#agent-launches)), and `agent.setLaunchPolicy` replaces it and answers the policy that the engine keeps, with its `problems`.\
   A policy that fails a check keeps the policy before, and each problem names its `profile`, if any, its `field` (`maxConcurrent`, `models`, `defaultModel`, `efforts` or `defaultEffort`) and a `message` for the owner.\
   The checks are the limits of the policy, and, for an approved agent profile of a policy that is on, a model or an effort that the arguments of the owner set too ([IDE actions of agents](workbench.md#ide-actions-of-agents), rule 6).\
   A failed write of the file is an error, not a problem.
2. `agent.catalog` answers the models and the efforts of each agent program: the last good read, and the error of the last read, if it failed.\
   With `{"refresh": true}`, the engine reads the programs again before it answers.\
   From protocol 21, `agent.setCommands` replaces the program and the arguments of each agent program that the engine runs for a launch and for the catalog (`AgentCommands`), and answers `done` ([IDE actions of agents](workbench.md#ide-actions-of-agents), rule 6).\
   An agent program with no command is the program that the engine finds, with no arguments.
3. A read of the policy or of the catalog arms one `agent.launchPolicyChanged` or `agent.catalogChanged` event for that connection, as `mail.read` arms `mail.changed`.\
   The engine sends the event once after the next change, with no data, and sends no other one until the client reads again.
4. `ide.watch` is a lasting subscription: it sends the IDE events of one workspace to the connection until it ends.\
   A later `ide.watch` on the same connection replaces the scope, and one without `workspace`, or with `null`, ends the watch, so that `vv ide open` no longer reaches that connection.\
   The window then shows no workspace, so the engine also ends the watch of the workspace file that `workspace.open` started on that connection.\
   `ide.open` asks the workbench to open a file or a diff of an open worktree of the workspace, at a line, in a background tab, and names the program of the agent that asks in `agent`.\
   `session.created` gives each new terminal session of the workspace, with `launched` when an agent launched it; only a connection that also runs terminals gets it ([Engine connections](peers.md#how-the-engine-checks-permissions)).\
   These events carry data, so the engine sends each one, not one notice for many.\
   A connection that falls 256 events behind misses the oldest ones.
5. `SessionInfo.launched` names the launch of a session: its ID, the session, the mail ID and the program of the agent that launched it, the profile, the model and the effort, the depth, and the time.\
   Its optional `promptBytes` gives the size of the first prompt in UTF-8 bytes.\
   The local IDE launch request MUST include `prompt` for an agent and MUST omit it for a shell.\
   The `launch` field of the record in the caller's ledger keeps the first prompt in `MailLaunch.prompt`.\
   A shell launch and records from earlier engines have no prompt fields.\
   A session and the list of terminals MUST NOT include the prompt text.\
   The title of a launched session is its profile until its program sets one.\
   `MailRun.launchedBy` and `MailRun.terminal` are only in `mail.read` of the owner, never in the runs of a peer, and the mail history has a `launch` record for each launch.

### Workspace resume

Protocol 21 adds `workspace.resume` for a [first visit](workspaces.md#first-visit).
The request MUST include one `target`.

- `{"kind":"last"}` takes the first entry of the permitted `workspace.recent` list.
  The request grants no approval.
- `{"kind":"path","path":"/code/app"}` takes the same optional `approve` and `pickedFolderVersion` as `workspace.open`.
  The request cannot replace the workspace watch.

The engine discovers worktrees as it does for [an open project](workspaces.md#projects-root).
Only a project that the workspace returned can supply a path to `folder.open`.

The result has `opened` and `sessions`.
With no permitted recent entry, `opened` is null.
Otherwise it contains the `workspace` and `projects`.
Failure to open the workspace fails the request, except for the [local recovery of a missing folder](workspaces.md#first-visit).\
That reply uses the existing workspace key and state with no workspace file, no projects and no project entries.
The workspace keeps the version and the order of projects from the open.
The entries of `projects.entries` have that order.
Each entry has a repository in `value`, an engine `error`, or `deferred: true` if the read did not finish in time.
The sessions section has the full ordered list in `value` or an engine `error`.
A timeout or an incomplete list gives `unavailable`.
The client MUST treat only a successful list as authoritative.

If the full reply exceeds the message limit, the engine MUST replace `projects` with `{"deferred":true}` first.
If the reply still cannot fit, it MUST replace a successful session list with a `tooLarge` error.
If the mandatory reply cannot fit, the request fails with `tooLarge`.
See [Workspace resume limits](limits.md#workspace-resume-limits).

### Workspace list

Protocol 16 adds the count of the unsaved drafts of a recent workspace and `workspace.forget`, for the quick switch of the workspaces ([Workspaces](workspaces.md#workspace), rules 10 and 11).\
A client MUST greet an engine of protocol 16 with protocol 16 (rule 3): a client of protocol 4 to 15 cannot use it directly.\
The primary engine does not send `workspace.forget` to an earlier engine, because an earlier engine takes only the session requests ([Engine versions](engine.md#engine-versions)).\
Each new field is optional, so an older recent list, which has no count, still reads.

### Editor settings

Protocol 17 adds optional `editorWordWrap`, `editorTabSize` and `editorWhitespace` to the settings of a workspace.
A missing setting inherits the app value.
A client MUST greet an engine of protocol 17 with protocol 17.

### Clear terminal and search replacements

Protocol 18 has two changes, and a client MUST greet an engine of protocol 18 with protocol 18:

1. [`session.clear`](terminals.md#clear-terminal) takes a session id and answers with an empty object.
2. `search.replace` takes an optional `index`, which replaces only one match of the file, and answers a `SearchResult` with the matches of the written file, in the place of a `FileVersion` ([Search](tools.md#search), rules 6 and 7).\
   The primary engine does not send `search.replace` to an earlier engine, because an earlier engine takes only the session requests ([Engine versions](engine.md#engine-versions)).

### Paths of links

Protocol 19 adds `entry.locate`, which finds where the path of a link is, also a path in the home folder of the engine computer, among the worktrees that the client knows ([Paths of links](files.md#paths-of-links)).\
Since protocol 22, one request has a list of paths and what they are relative to: a terminal, with the folders where a path can start, or a Markdown document.\
`entry.resolveLoose`, of the same protocol, gives a client on the computer of the engine the path of the loose file of a token of `entry.locate`, for an open in another app ([External apps and file managers](files.md#external-apps-and-file-managers)).\
`file.readCopyRange`, of the same protocol, reads a part of a file for a copy on the computer of the client ([Copies of remote files](files.md#copies-of-remote-files)).\
Its `source` is an entry of an open worktree (`kind: "entry"`), in the reach of the client as for `file.readRange`, or the loose file of a token (`kind: "loose"`), only on the connection that got the token.\
It takes the read permission, and each part runs under the admission of the connection while the connection is open; a loose file MUST still have the revision of its token.\
The answer gives the bytes, the size and the revision, as `file.readRange` does, with the name of the file, its execute bit of Unix (`executable`, which a system with no such bit, as Windows, leaves out), and the `generation` of the connection, never a path.\
The generation is an opaque text that stays the same for the whole connection; a change of what the engine shares ends the connection, so a copy of another generation can come from a policy that no longer holds.\
A client MUST greet an engine of protocol 19 with protocol 19.\
The primary engine does not send `entry.locate` to an earlier engine, because an earlier engine takes only the session requests ([Engine versions](engine.md#engine-versions)).

### Files outside the worktrees

Protocol 20 adds `entry.openLoose`, `entry.closeLoose`, `file.readLoose` and `file.writeLoose`, with which a tab of the local app opens, reads, writes and closes the loose file of a token of `entry.locate` ([Files outside the worktrees](files.md#files-outside-the-worktrees)).\
It also adds `file.createLoose`, which makes a new file outside the worktrees for the save of an [untitled tab](workbench.md#untitled-files), and answers the token that its tab keeps.\
The engine answers them only on the connection that got the token.\
Since protocol 22, a client on another computer can use `entry.openLoose`, `file.readLoose` and `entry.closeLoose`, and `entry.openLoose` answers the real path of the file, which the tab shows.\
`file.writeLoose` and `file.createLoose` stay only for a client on the computer of the engine.\
`file.readCopyRange` of the loose file of an opened token reads the file as it is now, for the media viewer of the tab.\
A client MUST greet an engine of protocol 20 with protocol 20.\
The primary engine does not send these methods to an earlier engine, because an earlier engine takes only the session requests ([Engine versions](engine.md#engine-versions)).

### Folder picker

Protocol 21 adds `folder.browse`, which reads the folders of one folder of the engine computer for the folder picker of a window on another computer ([Engine connections](peers.md#remote-engine), rule 5).\
A request without `path` reads the projects root; `child` is one name of a folder, which the engine joins to `path`, so a client never splits or joins a path of the engine computer.\
A `child` with a separator, `.` or `..`, and on Windows a drive, a `:`, a name that ends with a dot or a space, or the name of a device, gives `invalidArgument` before any lookup.\
The answer gives the canonical workspace `key`, the real `path` of the folder, the folder above it, its folders with the path of each one and whether it is a link, `truncated`, `canOpen`, `sharesOnOpen`, `folderVersion` and `reason`.\
The client MUST use the `key` unchanged to find the window that owns the workspace and to open the folder.\
Each path is in the form for a person: on Windows the plain form, without `\\?\`, when it names the same entry, as the user reads it and types it again.\
`folderVersion` is the identity of the folder that gave the folders of the answer, read from the same handle; an answer with `canOpen` always has it, so that a later open from the picker opens that folder and no other one at the same path; it grants nothing.\
`workspace.open` takes the optional `pickedFolderVersion` of the same protocol: the `folderVersion` of the folder that the user picked, which opens that folder with no watch, and which, with `approve`, shares it for a device with the terminal permission ([Shared workspaces](peers.md#shared-workspaces), rule 2).\
The phone sends no `folder.browse` and no `pickedFolderVersion` ([Android](android.md#workspaces-and-files)).\
A client MUST greet an engine of protocol 21 with protocol 21.\
The primary engine does not send `folder.browse` to an earlier engine, because an earlier engine takes only the session requests ([Engine versions](engine.md#engine-versions)).

### Terminal image upload

Protocol 23 adds two requests on the connection that shows the terminal.\
The desktop and the remote engine MUST both use protocol 23.\
An Android client also needs the same protocol to connect.\
The Android app does not send these requests.\
A direct connection needs both `terminal` and `files.write` for each request.

1. `session.stageImage` takes a `session`, the `total` size in bytes, a byte `offset` and Base64 `data`.\
   The first offset is zero.\
   Each answer gives the opaque `upload`, the number of bytes `received` so far and the `platform` of the engine.\
   Use that upload and that byte count as the offset for the next part.\
   The app core can send fewer bytes than the web UI offers.\
   Only a complete, checked PNG gets a `path` in the answer.\
   This request puts no bytes in the input of the program.
2. `session.finishImage` takes the same `session` and `upload` once.\
   Without `text`, discard the file.\
   With `text`, require a complete file and 1 to 32,768 bytes of UTF-8 without control characters.\
   The desktop sends the path in the form for the receiving program.\
   The engine puts that text between the bracketed paste markers as one input, with no Enter.
3. Both operations use the worker for transfers on this connection.\
   The app core waits for the answer to each image request, including a discard, before sending the next image request on the same connection.\
   A key in another terminal does not wait for that answer.\
   The engine checks that the session is live and visible to the same attachment and that bracketed paste stayed on.\
   The check and the insertion of input MUST exclude a change of attachment or mode.\
   A new connection cannot use the upload.\
   [Pasted images](limits.md#pasted-images) gives the time, byte and file limits.

### Explorer transfers

Protocol 22 adds the transfer requests.\
The client and engine MUST use the same protocol, version 22 or later.\
The client MUST NOT fall back to `directory.list` or `file.readCopyRange` on protocol 21.\
Those requests can follow links and omit protected entries.\
Rule 3 tells the user which side to update.

1. `transfer.list` takes an open `worktree` and a relative `path` with `/` between names.\
   With `children` false, it inspects one entry.\
   With `children` true, it reads one page of a folder, or of the worktree when `path` is empty.\
   Each item gives one name and the kind `file` with its size, `folder`, or `skipped` with its reason.\
   The next request for that folder MUST use the returned `cursor` once.\
   A null cursor ends the list.
2. `transfer.read` starts at offset `"0"` with no revision.\
   It gives `data` in Base64, the full `size`, and an opaque `revision`.\
   The client MUST give that revision, the same path and the exact next offset until the count of bytes equals the size.\
   Each size and offset of a file that can exceed 16 KiB is an unsigned 64-bit integer in decimal text.\
   The length of a part is a number from 1 to 1,048,576.
3. `transfer.readSmall` takes an ordered list of paths and their listed sizes in bytes.\
   Each result in `reads` gives the data of one file or the reason that it failed.\
   The engine MUST fail a file whose size changed.
4. `transfer.abortRead` releases a cursor or an unfinished read by its token and worktree.\
   A new list or read replaces the old one of its kind.\
   A token from another connection, a changed folder, an expired read or an unexpected offset cannot continue a transfer.
5. `transfer.mkdir` creates one folder at a new relative path in the given worktree.\
   A folder that exists already is a conflict.
6. `transfer.begin` takes the worktree, the relative path, the full size in decimal text and the Unix execute bits.\
   Before it accepts data, the receiver checks write access to the open parent and tests a rename without replacement on the volume.\
   A later change can still prevent the final rename.\
   It gives an opaque `upload` ID for the [incomplete file](files.md#transfer-destinations).\
   The optional `part` field gives the actual file name for a report if the connection ends.\
   The name gives no access to the file.\
   Each later request MUST give the same worktree and ID on the same connection.
7. `transfer.write` takes the exact next offset in decimal text and `data` in Base64.\
   The first offset is `"0"`.\
   The decoded part MUST have 1 to 1,048,576 bytes and MUST fit in the declared size.\
   A failed write ends the upload.\
   An empty file needs no write.
8. `transfer.commit` checks the byte count, closes the file to more writes and publishes it without replacement.\
   Only a name conflict keeps the completed file for another commit.\
   In that case `name` can give one new name in the original folder.\
   A new conflict does not extend the [decision time](limits.md#transfer-limits).
9. `transfer.abort` tries to remove the incomplete file and reports a failure with its name.\
   It is safe to repeat.
10. `transfer.putSmall` takes an ordered list of paths, Base64 data and execute bits.\
    The desktop first checks the destination of a batch with a zero-length `transfer.begin` and `transfer.abort`.\
    This check also works with only a write grant.\
    Each result in `writes` is `stored` or `failed` with an engine error.\
    The client counts all completed files in the answer before it asks about a name or sends the next group.\
    Each file uses its own `.part` name.\
    A failed batch item has no upload ID for another commit.\
    The client keeps the bytes of the batch for a new name until it resolves the conflicts.

See [Transfer sources](files.md#transfer-sources), [Transfer connections](peers.md#transfer-connections) and [Transfer limits](limits.md#transfer-limits).

In a desktop workbench, `start_transfer` accepts a remote selection or destination and the type of system dialog.\
For a drop, the native event `explorer-transfer-drop` gives the page a position and a single-use token instead of a local path.\
The command returns the result of that job.\
The event `explorer-transfer-changed` tells that window to read `transfer_state`.\
The answer describes the first job and the number of jobs that wait behind it.\
`cancel_transfer` takes the job ID.\
`answer_transfer` takes that ID and the current question key.\
The app core MUST reject an old key, a repeated answer and a token from a different window.

### Desktop display values

The base engine is the local engine of the version of the desktop app.\
The active engine of a window supplies the content of its workspace.\
When the window uses a remote engine, the app core keeps the credentials and reads that engine itself.\
Protocol 21 lets the app core keep the last display values in the base engine.

1. After `hello`, only a [local workbench](peers.md#local-administration) of the primary desktop engine can use the three display requests.\
   The generic request command of the WebView MUST refuse each one.\
   The base engine MUST NOT forward a display request to another engine.
2. `display.snapshot` takes `sources`, the keys of the saved engines to include.\
   Without a `view`, it gives the entries of the base engine and those sources, with one version for that read.\
   An optional `view` selects entries before the engine decodes their stored bytes.\
   `version` returns no entries.\
   `window` selects workspace lists and the current engine’s facts, availability and terminal profiles.
   It includes sharing for the Workspaces view and local inventory for the local Agents view when requested.\
   Only a window on the local engine also gets the optional `usage` list, with the last report for each of up to three agents.\
   The engine adds these reports to the answer from memory and MUST NOT accept them in a published inventory.\
   `engines` selects facts, availability and local access for Engine settings.
   `workspaces` selects recent lists and sharing.\
   A read with a view fits in 1 MiB.
   It takes smaller entries first and omits a list as a whole when the list does not fit.\
   A version has the epoch of the engine process and a revision that increases on each accepted change.\
   An entry has the key of its source (`null` for the base), the revision of its last change and one display value.\
   The engine reads only its memory.
3. `display.publish` takes the version `at` the start of the read, the key of the source and one typed value.\
   It replaces only the value of that kind for that source and returns the new version.\
   Workspace rows, engine facts, terminal profiles and reachability have separate entries.\
   Engine facts contain only the protocol number, release version and build label from the greeting.\
   Each profile has only its name and the flag for the default profile.\
   An empty list is an answer. An absent entry has no answer.\
   A connection failure changes only reachability, so the last successful list stays.\
   Only the base engine can supply the access summary, the sharing list and the inventory of local agents and plugins.\
   The access summary has only the flags `enabled`, `managed` and `peers`.\
   The inventory has detected program paths, instruction file labels, plugin versions and registration status.\
   It MUST NOT include registration records, file contents, access grants, error messages or usage reports.\
   The app core MUST keep window claims and counts of its own remote drafts out of these entries.
4. `display.invalidate` takes the current version and a scope.\
   It removes the rows of one workspace from the recent and sharing lists, the local sharing summary, all entries of one engine or all entries of remote engines.\
   The app core MUST invalidate obsolete data on removal, loss of access or replacement of a source.\
   Even when nothing matches, the request returns a new version and prevents an earlier read from restoring a removed value.
5. A publish from another epoch, from a future revision, from before an invalidation or from before a change of the same entry fails with `conflict`.\
   Concurrent reads of different entries can publish from the same version.\
   An invalidation with an old version also fails with `conflict`.\
   The app core MUST check the current source again before it retries.\
   A value above the [limits](limits.md#desktop-display-values) fails with `tooLarge` and leaves the last answer in place.
6. Display values grant no access.\
   Each action MUST check its current target, permissions and ownership again.
7. After `hello`, a local workbench of a desktop profile receives `engine.retired` with empty params once when its engine becomes secondary and the transfer is final.\
   A workbench that connects to a retired engine receives the event after `hello`.\
   The engine MUST NOT send it to a remote connection or while it can still take back the primary role.

The store and its tests are in `crates/vvorkflow-server/src/display.rs`.\
The endpoint tests are in `crates/vvorkflow-server/tests/server.rs` and `crates/vvorkflow-server/tests/managed_access.rs`.

Status: the methods, the version check, `shutdown`, and the envelope with the `id` are done (M3).\
The events and the binary frames of the engine, the channel of the Tauri IPC with its limit of 1 MiB, and the event `connection.closed` of the app core are done (M4).
