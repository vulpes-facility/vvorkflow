# Architecture

This file tells how the parts of vvorkflow do the four things of the [core values](core-values.md).\
Each section gives the status of its parts: done, next, or planned.\
The [roadmap](#roadmap) gives the order.

## Parts

```text
web UI (React) ──Tauri IPC──► app core (Rust) ──local socket──► engine on this computer
                                              └──WebSocket────► engine on a remote machine
                                                 (mutual TLS or owner-managed forwarding)
```

| Part     | What it does                                                                                                                                                                              | Status                                                                                                                                                                                                   |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web UI   | Shows the folders, the files, and the terminals, and sends requests. It does not know if the engine is local or remote.                                                                   | Done for the shell, the Explorer, the projects on the Welcome tab, and the terminal tabs (M4); the file tabs (M5), the connection manager (M6), and the tools (M7) wait for their checks in the real app |
| App core | The Rust part of the Tauri app. It connects to one engine, and sends the requests, the responses, and the events between the web UI and the engine. It keeps the token out of the web UI. | Done for the local engine (M3) and the terminal sessions (M4); the remote engines with their tokens (M6), the browser panel (M7), and the updates (M8)                                                   |
| Engine   | One Rust process. It owns the projects root, the files, git, and the terminal sessions. On the desktop, the app starts it as a daemon. On a remote machine, it runs headless.             | Done as the process `vvorkflow-server` (M3), with the terminal sessions (M4); the files and their watch (M5), WebSocket with the token (M6), and the search (M7) wait for their checks in the real app   |
| Protocol | The Rust types of `crates/vvorkflow-protocol`, their JSON Schema, and the TypeScript client that the schema makes.                                                                        | Done for `hello`, the projects, the folders, git, the terminal sessions, the files and their entries, the watch of the worktrees, and the search                                                         |

Running terminal sessions keep the engine alive after the app closes.

## Transports

| Transport    | Between                                                                                                                          | Status    |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Tauri IPC    | The web UI and the app core.                                                                                                     | Done      |
| Local socket | The app core and the engine on the same computer: a Unix socket, or a named pipe on Windows ([Engine process](#engine-process)). | Done (M3) |
| TCP          | The app core and a remote engine through a local port. The owner supplies secure forwarding.                                     | Done (M6) |
| WSS          | The app core or a peer engine and a remote engine over a network the owner controls. Both devices authenticate with TLS.         | Testing (M31) |

Each connection of the app core carries WebSocket frames, on the local socket or over TCP.\
A text frame holds one JSON message of the protocol.\
A binary frame holds terminal output ([Attach, output, and input](#attach-output-and-input)).

## Protocol

Each message is a JSON object.\
The receiver checks each message against the schema, at run time.

```text
→ {"id": 7, "method": "session.attach", "params": {"session": "5f0c2a9e41b7d386"}}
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
   A request before `hello` gets `failedPrecondition`, and the connection stays open.\
   The engine accepts `hello` again on the same connection.
4. The protocol version changes at each change that an older client or an older engine cannot read.\
   A new method is such a change, because an older engine does not know it.\
   The session requests keep their shape from protocol 4, so that an app can use the sessions of an engine of an earlier version ([Engine versions](#engine-versions)).
5. `shutdown` stops the engine process: the engine stops to listen, answers `{}`, closes the connection, and stops.\
   It is valid before `hello`.\
   Its params are `{}` or `{"force": true}` ([Engine stop with sessions](#engine-stop-with-sessions)), and this shape never changes from M4, so that each app can stop an engine of another version.
6. A message that is not a request with an `id` closes the connection.\
   A request with an `id` and a method or params that the engine does not know gets `invalidArgument`.
7. Over Tauri IPC, the web UI sends only `method` and `params`, and the app core adds the `id`.
8. A client keeps at most 16 requests open on a connection: sent, and not answered yet.\
   The engine closes the connection of a client that sends more.
9. An event is a text frame with an `event` and `params`.\
   The engine can send it at any time after `hello`, between the answers.
10. The engine does the requests of a terminal session that must keep their order when it reads them ([Attach, output, and input](#attach-output-and-input)).\
    Each other request runs on a worker, and its answer can come in any order.
11. Over Tauri IPC, the web UI gives the app core one channel.\
    On it, the app core sends each event as JSON and each binary frame as bytes, in the order of the connection.
12. The web UI writes the frames to its terminal in their order, one after the end of the other, and tells the app core the bytes that the terminal took.\
    It tells the bytes of an event when it has noted what the event asks for, before the requests that follow from it.\
    The app core counts the bytes of the frames and the events that the web UI did not take yet, also those that are on their way to it.\
    When the count is 1 MiB or more, it stops to read the connection, so that the limits of the engine apply, and no queue of the app grows without a limit.\
    One frame can take the count above 1 MiB, and a frame has at most 32 MiB and 21 bytes, so the count stays below 33 MiB and 21 bytes.
13. When the connection of the app core to the engine ends, each open request fails, and the app core sends the event `connection.closed` on the channel:\
    after the last frame of that connection, and before the first frame of the next connection.\
    The attachments of that connection are gone: the web UI attaches again, and the next request opens a new connection.\
    An attach is safe to repeat, so an event that the web UI reads late only brings the screen again.\
    The app core never sends a request again by itself.\
    The engine never sends this event.

Status: the methods, the version check, `shutdown`, and the envelope with the `id` are done (M3).\
The events and the binary frames of the engine, the channel of the Tauri IPC with its limit of 1 MiB, and the event `connection.closed` of the app core are done (M4).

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
   The engine reads `git worktree list --porcelain -z` to find linked checkouts.\
   It MUST check the real path and the repository before it opens a checkout.\
   It MUST open registered checkouts inside the selected checkout, including `.claude/worktrees/<name>`, and in the managed folder.\
   The default managed folder is `.worktrees` in the projects root.\
   The user MAY select another local folder in Settings.\
   The engine lists other paths as pending until the user selects and confirms a path in Explorer.\
   The app keeps this approval for the engine, project and exact checkout path in app settings.\
   Project and workspace settings MUST NOT grant approval.\
   The engine MUST omit paths outside the remote projects root from both lists on a remote connection.\
   A nested checkout has its own Explorer tree, search results and file events.\
   Git stores registration data in `.git/worktrees`. The app MUST NOT open this directory as a checkout.
6. The desktop app can also open other folders on its own computer, as in VS Code.\
   A remote client can open only the projects in the root.

Status: done (M3), with the methods `project.list` and `project.create`.\
The Welcome tab shows the projects, or the message of a root that is not correct.\
Its New project action asks for a name in a dialog, makes the project, and opens it.\
The engine process stops on a root that is not correct, and the app shows its message.

[`conventions/engine.md`](conventions/engine.md) gives the rules that keep each request in these folders.

## Workspaces

```text
open a workspace ──► its projects in the Explorer, its tabs back in the editor area
open another one ──► its tabs take the place of the last tabs; the terminals continue in the engine
```

### Workspace

1. A workspace is a group of projects, as a workspace of VS Code or a solution of Visual Studio ([Decisions](core-values.md#decisions)).\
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
   Before the first added project of a workspace of one project, the app asks where to save the new workspace file.
7. At start, the current workspace is the last current workspace of the engine, or the workspace of the folder of the command line.\
   The Welcome tab lists the recent workspaces of the engine, and the projects of the root.
8. `workspace.open` takes the path of a workspace file or of a folder, and answers the key, the name, the projects as absolute paths, the settings, and the state of the workspace.\
   `workspace.write` writes the projects and the settings to a workspace file, and `workspace.recent` lists the recent workspaces of the engine with their keys and their names.\
   A remote client opens and writes only the workspace files in the projects root, and opens only the projects in it ([Remote engine](#remote-engine), rule 5).
9. When a project of a workspace is gone, the workspace opens with its other projects, and the app shows the error for that project.

### Tabs

1. The Welcome tab and the Settings tab belong to no workspace: they stay when the current workspace changes.
2. Each other tab belongs to the workspace that is current when the tab opens: a file tab with the text, the diff, the Markdown preview, or the media viewer, a terminal tab, and a browser tab.\
   Only the tabs of the current workspace show.
3. The engine keeps the state of each workspace: its tabs, their groups, their order, and the active tab of each group.\
   It writes each state to `.vvorkflow/state/` in the projects root, in a file whose name is the SHA-256 of the key.\
   The state is not in a project, so that a change of the tabs changes no file of a repository.\
   The name `.vvorkflow` starts with `.`, so it is not a project ([Projects root](#projects-root), rule 3).
4. The state saved by `workspace.saveState` has a 16 MiB limit, including the key and JSON overhead.\
   A workspace file still has a 1 MiB limit.
5. When a workspace becomes current, the window restores its groups, tab order, active tabs and split sizes.\
   It waits for the list of live sessions before it restores terminal tabs.\
   A tab with no live session or a missing file without a draft does not come back.
6. Closing a file tab with edits MUST ask whether to save, discard or cancel.\
   Switching workspaces and closing the window MUST keep the edits in a [workspace backup](#workspace-backups).

### Workspace backups

The window starts a backup 750 ms after the first change.\
It waits for the last write before switching workspaces, closing the window, changing engines or installing an update.\
If an edit arrives during a write, the window writes the new state before it leaves.\
If the engine refuses a write, the window MUST stay open with the edits and show the error.\
An unexpected exit can lose changes since the last successful write.

The engine keeps one JSON file per workspace in `.vvorkflow/state/` under the projects root.\
It writes a new file and replaces the old file by rename.\
The file contains plain text, including drafts, and only its owner has access on Unix.\
Two clients that edit the same workspace share the backup and the last write wins.

A file or diff tab records its selection and scroll position.\
A draft also records the edited text and the version of the original file.\
The app keeps the undo and redo history of a draft when its serialized length is below 262144 UTF-16 code units.\
If the original changes, the editor MUST keep the draft and check its original version on Save.\
If the worktree is unavailable, the app retains the draft until that worktree opens again.\
The Explorer keeps the expanded folders.\
Search keeps the query and options and reads new results only from the worktrees in this workspace.

Removing a project asks about its edited files and lets the user end its terminals or keep them running.\
The Welcome tab lists the terminals that the user kept.\
A failed terminal close shows the error and leaves the tab available.

### Terminals of a workspace

1. A session belongs to the workspace in which the user starts it.\
   `session.create` takes the key of the current workspace, and `session.list` answers the key of each session.\
   Both fields have been optional since protocol 5, as rule 6 of [Engine versions](#engine-versions) allows.
2. When a workspace becomes current, each of its sessions has a tab.\
   The close of a terminal tab ends its session, after a question with two choices, End terminal and Cancel; the close of the window and a change of the workspace close no session ([Decisions](core-values.md#decisions)).\
   A tab and its session are one: when the shell of a session ends, its tab closes with no question, and the session leaves the command palette and the list of terminals of the Welcome tab.\
   The command palette has Show terminal for each session of the current workspace that has no tab.\
   When the user adds a project and saves a workspace file, the new workspace also restores the sessions named in its saved tabs.
3. A session with no key, such as a session of an engine of protocol 4, shows in the current workspace when a project of that workspace holds the folder of the session.\
   A session with no key and no such project shows in the list of terminals of the Welcome tab, which shows it in the current workspace.

Status: done (M9).\
The engine part is in `crates/vvorkflow-engine/src/workspaces.rs`: the requests `workspace.open`, `workspace.write`, `workspace.recent`, and `workspace.saveState`, the state in `.vvorkflow/state/`, and the key of the workspace of each session.\
The web UI part is in `apps/desktop/src/pages/workbench/api/engine-workspace.ts` and `apps/desktop/src/pages/workbench/model/workspace-tabs.ts`: the dialogs of Open workspace and Add project to workspace are dialogs of the computer of the app, so they pick the paths of a remote engine only when the two computers have the same paths.\
The `app` and `app-windows` jobs of CI check in the real app on Linux and Windows that a file tab and a terminal tab of a workspace come back when the app starts again, with the screen of the session.

## Engine process

1. The binary `vvorkflow-server` is the engine process.\
   At start it checks the [projects root](#projects-root).\
   When the root is not correct, it writes the message to stderr, and stops with exit code 1.
2. On Linux and macOS, its folder is the first of these where the canonical path of the socket has at most 100 bytes:\
   `$XDG_RUNTIME_DIR/vvorkflow`, `vvorkflow-<uid>` in the temporary folder, and `/tmp/vvorkflow-<uid>`.\
   On Windows, it is `%LOCALAPPDATA%\vvorkflow`.
3. On Linux and macOS, the engine makes the folder with mode 0700.\
   It refuses a folder that is a symbolic link, that another user owns, or that other users can open.\
   It also refuses a folder above it that a user other than this user and root owns, or that other users can write without the sticky bit.\
   Each operation on the endpoint does these checks again on the canonical path, from `/` down, and does not follow a link.\
   A folder that passes cannot change under the next one, because no other user can rename an entry in it.\
   So no other user can replace the folder or lead an operation to another folder.
4. The folder holds the files of each engine, with the version of its `vvorkflow-server` in their names, such as `engine-<version>.lock`, `engine-<version>.log`, and the socket `engine-<version>.sock` ([Engine versions](#engine-versions)), and `engine.turn` of the apps.\
   A client does the same checks of the folder before it connects.\
   Each side refuses the other side when it runs as another user (the peer credentials of the socket).
5. On Windows, the folder is in the profile of the user, which other users cannot open.\
   The engine makes a named pipe with a random name, and writes the name and its process id to `engine-<version>.pipe` in the folder.\
   The pipe lets only its owner and the system open it, and it refuses remote clients.\
   A client reads that file, and refuses a pipe whose server is not that process, or does not run as this user.
6. Only one engine of each version listens on an endpoint.\
   The engine locks `engine-<version>.lock`, then removes a socket that an old engine of its version left, and then listens.
7. The engine serves at most 32 clients, and closes the connection of a client after them at once.\
   A client has 10 seconds for the WebSocket handshake and `hello`.\
   The engine reads a message of at most 1 MiB, and from M5 of at most 32 MiB.\
   It runs each request on a blocking thread, at most 8 requests of all clients at a time, and reads the next message also while a request waits.\
   The requests of a terminal session that keep their order are the exception: the engine does them on the connection, and they never wait.\
   A client that takes no byte for 30 seconds loses its connection; a large frame that moves is not a reason.\
   When a connection ends, its queued requests end too, and a request on a blocking thread keeps its place until it finishes.
8. The engine stops when a client sends `shutdown`, or when no client is connected for a time ([Memory limits](#memory-limits)).
9. The desktop app finds `vvorkflow-server` next to its own executable: the engine of its own version.\
   It connects to the endpoint of that version, and when no engine answers, it starts one, detached, with stderr in `engine-<version>.log`.\
   When the engine stops before it listens, the app shows the last line of that log.\
   When the engine does not listen in 10 seconds, the app stops that process.\
   The app does not stop an engine of another version: it uses the sessions of that engine ([Engine versions](#engine-versions)).\
   Only one app at a time starts an engine: the app locks `engine.turn`, and says `hello` again before it does so.\
   Thus an app does not start a second engine of its version a moment after another app.\
   An engine has 10 seconds to answer `hello`; after them the app shows an error, and the next request tries again.\
   The app keeps one connection while it runs, and sends each request of the web UI on it with a new `id`.\
   It keeps at most 16 requests open; a further request waits.\
   When the engine sends a text that is not an answer and not an event, the app ends the connection, and each open request gets an error.\
   When the engine stops, the next request opens a new connection, and starts an engine when none listens.
10. The engine keeps the same projects root until it stops.\
    To use another root, set `VVORKFLOW_ROOT` and start the app after the engine stops ([Engine stop with sessions](#engine-stop-with-sessions)).

Status: done (M3), and the names with the version (M9).

### Engine versions

```text
app core ──► engine of its own version: projects, files, watches, workspaces, new sessions
        └──► engine of an earlier version: only its sessions, until each one ends
```

1. An update of the app does not end a terminal session ([Decisions](core-values.md#decisions)).\
   The engine of each version has its own endpoint, so the engines of two versions can run at the same time.\
   The engine of the version of the app does each request, except a request for a session of another engine.
2. The version in the names of an engine is the version of its release, which release-please writes to the configuration of Tauri; the build script of `vvorkflow-server` reads it, so the engine and the app core of one release have the same version.\
   The build checks this release against SemVer.\
   `vvorkflow-server --version` prints it and `hello` returns it in the optional `engineVersion` field.\
   The connection manager shows the release of the active engine if available.\
   Protocol compatibility still depends on the separate protocol number.\
   A debug build adds `-d<protocol>` to the endpoint name so that it can coexist with an installed release of the same version.\
   An engine from before this rule uses `engine.lock`, `engine.sock`, and `engine.pipe`, with protocol 4 or earlier, and the app finds it as it finds the engines of the other versions.
3. Each time the web UI lists the sessions, the app core looks for the endpoints of the other versions in the folder of the engine, and connects to each new one that answers.\
   It says `hello` with its own protocol version.\
   When the engine refuses it, the app core says `hello` with each earlier version down to protocol 4, each time on a new connection, and keeps the first connection that the engine takes.\
   An engine that takes none, such as an engine of a later version, stays as it is, with its sessions, and the app core does not ask it again.
4. To an engine of another version, the app core sends only the session requests of rule 6 and `shutdown`.\
   It never starts a session there, and never opens a folder, a file, or a workspace there.
5. When an engine of another version has no session, the app core sends it `shutdown` without `force`, on a connection of its own, before `hello`, and closes its connection to it.\
   The last `session.ended` event triggers the check without a timer or a new request from the web UI.\
   That engine refuses the `shutdown` when it has a session again, for example from an app of its own version.\
   After a refusal the router requests the live sessions once to watch their ends.\
   With protocol 4 or 5, only attached sessions report their end.\
   The app keeps an attached terminal connected after a successful kill until its shell ends.\
   If a detached session ends silently on such an engine, the next session list detects its end.
6. The session requests keep their shape from protocol 4: `session.list`, `session.attach`, `session.detach`, `session.write`, `session.resize`, and `session.kill`, with their params and their results, the binary frames, and the events `session.resized` and `session.ended`.\
   A later protocol MAY add a request or an optional field, and MUST NOT change or remove one, so that an app can use the sessions of an engine of an earlier version.
7. For the web UI, the app core is one engine:
   - `session.list` answers the sessions of all engines: those of the engines of earlier versions first, and then those of its own engine, each in the order of its start.
   - A request that names a session goes to the engine of that session.\
     The app core learns the engine of each session from the answers of `session.list` and `session.create`.
   - `session.create` and each request that names no session go to its own engine.
   - The frames and the events of all its connections go to the one channel of the web UI, each in the order of its connection.\
     The limit of 1 MiB of the channel ([Protocol](#protocol), rule 12) applies to the bytes of all its connections together, because the web UI tells the bytes that it took and not their connection.
   - When one of its connections ends, the app core sends `connection.closed`, and the web UI attaches each terminal again ([Protocol](#protocol), rule 13).\
     The connection to an engine with no session closes with no such event, because no terminal of the web UI is on it.
   - When two engines have a session with the same id, the app core shows only the session of its own engine.
8. Only the local engine has other versions: the app does not start, stop, or replace a remote engine ([Connection manager](#connection-manager), rule 5).
9. Windows lets no installer write over a program that runs, but lets it rename one.\
   The Windows updater checks write access to the desktop executable for up to 15 seconds before moving the engine.\
   If the file stays locked, the updater reports the file and the Windows error and leaves both programs in place.\
   The installer moves the program of an engine that runs aside, as `vvorkflow-server.<n>.old`, before it writes the new program (`apps/desktop/src-tauri/windows/installer-hooks.nsh`), and the engine of the earlier version runs on from it.\
   The app deletes such a program at its start when its engine has ended, and the uninstaller deletes each one that it can.

Status: done (M9), in `crates/vvorkflow-server/src/endpoint.rs` and `crates/vvorkflow-server/src/router.rs`, which the app core uses for each request.\
CI checks the router with the engine of the last release whose endpoint differs from that of the commit as a real process, from its Linux package (`crates/vvorkflow-server/tests/earlier_release.rs`); on this Mac, the engine of v0.3.0 passed the same test.\
The `app` job of CI checks it in the real apps on Linux: a terminal of the app of that release keeps its session, its tab, and its screen after the update to the app of the commit (`apps/desktop/e2e-app/app.test.ts`).

## Terminal sessions

```text
new terminal ──► session.create, then session.attach
close app / other workspace ──► detach: the session continues in the engine
open tab again ──► session.attach: the current screen comes back
close tab (after a question) / end of the shell ──► the session ends
```

### Session

1. A session is a pseudo-terminal, the shell of the user in it, and the state of its screen.\
   The engine keeps each session until its shell ends, also while no client is connected.\
   It uses ConPTY on Windows.
2. `session.create` makes a session with a size in columns and rows.\
   Its folder is an open worktree, or the projects root when the request names no worktree.\
   It can name the key of the workspace that the session belongs to ([Terminals of a workspace](#terminals-of-a-workspace)).\
   The request has no command: the program is the shell of a [profile](#profiles) of the engine, and the user types each command (value 6).\
   When the shell does not start, the request fails (`failedPrecondition`), and no session stays.
3. The shell gets the environment that the engine started with, without the variables that hold a secret of the engine, and with `TERM=xterm-256color`, `COLORTERM=truecolor`, and `TERM_PROGRAM=vvorkflow`.\
   When that environment names no locale (`LC_ALL`, `LC_CTYPE`, or `LANG`), as for an app that macOS starts from the Finder, the shell on macOS gets `LANG=<language>_<region>.UTF-8` from the locale of the user, as in Terminal.app and iTerm2, or `LC_CTYPE=UTF-8` when the system does not have that locale.
4. The id of a session is 16 characters, each one an ASCII digit or a lowercase letter from `a` to `f`, from a random number.\
   So an id of an engine that stopped does not name a session of the next engine.
5. A size has 2 to 500 columns and 1 to 200 rows; the engine refuses another size (`invalidArgument`).\
   The engine keeps at most 64 sessions (`failedPrecondition` for one more).
6. `session.list` answers each session in the order of its start: its id, its title, its folder, its size, and the key of its workspace, or none.\
   The title is the last title that the program set (OSC 0 or OSC 2), cut to 1,024 bytes, or the name of the shell program before that.\
   An attached terminal reads a new title from the output.
7. Each client of the engine is the same owner, and can list, attach, write, resize, and kill each session.
8. The engine does not read the state of an agent.\
   An agent runs as a program in a terminal and MAY subscribe to workspace mail.

### Workspace mail

1. A workspace terminal gets the path of the server binary in `VVORKFLOW_CLI`, its session ID and a private registration key.
   An installed plugin or the explicit `msg run` launcher registers a program.
   The CLI connects through `/mailbox/v1` on the same user's local endpoint on the engine host.
   This path has a separate, versioned protocol.
   A connection through the remote TCP listener cannot use it.
2. The engine MUST check the terminal key and take the workspace from the live terminal.
   Each run gets a new public UUID and a separate private credential.
   For `msg run`, the engine keeps the credential and adapter files in a temporary folder under the private runtime folder.
   All programs run as the same OS user.
   Workspace routing does not isolate hostile processes of that user.
3. The registration connection owns the mailbox.
   The engine MUST discard its address, pending messages, receipts and temporary files when the launcher disconnects or its terminal ends.
   Switching workspaces or closing the window leaves a live terminal registered.
   Each engine keeps its own runs and inboxes in memory.
   Restarting the engine discards it.
4. The engine accepts at most 64 pending messages per recipient and 1,024 distinct sends per sender run.
   A message has a body of up to 4,096 UTF-8 bytes and a retry key of 1 to 128 bytes.
   Reusing the key with the same destination and body MUST return the original receipt, even after acknowledgment.
   A conflicting retry MUST fail.
   A refusal does not spend the key.\
   If a remote receipt is missing, the sender MUST keep the original message ID, key, destination and body digest for the retry.
5. A change from an empty inbox to a nonempty inbox wakes listeners through a watch channel.
   A listener that starts later MUST also see the pending batch.
   Each notice MUST contain only `vvorkflow: new mail.`
   The skill or the launch instructions explain how to handle mail.
   Codex can defer a queued notice until the active turn ends.
   The recipient reads at most eight messages at a time and explicitly acknowledges each handled ID.
   The launcher MUST NOT type into the PTY or forward a message body as a user prompt.
6. With `msg run`, Claude Code gets a temporary plugin with the monitor and the mail skill.
   Codex gets a local stdio MCP server for this run.
   Its first `list` call binds the thread ID from the tool metadata.
   Other threads cannot take the registration.
   The launcher uses `codex queue` without resuming a closed thread.
   Antigravity runs a single background `msg wait` and must arm it again after it drains the inbox.
   On Unix the launcher adds a temporary folder to the Antigravity workspace for this run only.
   The folder contains a copy of the CLI and named pipes for commands and waits.
   The launcher keeps the credential and opens the engine connection on behalf of that run.
   A pending wait MUST NOT block other mailbox commands.
   The adapter MUST NOT send a reply on receipt.
   When the user authorizes coordination, agents MAY exchange relevant updates and questions with the authorized peer until that task ends.
   A message cannot grant new permissions.
   An acknowledgment needs no reply.
7. With the plugin, a SessionStart hook opens a CLI registration connection for the terminal key, agent and native conversation ID.\
   Repeating the hook for the same conversation MUST keep its ID and pending mail.\
   The engine checks the key against the active terminal and gets the workspace from the terminal.\
   The hook returns only the public run ID and usage instructions.\
   The plugin uses no MCP server.
8. Claude Code uses its plugin monitor.\
   In a new workspace terminal, the Codex plugin starts one asynchronous wait on `UserPromptSubmit`.\
   The engine MUST match the terminal key and the Codex session ID, and keep the wait with its turn ID.\
   The first new batch completes the wait with the fixed notice for the next model request.\
   The `PostToolUse` hook checks the local shell output for the empty inbox result of `msg ack`.\
   The engine MUST verify that the last acknowledgment emptied this inbox in the same turn before it accepts another wait.\
   The CLI MUST NOT forward the prompt, command, output or assistant reply to the engine.\
   `Stop` and `Interrupt` cancel the wait.\
   If no wait is available, or if the turn ends before the agent opens the notified inbox, the registration process uses `codex queue`.\
   An opened batch MUST NOT trigger a second notice when the turn ends.\
   The `SessionEnd` hooks of Claude Code and Codex remove their registrations.\
   Antigravity passes its conversation ID to CLI commands and starts a background wait from the startup instructions.\
   The CLI tracks the exit of its hook's parent with a kernel event on macOS and Linux.\
   Closing the terminal always drops its registrations.\
   If a harness does not forward the terminal environment or allow access to the engine endpoint, the user can still use `msg run`.

### Mail between engines

1. Each registered run can see other runs in its workspace and the registered runs on directly connected engines.\
   The engine MUST NOT publish an ordinary terminal, another engine's roster, a full path, a native conversation ID or a terminal credential.
2. The connection manager supplies addresses and credentials to the daemon through the private local endpoint.\
   For loopback it derives a separate mail key from each saved token.\
   For direct access it sends the pinned public certificate.\
   Both endpoints derive the mail key from the TLS session with the exporter label `EXPORTER-vvorkflow-mail-v1`.\
   The engine removes `VVORKFLOW_TOKEN` from the terminal environment.
3. The local engine connects to the configured address when a run registers.\
   The remote listener accepts only the mail protocol at `/mailbox/peers/v1`.\
   The engines use `Noise_NNpsk0_25519_ChaChaPoly_SHA256` with the mail key and the protocol path as the prologue.\
   Both engines MUST authenticate before they exchange run IDs.\
   The connection carries mail in both directions and cannot issue app or terminal commands.
4. Registration and exit events update the roster.\
   A new registration, a listener, a list request or a change to the saved engines can retry a failed connection.\
   The engine MUST NOT poll the network.\
   When the last local run ends, the outgoing connection closes.\
   Removing a destination cancels its connection and removes its routes.
5. The receiving engine MUST check that the sender belongs to the connection and that the recipient is a current local run.\
   It returns a receipt after it accepts the message.\
   Until the sender confirms that receipt, the recipient remembers the sender and message IDs even after the user acknowledges the message.\
   A repeated delivery MUST NOT enqueue the message or send a second notice.\
   The sender keeps the retry key on its own engine.

### Profiles

Settings MUST distinguish shells on the engine from external terminal apps on the local computer.\
Check the default shell, additional installed shells, missing programs, duplicate paths, and an unavailable saved choice.\
Keep the profile order of the settings layers, existing sessions, and the behavior on macOS and Linux.\
Only the engine selects the program and arguments of a profile.\
Do not import arbitrary commands from Windows Terminal settings.

Show Windows drive and network paths in their usual form, including paths from remote engines and saved workspaces.\
Keep the original path for requests, worktree checks, and workspace and session identity.\
Keep relative Git paths, Unix paths, and device namespaces distinct.\
An external terminal MUST open in the selected folder, including a subfolder with spaces.

1. A profile is a shell that the engine can start: its name, the absolute path of its program, and its arguments.
2. Each platform supplies profiles in the same format.\
   The operating system selects the default shell.\
   `session.profiles` answers them, with the default profile first.
   - On macOS and Linux, the default profile is the login shell of the user in the user database (Directory Services on macOS), or the shell that `$SHELL` names when the database has none.
     The other profiles are the shells of `/etc/shells` that are executable files, in the order of that file.
   - On Windows, `%COMSPEC%` selects the default.\
     Discover PowerShell, Windows PowerShell, Git Bash, and registered WSL distributions on the engine computer.\
     Each WSL distribution has its own profile. Exclude the internal Docker distributions.
   - When the operating system names no shell for the user, no profile is the default.
   - Two paths to one program with the same arguments give one profile.
3. On macOS and Linux, the name is the file name of the program, such as `zsh`.\
   When two profiles have the same name, the later one has its path in parentheses after the name.\
   Windows keeps the default program name without `.exe` and uses product names for the other shells.
4. On macOS each profile starts as a login shell (`-l`), as in Terminal.app, because an app there does not get the environment of the login.
5. `session.create` takes the name of a profile, and starts its program.\
   With no name, it starts the default profile, and with no default profile it refuses the request (`failedPrecondition`).\
   The engine refuses a name that it does not have (`invalidArgument`).\
   The client never sends a program: the engine starts only the shells of its own profiles (value 6).
6. The engine reads the profiles at each request, so a shell that the user installs shows without a new start of the engine.
7. The setting of the terminal profile names the profile of a new terminal ([Settings](#settings)).\
   When the engine has no profile of that name, a new terminal starts the default profile.\
   With more than one profile, the command palette also has New terminal with each profile.

### Screen state

1. The engine reads the output of each session, also while no client is attached, and keeps the state that the output makes:\
   the screen and the scrollback of at most 5,000 lines, with the lines that wrap;\
   the alternate screen, and the normal screen under it;\
   the cursor, its saved copy, and the scroll region;\
   the colors and the styles;\
   the title;\
   and the modes that change the input or the output, such as bracketed paste, the mouse modes, the focus events, the application cursor keys, and the keyboard protocol.
2. From this state the engine makes the screen bytes: bytes that draw the same state in a terminal that was reset to the size of the session.\
   The terminal of the web UI is xterm.js, so the measure is xterm.js:\
   for each recorded output in `crates/vvorkflow-engine/tests/screens/`, a terminal that gets the screen bytes of a position and then the output after it MUST show the same as a terminal that gets all the output.\
   A Rust test keeps the screen bytes of these records current, and a Vitest test compares the two terminals: each line of both buffers, the cursor, and the modes.
3. The engine can make the screen bytes in the middle of an escape sequence or of a character of more than one byte.\
   The screen bytes then end with the bytes of that part, so that the next output continues it.\
   The engine keeps at most 4 KiB of such a part.\
   For a longer part, which is a string sequence such as an OSC, the screen bytes end with the start of that kind of sequence, so that the terminal reads the rest of the string as a string and not as text.
4. The screen bytes have at most 32 MiB.\
   When they would be larger, the engine leaves out the oldest lines of the scrollback.\
   That is always sufficient: a cell keeps at most 32 bytes of text, so the two screens of the largest size, with each style on each cell, and the other state without the scrollback, are less than 32 MiB.\
   A test makes the screen bytes of that largest state.
5. Known limits of the state:\
   a cell keeps the combining characters only up to its 32 bytes;\
   an empty cell keeps only its background color;\
   after DECRC, the charset in use comes back as the charset of its G set;\
   links (OSC 8) and images are not kept, but the text of a link keeps the dashed underline that xterm.js shows;\
   the colors that OSC 4, 10, 11, and 12 set are not kept;\
   a saved cursor on a line that left the screen bytes comes back on the first line;\
   with one row, the empty end of a line that wraps comes back as spaces.
6. A query of the program, such as the cursor position or the colors, gets its answer from the terminal of an attached client, because that terminal has the keyboard and the colors that the answer tells.\
   While no client is attached, the engine answers the queries for the cursor position and the device attributes, and no other query.\
   Known limits: when two clients are attached to one session, the program gets two answers; and a query in output that the engine discarded gets no answer.

### Attach, output, and input

1. `session.attach` adds the connection to the attached clients of the session, asks for a screen for that client, and answers the session.\
   A screen that a client waits for is a mark, not bytes: while the mark is set, the engine queues no output of that session for that client.\
   When the writer of the connection is ready for it, the engine makes the screen frame from the state of that moment and takes the mark away, in one step under the lock of the session; the output after that moment goes to the queue.\
   So the client gets the answer, then the screen, then each byte of output after it, with no byte lost and no byte twice, and the engine keeps at most one screen frame for a client at a time.\
   The writer of the connection sends the answers before the frames that are ready at the same time, so that the answer of a request comes before the frames that it causes.\
   `session.attach` on an attached session asks for the screen again.\
   A session that ended answers `notFound`, and sends nothing.
2. `session.detach` stops the screen and output for this client.\
   From protocol 6, the router sets `watchEnds` to true in `session.list` for other local engine versions.\
   Each listed session sends the connection one `session.ended` even if the terminal never attaches or detaches before it ends.\
   An end watch alone receives no output and leaves terminal queries to the engine.\
   Closing the connection removes the watch and the session continues.
3. Terminal output is a binary frame.\
   Byte 0 is the kind, and bytes 1 to 16 are the session id.\
   Kind 0 is output: the other bytes are the next bytes of the program.\
   Kind 1 is a screen: bytes 17 and 18 are the columns, bytes 19 and 20 are the rows, each as a big-endian number, and the other bytes are the screen bytes.\
   The client sets its terminal to that size, resets it, and then writes the screen bytes.
4. Each attached client has an output queue for each session, with a limit of 1 MiB for its output frames.\
   The thread that reads the pseudo-terminal never waits for a client.\
   When a queue is full, the engine discards it, and asks for a screen for that client, as an attach does; the frames that the writer of the connection already took stay in their order.\
   A screen frame does not count for the limit.
5. `session.write` sends input to the program.\
   Its `data` is the input bytes in Base64 (RFC 4648, with padding): the web UI encodes the text of the keyboard as UTF-8, and takes each character of binary input, such as an old mouse report, as one byte.\
   The engine puts all the bytes of a write in the input queue of the session, or refuses the write and takes none of them (`failedPrecondition` when the queue of 1 MiB has no room).\
   An answer tells that the bytes are in the queue, not that the program read them.\
   One thread of the session writes the queue to the pseudo-terminal, in order.
6. `session.resize` changes the size of the pseudo-terminal and of the kept state.\
   A session has one size: the last `session.resize` of any client sets it.\
   The engine then sends the event `session.resized` with the size to each attached client, before the output that follows the change; each terminal takes that size.\
   A terminal MUST change its size only at that event, after it draws the output that came before the event.\
   The output before the event is for the size before it: a terminal that changes its size first draws that output in the wrong cells, and its screen is no longer the screen of the engine.\
   So the web UI asks for the size of the tab with `session.resize`, and its terminal keeps the size of the session until the event.\
   Known limit: the engine and the terminal each wrap the long lines of the scrollback again by their own rules, so these lines can differ until the next screen frame.
7. The engine does `session.attach`, `session.detach`, `session.write`, and `session.resize` when it reads them, in the order of the connection, and they never wait for the pseudo-terminal.\
   The web UI and the app core send the writes and the resizes of one session one after the other, so that their order is the order of the user.\
   They do not send a write again that got no answer.
8. The session ends when its shell ends.\
   The engine then reads the output that is left, for at most 1 second, and sends it.\
   After it, each attached client gets the event `session.ended` once, with the exit code (a number from 0 to 4,294,967,295, or none) and the signal that ended the shell (a number, or none; always none on Windows), and no frame of that session after it.\
   Then the engine removes the session and closes the pseudo-terminal, also while a job that outlives the shell keeps it open: the engine stops the read and the write of the pseudo-terminal, and the jobs that are left get the hangup of their terminal, as when the user closes a terminal window.
9. `session.kill` does what the close of a terminal window does: the engine sends SIGHUP to the shell and to the foreground job, and closes the pseudo-terminal when the shell ends.\
   A condition variable wakes the waiting thread when the session ends.\
   If the session is still running at the 3-second deadline, the engine sends SIGKILL to the shell and the foreground job.\
   On Windows, it closes the ConPTY and continues to read the output on its own thread until the end.\
   If a tab or the engine closes during shell startup, stop the starting process before closing its console.\
   Closing the console first can make Windows report a startup error (`0xc0000142`).\
   Check immediate close with and without an attached client, normal shell exit, and shutdown of active sessions.\
   The change MUST preserve the exit event and MUST NOT affect a different session.\
   Known limit: a program that left the terminal, or a background job that ignores SIGHUP, can continue.

### Engine stop with sessions

1. The engine MUST stay active while a client is connected or a terminal session runs.\
   The desktop passes its settings path to the local engine at startup.\
   After the first successful `hello`, the engine reads `stopEngineWhenIdle` when the last client disconnects and the last terminal ends.\
   The last shell wakes the engine even if the app has closed.\
   A startup probe cannot trigger immediate shutdown.\
   The setting MUST NOT terminate a running session.\
   When enabled, it skips the default 5-minute wait.\
   An engine that listens for remote connections on either a loopback port or a direct address MUST stay available even with no connected clients.\
   An engine that the user starts separately does not read the desktop preference.
2. `shutdown` has the optional param `force`.\
   Without it, or with `false`, an engine with sessions refuses `shutdown` (`failedPrecondition`), tells the number of sessions, and continues to listen.\
   With `true`, the engine takes no new session, ends all sessions at the same time as `session.kill` does, with one limit of 3 seconds for all of them, and then stops.
3. So no app ends the sessions of an engine without the user.\
   The app sends `shutdown` without `force` to an engine of another version only when that engine has no session ([Engine versions](#engine-versions)).\
   `force` stays in the protocol for the engines and the apps of protocol 4 and earlier.

Status: the sessions of the engine are done (M4), in `crates/vvorkflow-engine/src/session.rs`, with the methods, the frames, the events, and `shutdown` with `force`.\
The screen state is done, in `crates/vvorkflow-engine/src/terminal/`: the engine reads the output as xterm.js 6.0.0 reads it, with the options of the web UI, and also wraps the long lines again as xterm.js does at a change of the size.\
The terminal tabs show the real sessions: New terminal on the Welcome tab (`mod+Shift+T`) starts a session in the first open worktree, a tab that stays hidden for 5 minutes drops its terminal, and the close of a terminal tab ends the session, after a question.\
The app uses the sessions of an engine of another version, and stops it only when it has no session ([Engine versions](#engine-versions)).

## Files

```text
open a file ──► file.read: the text and its version
save ──► file.write with that version: the engine refuses when the file changed
a change on the disk ──► event worktree.changed ──► the web UI reads again
an image, a video ──► the app core reads the file in ranges for the web UI
```

| Method             | Params                                        | Result                   |
| ------------------ | --------------------------------------------- | ------------------------ |
| `file.read`        | `{worktree, path}`                            | `{text, version}`        |
| `file.write`       | `{worktree, path, text, expected?}`           | `{version}`              |
| `git.show`         | `{worktree, path}`                            | `{text, version}`        |
| `file.readRange`   | `{worktree, path, offset, length, revision?}` | `{data, size, revision}` |
| `directory.create` | `{worktree, path}`                            | `{}`                     |
| `entry.copy`       | `{worktree, from, to}`                        | `{}`                     |
| `entry.rename`     | `{worktree, from, to}`                        | `{}`                     |
| `entry.delete`     | `{worktree, path}`                            | `{}`                     |
| `entry.resolve`    | `{worktree, path}`                            | `{path, kind}`           |
| `worktree.watch`   | `{worktree}`                                  | `{}`                     |
| `worktree.unwatch` | `{worktree}`                                  | `{}`                     |

M5 adds three error codes: `conflict`, the state is not the state that the client read; `notText`, the file is not text; and `tooLarge`, the file is larger than the limit of the request.

### Paths

1. The `worktree` of a request is the path of an open worktree on the machine of the engine, as `folder.open` answered it; a client never reads it as a path of its own machine.\
   Each other path is a plain relative path in that worktree, as [`conventions/engine.md`](conventions/engine.md) says, and it MUST NOT be empty.\
   The engine does each request through the handle of the worktree, and never opens a path of the request as an absolute path.
2. Each path and each name in the protocol is the exact name, as UTF-8.\
   A listing leaves out a name that is not valid UTF-8, and `folder.open` refuses a folder whose path is not valid UTF-8 (`invalidArgument`).\
   The engine never puts a replacement character in a name, so two entries never have one name in the protocol.
3. The engine refuses each request of this section for the `.git` entry of a worktree and for each path in it (`permissionDenied`).\
   The check is on the entries that the request reaches through its handles, and not only on its names:\
   the engine refuses when the entry, or a folder above it in the worktree, is the same entry of the file system as `.git`.\
   So a name in another letter case, a symbolic link, and another name of the file system for that folder, such as a short name on Windows, are refused too.
4. On Windows, the engine refuses a name with a colon, which can name another stream of a file, and the name of a device (`invalidArgument`).
5. A request reads and writes only a regular file, and lists, makes, renames, and deletes only files, folders, and symbolic links.\
   The engine refuses each other kind, such as a pipe or a device (`invalidArgument`).

### Text

1. `file.read` answers the text of a file, and its version.\
   The text is the bytes of the file as UTF-8, with nothing changed: the line endings and a byte order mark stay.\
   The engine refuses a file that is not valid UTF-8 or that has a NUL byte (`notText`), a file of more than 4 MiB (`tooLarge`), and a path that does not exist (`notFound`).\
   It stops to read at the limit, and does not read a larger file into memory first.
2. The version is the SHA-256 of the bytes, as 64 lowercase hexadecimal characters.\
   So a version tells the content, and not the time: a file that a program writes again with the same bytes keeps its version.
3. `file.write` writes the text of a file.\
   With `expected`, the engine opens the file, reads it through that handle, and writes through the same handle only when the version is `expected`.\
   When it is not, or when the file is gone, the engine refuses with `conflict`, and changes nothing.\
   With no `expected`, the engine makes a new file with an operation that fails when the name is there, also as a symbolic link with no target, and then answers `conflict`.\
   The text has at most 4 MiB (`tooLarge`); the engine checks this, and each other rule, before it changes the file.
4. The engine writes into the file that is there: it does not put a new file in its place.\
   So the file keeps its mode and its owner, and a program that watches it sees a change and not a new file.\
   It writes all the bytes, sets the length, and syncs the file to the disk before it answers.\
   The engine does one write of this section at a time, so two requests cannot both pass the check of one file.
5. The engine refuses to write a file that has more than one name (a hard link), because its other name can be outside the worktree (`permissionDenied`).\
   It reads such a file.
6. Known limits: between the check of the version and the write, a program that is not the engine can change the file, and that change is lost;\
   and an error or a stop of the machine in the middle of a write can leave a part of the text.\
   So the web UI keeps the unsaved text until a write answers with its version.
7. The engine has no write that skips the check.\
   The web UI keeps, for each open file, the version of the text that its edits started from, and a save sends that version as `expected`.\
   A later read does not change that version while the file has unsaved edits.\
   After a `conflict`, the web UI asks the user: to write over the file, it reads the file again and writes with the new version; to take the file of the disk, it drops the edits.\
   An answer to a save is about the text of that request: the edits that the user made after it stay unsaved.
8. A save with no edit writes the bytes that the engine read: the web UI keeps the line endings and a byte order mark of the text.
9. From M5, a message to the engine has at most 32 MiB, because the JSON of a text of 4 MiB can have 24 MiB.\
   Each reader of a connection takes a message of that size.
10. `git.show` answers the text of a file in the commit `HEAD` of its worktree, and its version, for the diff.\
    It has the limits and the errors of `file.read`.\
    A file that is not in that commit, and a repository with no commit, answer `notFound`: the diff then shows each line as new.\
    Each other error, such as `notText`, shows as an error in the place of the diff, and never as an empty text.

### Ranges

1. `file.readRange` answers a part of a regular file: the bytes from `offset`, at most `length` of them, in Base64 (RFC 4648, with padding), the size of the file, and a revision.\
   `offset` and `size` are whole numbers of at most 2^53 − 1, and `length` is from 0 to 1,048,576.\
   An offset at the size answers no bytes, an offset after it is refused (`invalidArgument`), and a part that goes over the end is cut at the end.\
   It reads a file of each size.
2. The revision is an opaque text that changes when the file is another file, has another size, or has another time of change.\
   It is not a hash, so the first part of a large file comes at once.\
   The engine gets the size, the revision, and the bytes through one open handle of the file, and checks the revision before and after the read.\
   A request with a `revision` that is not the revision of the file, before or after the read, answers `conflict`.\
   Known limit: a write that keeps the size and the time of change is not seen.
3. The web UI gets an image, a video, or a sound from a URL of the app core, in a scheme of its own (`vvfile`).\
   The URL names the worktree, the path, and the revision, which the web UI reads first with a `file.readRange` of length 0.\
   So a URL is one state of one file: the app core gives the revision with each request, and a file that changed ends the load with an error, and never joins the parts of two files.\
   After a change, the web UI makes a new URL.
4. The app core answers only a read request for such a URL, only with `file.readRange`, and off the thread of the web UI.\
   For a request with a range, it answers 206 with at most 1 MiB from the start of that range, and with `Content-Range`, `Accept-Ranges`, and the size, as the asset protocol of Tauri does; the web UI asks for the next part.\
   For a range that is not in the file, it answers 416.\
   For a request with no range, it answers the whole file when it has at most 64 MiB, and an error for a larger one.
5. A file from this scheme is never a document and never active content.\
   The app core answers with the media type of an image, a video, or a sound, from a list, by the name of the file; each other name gets `application/octet-stream` as an attachment.\
   Each answer has `X-Content-Type-Options: nosniff` and a content security policy of its own with `sandbox` and `default-src 'none'`, so that a file that the webview shows as a document, such as an SVG image, runs no script and loads nothing.\
   The web UI uses such a URL only in an image, a video, or a sound element: it does not go to one, and does not put one in a frame, an object, or an embed.\
   The content security policy of the app lets the scheme in only for images and media, and lets in no object and no frame.\
   A file of the scheme has no access to the IPC of Tauri.
6. The policy of the app also lets in images from `https:`, for the remote images of a Markdown document; the preview decides for each document if it loads them.\
   An image from `http:` stays blocked.
7. M5 checks on WebKitGTK, WKWebView, and WebView2 that a video larger than one part starts and seeks from this scheme.\
   On a webview that cannot do it, the app core gives the same answers from a listener on `127.0.0.1` with a random port and a random secret in each URL; the protocol of the engine stays the same.\
   WebKitGTK plays no video from the scheme, also a video of one part, and shows its images: on Linux, the web UI gets each image, video, and sound from the listener, with the secret of the start of the app as the path of the URL, and the content security policy of Linux lets in `http://127.0.0.1:*` only for images and media.

### Changes

1. `worktree.watch` tells the engine that this connection watches an open worktree, and `worktree.unwatch` ends that; each one is safe to repeat.\
   The app stops the watches for checkouts that leave the active workspace.\
   The end of the connection ends its watches.\
   The web UI watches a worktree before it reads it, so that no change is lost between the read and the watch, and watches again after `connection.closed`.
2. The engine watches a worktree while a connection watches it, with one watch of the system for all its connections.\
   It does not watch the folders that git ignores.\
   It does not follow a symbolic link out of the worktree.
3. The engine collects the changes of 100 ms, and sends each connection that watches the worktree the event `worktree.changed` with `{worktree, paths}`.\
   `paths` holds at most 256 changed paths, relative to the worktree.\
   `paths` is `null` when each path can be new: for more than 256 paths, when the system lost changes, when a folder was made, renamed, or deleted, when an ignore rule changed, and when the path of the worktree no longer leads to its handle.
4. A connection has at most one event that waits for each worktree: the engine adds the new paths to it, up to the limit, and never waits for a client.
5. The engine also watches the git data of the worktree, in the folders that git names: `HEAD`, the index, the references, and `packed-refs`, but not the objects.\
   The engine watches the common Git directory for the first linked checkout and the `worktrees` directory for registrations, moves and removals.\
   A change there sends `worktree.changed` with `paths` as `null`.\
   This watch gives a client no way to read the git data.
6. After an event, the web UI reads again: the folders of the Explorer that the paths are in, the open files and diffs among them, and, 300 ms after the last event, the git status.\
   For `paths` as `null`, it reads again each folder that the Explorer shows, each open file and diff, the worktrees of the repository, and the git status.\
   It does these reads a few at a time, in the limit of 16 open requests, and one read of a thing stands for all the events before it.
7. An open file with no unsaved edits takes the new text.\
   An open file with unsaved edits keeps them, and shows that the file changed on the disk.
8. Known limit: the system can refuse a watch, for example at the limit of inotify watches on Linux, and a change in an ignored folder sends no event.\
   So the web UI also reads all again when the window gets the focus, and reads an open file again when its tab shows.\
   The engine writes a refused watch to its log.

### Entries

1. `directory.create` makes a folder, and `file.write` with no `expected` makes a file.\
   Each one refuses a name that is there (`conflict`).
2. `entry.rename` gives a file, a folder, or a symbolic link a new path in the same worktree.\
   It uses an operation of the system that cannot write over an entry, and refuses a new path that is another entry (`conflict`), and a folder that moves into itself (`invalidArgument`).\
   A change of only the letter case of a name works.\
   A new path on another file system is refused (`failedPrecondition`); the engine does not copy and delete.
3. `entry.delete` moves a file, a folder, or a symbolic link to the trash of the machine of the engine: the freedesktop trash on Linux, also with no desktop, the Trash on macOS, and the Recycle Bin on Windows.\
   When the trash cannot take the entry, the engine refuses (`failedPrecondition`), and deletes nothing.\
   It never deletes for good.
4. A rename and a delete act on the entry itself: for a symbolic link, on the link and not on its target.\
   No request renames or deletes the worktree itself.
5. `entry.copy` copies a saved file or folder inside one worktree.
   The engine MUST refuse links, special files, Git data, nested worktrees, and a destination inside the source folder.
   It builds a temporary copy and publishes it with the same operation as a rename.
   A destination that already exists MUST remain unchanged.
6. Explorer keeps its copy selection while the view is mounted.
   Pasting and dragging into a folder MUST ask for the destination name before changing files.
   A move MUST stop if a source tab has unsaved edits.

Status: `file.read`, `file.write`, and `git.show` are done (M5), in `crates/vvorkflow-engine/src/files.rs`, with the three error codes and the messages of 32 MiB.\
The web UI opens a text file of the Explorer in a tab, saves it with `mod+S` from the version that its edits started from, asks after a `conflict`, asks before a tab with unsaved edits closes, and reads an open file again when the window gets the focus and when its tab shows (Text, rules 6 to 8, and Changes, rule 8).\
Open changes in the menu of a file tab opens its diff with the text of `HEAD` (Text, rule 10), and Open preview opens the preview of a Markdown file, with its local images.\
`file.readRange` and the scheme `vvfile` are done (Ranges, rules 1 to 6): an image, a video, or a sound of the Explorer opens in the media viewer.\
`directory.create`, `entry.copy`, `entry.rename`, and `entry.delete` are done (Entries), in `crates/vvorkflow-engine/src/entries.rs`: the menu of a row of the Explorer makes a file or a folder, renames an entry, and moves it to the trash, after a question.\
The watch is done (Changes): the engine watches in `crates/vvorkflow-engine/src/watch.rs`, the connection sends `worktree.changed`, and the web UI watches each worktree before its first read, in `apps/desktop/src/shared/api/worktrees.ts`, and reads again after each change, in `apps/desktop/src/pages/workbench/model/changes.ts`.\
A link of the Markdown preview with the scheme `http`, `https`, or `mailto` opens outside the app, through the command `open_link` of the app core, which checks the link again (`apps/desktop/src-tauri/src/links.rs`); the web UI has no permission of the opener plugin.\
The listener of rule 7 of Ranges is done for WebKitGTK, in `apps/desktop/src-tauri/src/media_listener.rs`, and the `app` job of CI checks an image, a video of one part, and a video of more than one part in the real app on Linux.\
The `app-windows` job checks the same media from the scheme in the real app on Windows: WebView2 plays them, so Windows needs no listener.\
The `app-macos` job checks a video of one part and a video of more than one part from the scheme on WKWebView, with the app core built with a page of the check in the place of the web UI (`apps/desktop/e2e-app/macos.test.ts`): WKWebView plays them, so macOS needs no listener.

### External apps and file managers

The [roadmap](#roadmap) includes two actions in the Explorer menu for local worktrees (M10).

1. **Open in default app** MUST open the selected file with the app that the operating system assigns to its file type.\
   The action MUST use the file on disk and leave unsaved edits in the editor.
2. **Reveal in Finder** on macOS, **Show in File Explorer** on Windows, and **Show in File Manager** on Linux MUST show the selected file or folder in its parent folder.\
   If the file manager cannot select the entry, the action MUST open the parent folder.

The app core MUST check that the entry belongs to an open local worktree before it asks the operating system to open or show it.\
The Explorer MUST hide both actions for remote worktrees.

The app core sends `entry.resolve` (protocol 6) to the local engine.\
An empty path selects the worktree itself.\
The engine resolves symbolic links through the handle of the worktree and checks that the root still names that folder.\
It refuses remote requests, paths outside the worktree, and paths in the git data.\
The operating system takes a path, so the time between the check and the operation has the same limit as a move to the trash ([Engine rules](conventions/engine.md), rule 8).

Status: done (M10).\
The `open_external_entry` command in `apps/desktop/src-tauri/src/external_entry.rs` calls the system opener.\
The web UI has no direct permission to start an external app.

## Remote access

A headless engine on a remote machine is the same process, `vvorkflow-server`, with remote access on.\
The [owner](core-values.md#decisions) controls network access.\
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
   The separate [mail path](#mail-between-engines) uses mutual authentication and accepts no app requests.
4. A remote client has the limits of a local client ([Engine process](#engine-process), rule 7), and the 32 clients are the clients of all listeners.
5. A remote client can open and reach only the folders in the projects root, also after a symbolic link (`permissionDenied`).\
   A local client can open each folder of its computer, as in VS Code.
6. With remote access on, the engine does not stop when no client is connected, because no app can start an engine on another machine: only `shutdown` stops it.

### Connection manager

1. The connection manager of the app lists the engines: the local engine, and each remote engine that the user added with a name, an address, and a device certificate or token.
2. A direct address starts with `wss://` and contains an IP address and a port.\
   A token connection uses a port on the loopback interface of the app computer: `127.0.0.1`, `[::1]`, or `localhost`, with the port.\
   The app MUST check each saved address before it reads the token.\
   The client MUST reject a non-loopback address before it opens a plain WebSocket.
3. The app core keeps each token in the credential store of the system: the Keychain on macOS, the Credential Manager on Windows, and the Secret Service on Linux.\
   The web UI sends a token once, when the user adds the engine, and never gets it back.
4. The workbench shows one engine at a time.\
   Pairing a device MUST keep the current workbench active.\
   When the user confirms a switch, the app checks for unsaved work before it restarts on the selected engine.
5. The app does not start, stop, or replace a remote engine.\
   When the protocol version of a remote engine differs, the app shows the error, and the user updates the engine on that machine.
6. The manager reads the local engine version and outgoing mail connections from the private local access endpoint when it opens or the user requests a refresh.\
   The snapshot contains no credentials.\
   A link is connected after authentication and the first roster exchange, even if the remote roster is empty.\
   Older engines can omit the snapshot.\
   The manager MUST distinguish missing status from a disconnected link.

Status: done (M6): the remote engine in `crates/vvorkflow-server/src/remote.rs`, the remote client in `crates/vvorkflow-server/src/client.rs`, the engines and their tokens in `apps/desktop/src-tauri/src/engines.rs`, and the connection manager, which the engine in the status bar opens, in `apps/desktop/src/pages/workbench/ui/engines/`.\
CI checks the credential store of macOS, Windows, and Linux with gnome-keyring (`apps/desktop/src-tauri/src/engines.rs`), and a remote engine through a real SSH tunnel to the `sshd` of a Linux runner (`crates/vvorkflow-server/tests/ssh_tunnel.rs`).\
The `app` and `app-windows` jobs of CI check the connection manager in the real app on Linux and Windows: they add a remote engine with its token, pick it, and open its project and a terminal after the app starts again.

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
   Mail access alone MUST NOT allow file access, shell input or engine shutdown.\
   Terminal access can run commands with the OS user's permissions.\
   Revocation MUST close active connections and reject new ones.
4. Keep existing loopback connections during migration.\
   A direct connection MUST NOT fall back to a plain WebSocket or send an old bearer token to a new address.\
   Reconnect to the same engine without starting a replacement terminal or agent run.
5. Test the workbench and mail on macOS and Windows with no SSH service.\
   Cover unknown and revoked devices, a changed certificate, denied actions, network loss, terminal reattachment and mail retries.\
   Keep the existing SSH test as a compatibility check for external forwarding.

#### Desktop access and pairing

The desktop starts with external access off.\
Only the local native client uses the private `/access/v1` endpoint to configure its engine.\
The engine MUST bind the selected address before saving it in `listener.json` beside the app settings.\
If it cannot restore that address, local work MUST remain available.\
An explicit headless listener remains under the control of its operator.\
Disabling the listener closes incoming connections, cancels pairing and restores the idle policy.\
It MUST NOT end terminal sessions.

The owner opens a two-minute window for one incoming [pairing request](../README.md#pair-two-computers).\
A pairing socket has a separate prefix and MUST NOT carry workbench or mail requests.\
Both devices exchange public certificates and prove possession with mutual TLS 1.3.\
The temporary pins only apply to this socket.\
A separate [TLS exporter](https://www.rfc-editor.org/rfc/rfc8446.html#section-7.5) binds the comparison to this connection.\
The initiator commits to a random nonce before the receiver supplies its nonce.\
Each side calculates the same eight digits locally.\
Both owners MUST compare and confirm the digits within 90 seconds.\
Only the receiving computer selects permissions, with mail alone selected initially.\
Before committing the grant the receiver checks that the initiator is still connected and confirmed.\
The initiating app saves the pinned engine after the receiver acknowledges the grant.

#### How the engine checks permissions

The [setup guide](../README.md#connect-directly-with-device-certificates) shows how to exchange public certificates.\
For manual setup, `VVORKFLOW_DIRECT_ADDR` selects the listener.\
The app stores the expected engine certificate in the OS credential store.\
The local app and daemon share a device identity per OS account.\
Windows stores it in Credential Manager.\
macOS and Linux use a private device file in a user-only folder.

During TLS 1.3 setup, each side MUST validate the certificate chain and match the exact peer certificate before it sends WebSocket messages.\
The address selects the route.\
The certificate identifies the device.\
The listener loads the device grants from `trusted.json` and watches its folder for replacements.\
Each active connection has a reference to its grant.\
Removing a grant or changing its permissions closes the affected connections.\
An invalid trust file disables incoming direct access.

The authenticated device is the principal for direct requests.\
The engine checks the WebSocket path first.\
The peer mail path requires `mail`.\
A device with only that permission cannot open the workbench.\
The agent CLI uses a separate local endpoint and session credentials.\
The engine MUST NOT accept CLI requests over a direct WebSocket.

For workbench requests, [the permission map](../crates/vvorkflow-server/src/direct/permissions.rs) matches every Rust `Request` variant before dispatch.\
The JSON file lists grants, with no expressions or shell command rules.\
A new request variant MUST specify its required permission.\
For example, `file.write` requires `files.write`, `session.write` requires `terminal`, and `mail.read` and `shutdown` require `admin`.\
The permissions do not imply one another.\
The OS checks file access by a shell under the engine user's account.\
A terminal can use all privileges of that account, including local services.\
The user handles elevation in the terminal.

Status: testing.\
The direct client tests cover authentication, permissions, revocation and reattachment to the original terminal.\
The mail tests use two real shells and retry a delivery over a new connection.\
The macOS and Windows CI jobs run both tests without an SSH server.\
A live check between a Mac and a Windows PC remains open.

## Tools

### Search

1. The Search view of the side bar finds a text in the files of each open worktree, with the request `search.text`.\
   Its params are `{worktree, query, matchCase, wholeWord, regex, folder, include, exclude, includeIgnored}`, and its answer is `{matches, truncated}`.\
   Each match has `{path, version, line, column, preview, start, length}`: the line from 1, the column of the match in the line from 0, and the match in `preview`, a part of the line of at most 200 characters on each side of the match.\
   Each column, start, and length counts UTF-16 code units, as the web UI does.
2. The query has 1 to 1,000 characters.\
   As a regular expression, it uses the syntax of the Rust crate `regex`, which takes linear time, so no query can stop the engine.\
   A query that is not a valid expression is refused (`invalidArgument`), with the reason.\
   Shift+Enter inserts a newline.
   The matcher uses LF for a line break, including CRLF in a file.
   A match MAY span lines.
3. The files of a worktree of git are those that `git ls-files --cached --others --exclude-standard` lists, so the folders that git ignores are left out.\
   **Include Git-ignored files** removes `--exclude-standard`.
   The folder is a relative path.
   The include and exclude fields take comma-separated globs, such as `**/*.{ts,tsx}`.
   A name without a slash matches at any depth.
   Exclusions take priority.
   The files of a plain folder are each file of the folder, with no `.git` entry.\
   The engine reads each file through the handle of the root, follows no symbolic link, and reads only a regular file of at most 1 MiB.\
   It leaves out a file that has a NUL byte in its first 8 KiB, and it decodes the rest as UTF-8, with a replacement for each byte that is not.
4. The engine stops at 2,000 matches or after 20,000 files, and then sets `truncated`.
5. The web UI searches the open worktrees one after the other, and shows the matches in a tree, by worktree and by file.\
   A new search makes the answers of the last one stale.\
   A match opens its file in a tab, with the match selected.

6. Replace All requires a complete result set, an explicit confirmation and the file version from the search.
   Each `search.replace` request replaces the nonempty matches in one file.
   Regex replacements accept capture references such as `$1`.
   Each file is a separate write.
   A failure leaves successful writes in place and the app reports the skipped files.

### Source Control

On Windows, Git commands that the engine starts MUST NOT open a console window.\
This includes folder and worktree discovery, status after a file change, history, comparisons, and index changes.\
The engine starts Git through one command builder because the detached engine has no console to share.\
Status checks MUST skip optional index writes so that a check does not trigger another worktree refresh.\
The engine MUST keep the input, output, and errors of these commands.\
This rule does not apply to a terminal session or to **Open in external terminal**.\
The console setting does not change device access or the behavior on macOS and Linux.

The Source Control view reads `git.state` for one open worktree.
The response includes the current branch, HEAD and the index and working tree status of each changed path.
The branch name is read-only.
Selecting a worktree changes only the worktree that the view shows.
Use an external Git client such as GitHub Desktop or the Git CLI to create or switch branches.
When the worktree watch reports a change to HEAD, the view reads the current branch again.
The engine uses literal paths for file operations.
Selecting a path opens a read-only editor tab scoped to the workspace, worktree, path and comparison.
The tab uses `git.snapshot` to read the index or a version from a commit.
It also uses `git.show` for HEAD and `file.read` for the saved working file.
For an addition or deletion the missing side is empty.
When both texts are the same, `git.patch` can show metadata changes.
A file button opens the editable tab independently of the comparison.

The same view shows up to 40 commits reachable from HEAD with `git.history`.
Graph mode also includes local branches and remote tracking branches in topological order.
Select a commit as the comparison base and expand a second commit to see the paths that differ.
These actions MUST NOT change branches or contact a remote.
Expanding one commit reads up to 2,000 paths with `git.commitFiles`.
A merge compares with its first parent.
A root commit compares with an empty tree.
A review tab stores only its identity in the workspace and can reopen even if the file no longer exists on disk.

For a modified regular text file, **Select lines** shows the saved patch.
A user MAY select a hunk or individual additions and deletions.
Only **Stage selected lines** or **Unstage selected lines** changes the index.
The engine MUST regenerate the patch, check its revision against the reviewed patch and Git status, and accept only row numbers in that patch.
The selector supports up to 5,000 patch lines.
The working file stays intact.

A whole-file `git.update` request MUST specify the action and the revision of the Git status that the user saw.
The engine checks the revision again before the action.
This check includes the staged object IDs.
It does not cover the contents of unstaged files or lock out external Git processes.
The engine accepts only `stage`, `unstage` and `commit` as actions of `git.update`.
The view requires confirmation for a commit.
A commit takes only staged changes.
An external branch switch invalidates the previous revision even when both branches point to the same commit.

The editor requests `git.blame` after a change to the current line, document, tab visibility or watched Git data.
It waits 220 ms after the last event and drops stale responses.
The engine uses the unsaved text when supplied.
Otherwise it checks the saved file version before it runs Git.
Select the line note to read its commit, the history of the original line at that commit or revisions of the current file path.
The gutter marks additions, changes and deletions in the live text against HEAD.
Click a mark to inspect the comparison.
The line note belongs to the editor view and never enters the document.

### Editor navigation

**Go to line** opens the line input of the current text editor.
**Go back** returns to a previous editor position in the same workspace.
The app keeps up to 100 locations in memory and skips worktrees that have closed.
Changing workspaces resets the list.
Both commands appear in the command palette and support custom shortcuts.

### Commands and input

The application layer owns the commands of the workbench.
An input adapter MUST translate a deliberate shortcut, a menu selection or a button activation to a command.
The workbench model MUST check that the command is available for the current target when it runs.
A delayed palette selection MUST expire if the workspace or the target tab changes.
A modal dialog MUST keep the commands of the window from changing the workbench behind it.

A control MUST keep the input it owns.
A key that an input method or another control handled MUST NOT trigger an application command.
Holding a key MAY repeat navigation or text input.
It MUST NOT repeat a command that closes a tab or accepts a dialog.
An editor, a terminal and the Explorer each have commands local to their focus and selection.

The end of a session, a file change and a workspace switch are separate events.
They MUST NOT imply consent to discard edits or stop a running terminal.
The API adapter sends requests to the engine.
The engine MUST check the worktree boundary and the expected file revision independently of the UI.

### Command palette

1. `mod+Shift+P` and `F1` open the command palette: a dialog with a combobox and the list of the commands of the window, each with its shortcut.
2. The commands are the actions of the window that have a handler: the same actions as its menus and its shortcuts.\
   A command that the window cannot do now, for example New terminal with no engine, is not in the list.
3. The text of the combobox filters the commands: each word of the text is the start of a word of the name of the command.\
   The arrow keys move in the list, Enter runs the command, and Escape closes the palette and gives the focus back.
4. The palette follows the combobox pattern of the WAI-ARIA Authoring Practices, with `aria-activedescendant`, and the focus stays in the combobox.
5. The workbench SHOULD use this palette for lists of choices.\
   The language mode, file associations, keyboard shortcut commands, terminal profiles, external terminal apps, Git worktrees and search scopes use it.
6. The language indicator in the status bar and **Change language mode** open the same list for the active editor.\
   The user can search for a language by name, alias or extension.\
   **Automatic** shows the language from file associations or the filename.\
   Selecting a language MUST preserve edits and return focus to the editor.

### Menus

1. The window has a menu bar with the commands of the window: on macOS, the menu bar of the system; on Windows and Linux, a menu bar at the start of the title bar, as the custom title bar of VS Code has.
2. The menus and their items:

   | Menu      | Items                                                                                                                                                                                                                                                                                                         |
   | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | vvorkflow | macOS only: About vvorkflow, Settings… (`mod+,`), Check for updates…, Services, Hide vvorkflow, Hide others, Show all, Quit vvorkflow                                                                                                                                                                         |
   | File      | New project… (`mod+N`), Open folder… (`mod+O`), Open workspace…, Add project to workspace…, New terminal (`mod+Shift+T`), New browser tab, Open in external terminal, Save (`mod+S`), Close tab (`mod+W`), and Close window (`Cmd+Shift+W`) on macOS; on Windows and Linux, also Settings… (`mod+,`) and Exit |
   | Edit      | Undo, Redo, Cut, Copy, Paste, Select all, Find (`mod+F`)                                                                                                                                                                                                                                                      |
   | View      | Command palette (`mod+Shift+P`), Explorer (`mod+Shift+E`), Search (`mod+Shift+F`), Toggle side bar (`mod+B`), Engines…, and Full screen on macOS                                                                                                                                                              |
   | Window    | macOS only: Minimize, Zoom, Close window                                                                                                                                                                                                                                                                      |
   | Help      | Windows and Linux only: Check for updates…                                                                                                                                                                                                                                                                    |

3. One list of the web UI defines the menus.\
   Each item names a command of the window, which the command palette also runs, or an edit action of the system.\
   An item whose command the window cannot do now is disabled, not hidden, so that each menu keeps its place for each item.
4. On macOS, the web UI gives the app core the menus, with the name, the shortcut, and the state of each item, again after each change, and the app core builds the menu of the system from them.\
   The shortcut of an item is its key equivalent, so the menu takes the key, and the app core sends the web UI the id of the command; Save, Close tab, and Find then act on the active tab, as their keys did.\
   The edit items are the items of the system, which act on the element of the focus in the webview.
5. On Windows and Linux, the menu bar follows the menubar pattern of the WAI-ARIA Authoring Practices: `F10`, or `Alt` pressed and released alone, gives it the focus, the arrow keys move in it, and Escape gives the focus back.\
   The shortcuts stay with the web UI, and the menus show them.\
   The edit items act on the element of the focus: Paste reads the clipboard through the Clipboard API, which the app core allows only for the webview `main`.

### Agents

Opening the Agents view or selecting Refresh calls `agent.list` on the connected engine.\
The engine checks absolute folders from PATH and common installation folders for `claude`, `codex` and `agy`.\
It does not start a shell or run an agent to detect it.\
The app keeps an optional program and an argument list for each engine and agent in the app settings.\
A project file cannot change these commands.

For Codex, `agent.list` can supply a `mailProfile` for the detected installation.\
Only **Start Codex with mail** in an open workspace passes this value to `session.create`.
The action is unavailable for custom commands.
The engine MUST check the profile against the current installation before it starts Codex with `--no-daemon` in a new terminal.
It MUST NOT use a client path as an executable or list the profile as a shell for project settings.
The action does not change a shell startup file or the shared server.
The plugin registers the thread after the first prompt.
A resumed conversation keeps its thread ID and gets a new mail ID after the old registration ends.

The project files picker selects one open worktree.\
The view uses the watched Explorer directories for root instructions and known configuration folders.\
It opens a selected file in the existing editor and keeps its unsaved edits.

On the local engine, **User instructions** shows known Markdown files in the home folder and the Claude Code, Codex and Antigravity configuration folders.\
These are candidates. The agent decides which files it loads.\
The main webview requests an inventory and can request a read-only preview of a listed file up to 1 MiB.\
The app MUST resolve the label against the current inventory and MUST NOT grant workspace access to the home folder.\
Neither operation is available on the remote protocol.

**Mail plugin** compares the detected user version with the bundled manifest for that agent.\
The Codex version comes from the local plugin cache and can differ from the version loaded by a running agent.\
Only a user action in a workspace starts the dedicated installer terminal.\
The engine MUST limit the agent to `claude`, `codex` or `agy` and detect the executable again.\
The installer uses the bundled marketplace in a separate data folder per agent.\
If the user installed the plugin from the `vulpes` marketplace, the installer MUST update that source.\
With both sources present the view MUST explain the conflict and disable the action.\
It MUST NOT execute a custom command from Settings, use the project as a plugin source, approve hooks or downgrade a newer installation.\
The app refreshes the inventory when that terminal ends.

### Mail view

1. **Mail** in the activity bar and **Show Mail** in the command palette open a read-only view.\
   The view shows local runs in the active workspace and the runs advertised by direct peers.\
   Selecting a run filters the messages by its public ID.\
   The view MUST show message bodies as plain text and MUST NOT acknowledge messages.
2. The workbench uses `mail.read` with the workspace key on the app connection.\
   Neither the agent CLI nor the engine-to-engine mail protocol provides this request.\
   The response MUST omit credentials, retry keys, native conversation IDs and messages from other local workspaces.\
   This interface has the same trust boundary as the app connection.
3. The engine records local and incoming messages when the inbox accepts them.\
   It records outgoing peer mail on receipt of delivery confirmation.\
   The engine keeps at most 256 recent deliveries in memory across all workspaces.\
   This history survives acknowledgment and run exit, and ends with the engine.\
   It MUST NOT be part of workspace backups.
4. A read arms one `mail.changed` event on the app connection.\
   A registration change, a peer roster change or a delivery invalidates the snapshot.\
   The event contains no mail data.\
   The open view reads the next snapshot after a change or reconnection without polling.

### Settings

1. The settings come from three layers: the app, the workspace, and the project ([Decisions](core-values.md#decisions)).\
   A setting of a lower layer takes the place of the same setting of a layer above it: the project over the workspace, and the workspace over the app.
2. The app core keeps the app settings in `settings.json` in the config folder of the app, on each computer, and the web UI reads and changes them through it.\
   A file that is missing or that the app cannot read gives the defaults.
3. The workspace file keeps the workspace settings in its `settings` ([Workspace](#workspace)).
4. A project keeps its settings in `.vvorkflow/settings.json` in the folder of each worktree, which goes into its repository, as `.vscode/settings.json` of VS Code does.\
   The file is there only when the project has a setting.\
   The web UI reads and writes it with `file.read` and `file.write`.
5. The Settings tab is a tab of the editor area, which `mod+,` and the Settings button of the activity bar open.\
   The tab groups settings by category and lets the user [search across categories](conventions/design.md#settings).\
   Each setting has a name, a description, and controls for the layers that it supports.
6. Each setting allows these layers, and has this default:

   | Setting                             | Layers                  | Default                                                                           |
   | ----------------------------------- | ----------------------- | --------------------------------------------------------------------------------- |
   | Color theme: System, Light, or Dark | App                     | System                                                                            |
   | File associations                   | App                     | Built-in language detection                                                       |
   | Stop the local engine when idle     | App                     | Off                                                                               |
   | Screen reader mode of the terminals | App                     | Off                                                                               |
   | Terminal profile                    | App, workspace, project | The default profile of the engine ([Profiles](#profiles))                         |
   | External terminal                   | App                     | The default app of the operating system ([External terminal](#external-terminal)) |
   | Git worktrees                       | App                     | `.worktrees` in the projects root, with no saved approvals                         |
   | Keyboard shortcuts                  | App                     | Built-in shortcuts for the platform                                               |

   A change applies at once, and stays after a new start.

7. Unless the user selects a profile when opening a terminal, the app checks the project of the folder, the current workspace, and the app in that order.\
   The terminal uses the first profile that the engine has, or the default profile of the engine if none is available.

Status: the app settings are done (M7), and the workspace and the project layers (M9), in `apps/desktop/src/pages/workbench/api/settings-layers.ts`.\
The workspace layer has a control only for a workspace file; a workspace of one project has no workspace settings.\
The project layer of a project is its file in the worktree that the window works on.

### External terminal

1. Open in external terminal opens a folder of the local engine in a terminal app of the computer, as in VS Code.\
   The command palette opens the folder of a new terminal: the current worktree of the first project of the current workspace, or the projects root.\
   The menu of a worktree or a folder of the Explorer opens that folder.
2. Only the local engine has this action: a folder of a remote engine is on another computer.
3. Each platform supplies the installed apps and a launch command to the app core.
   - macOS: the apps that Launch Services names to run a program (`public.unix-executable` in the shell role), and its default one, which the user picks, for example with the default terminal setting of iTerm2.
     The app gets the folder as `open -b <bundle id> <folder>` gives it.
   - Linux: the desktop files of the category `TerminalEmulator` in the data folders of the XDG Base Directory Specification.
     The default app is the one that `x-terminal-emulator` leads to, where the system has that alternative.
     The app starts with the folder as its working folder.
   - Windows: the default opens a new console of the command interpreter.\
     The user can also select Windows Terminal or a shell installed on the local computer.\
     The desktop uses local discovery even when the engine is remote.
4. The setting of the external terminal names one of those apps.\
   With no setting, or with an app that the computer does not have, the action uses the default app.\
   With no default app, the action fails, and tells the user to pick an app (`failedPrecondition`).
5. The app core starts the app with the folder as one argument, never through a shell.\
   It refuses a path that is not a folder (`invalidArgument`).

### Browser panel

The browser panel is a child webview of Tauri 2 multiwebview, with the `unstable` feature of the `tauri` crate ([Decisions](core-values.md#decisions)).

1. A browser tab is a tab of the editor area, which the command New browser tab opens.\
   It has an address bar, with the address, Back, Forward, and Reload, and under it the page: a child webview of the window, which the app core places over the area of the tab.
2. A webview stays over the web UI, so the app core hides the page while its tab does not show, and while a dialog or a menu of the window is open.
3. The address is a URL with `http` or `https`.\
   A text with no scheme gets `http` for `localhost`, `127.0.0.1`, and `[::1]`, and `https` for each other host.\
   The app core refuses each other scheme, also for a navigation in the page, because the system gives another scheme to another app.
4. The page gets no permission of the app: each capability names only the webview `main` of the web UI, and not the window, whose capabilities each webview in it would get.\
   The scheme `vvfile` answers only the webview `main`, so a page cannot read a file of a worktree.
5. The app core tells the web UI each new address of a page, and the address bar shows it.\
   The close of a tab closes its page.

Status: the search (`crates/vvorkflow-engine/src/search.rs`, `apps/desktop/src/pages/workbench/ui/search/`) the command palette (`apps/desktop/src/pages/workbench/ui/command-palette/`), the settings (`apps/desktop/src-tauri/src/settings.rs`, `apps/desktop/src/pages/workbench/ui/settings/`), and the browser panel (`apps/desktop/src-tauri/src/browser.rs`, `apps/desktop/src/pages/workbench/ui/browser/`) are done (M7).\
The `app` and `app-windows` jobs of CI check on Linux and Windows that a page of the browser panel has the size of the area of its tab, and hides while the command palette is open; on Linux, Tauri 2.13 places the pages at their bounds.\
On macOS, the `app-macos` job opens a page of the browser panel at known bounds with the app core built with a page of the check: the page has the size of its bounds, screen captures show it at its place in the window, and it hides and shows again.

## Memory limits

Each part keeps its memory in a limit.\
The defaults are proposals.\
A setting changes each one.

| Part                | Rule                                                                                                                                                                                                                      | Default                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| Engine process      | The local engine stops after the last client leaves and the last terminal ends. Remote access disables idle shutdown.                                                                                                        | 5 minutes or immediately                          |
| Requests            | At most 32 clients; at most 8 requests of all clients run at a time; at most 16 open requests on each connection; a message to the engine has at most 1 MiB, and from M5 at most 32 MiB.                                  | -                                  |
| Text files          | The engine reads and writes the text of a file up to a limit.                                                                                                                                                             | 4 MiB                              |
| Sessions            | The engine keeps a limited number of sessions.                                                                                                                                                                            | 64 sessions                        |
| Session screen      | The engine keeps the screen and the scrollback of each session. Its title, and the part of an escape sequence that is not complete, have a limit too.                                                                     | 5,000 lines; 1,024 bytes; 4 KiB    |
| Screen frame        | The engine leaves the oldest lines of the scrollback out of a screen frame that would be larger than the limit. A cell keeps a limited number of bytes of text.                                                           | 32 MiB; 32 bytes                   |
| Engine output       | The engine sends output only for attached sessions. Each client has an output queue for each session, with a limit. When the queue is full, the engine discards the queued output and sends the current screen again.     | 1 MiB                              |
| Session input       | The input of a session waits in a queue with a limit. The engine refuses a write to a full queue.                                                                                                                         | 1 MiB                              |
| App terminal output | The app core stops to read the connection when the bytes that the terminal of the web UI did not take yet reach the limit. One frame can go above it.                                                                     | 1 MiB                              |
| App terminals       | The web UI drops the terminal of a hidden tab after a time, and gets the screen again from the engine when the tab shows.                                                                                                 | 5 minutes                          |
| Media and previews  | The engine reads a large file in ranges, not all at once. The app core keeps a whole file in memory only for a request with no range. A hidden media tab stops playback and decoding.                                     | 1 MiB ranges; 64 MiB               |
| Explorer            | The web UI reads only the open folders, and drops the folders that it does not use. A large folder scrolls virtually.                                                                                                     | 5 minutes                          |
| File watch          | The engine watches only the worktrees that a connection watches, not the ignored folders, and sends the changes in batches. A connection has at most one event that waits for a worktree, with a limited number of paths. | 100 ms; 256 paths                  |
| Git status          | The web UI reads the status again after the last batch of changes. An ignored folder is one line.                                                                                                                         | 300 ms                             |
| Search              | The engine reads only text files up to a size, and stops after a number of matches or of files.                                                                                                                           | 1 MiB; 2,000 matches; 20,000 files |

## Security

| Subject       | Rule                                                                                                                                                                                                                                                                                                                                                                                                                  | Status                   |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| Access        | Remote access is off by default. Direct connections use mutual TLS and per-device permissions. The optional loopback listener uses a token for the app and a separate key for mail. The owner controls network exposure. | Testing (M31) |
| Paths         | A request can reach only the folders that the user opened, and the worktrees of their repositories. The engine reads the folders through directory handles, and runs git only with the git directory that it found when the folder opened. It also reads and writes the workspace files that the user opens, and the state of the workspaces in `.vvorkflow/state/` in the projects root ([Workspaces](#workspaces)). | Done (M9)                |
| Projects root | The engine also lists the [projects root](#projects-root) and makes new projects in it, through a directory handle. A remote client can open only the projects in it.                                                                                                                                                                                                                                                 | Done                     |
| Installs      | The app does not run installs for the user.                                                                                                                                                                                                                                                                                                                                                                           | Done                     |
| Commands      | The app types a command in the terminal, and the user presses Enter. A session has no command of its own: its program is the shell of the user.                                                                                                                                                                                                                                                                       | Done for the engine (M4) |
| Previews      | The Markdown preview removes HTML and scripts from the document. It blocks remote images by default, and the user can allow them for each document. A link opens outside the app only with `http`, `https`, or `mailto`, and the app core checks it again.                                                                                                                                                            | Done                     |
| Files         | A request reads and writes only in the open worktrees, through their handles, and never in a `.git` folder; a write also refuses a file with a second name. A write needs the version that the client read. A delete goes to the trash. A file from the file scheme of the app core is only an image or media, and never a document.                                                                                  | Done                     |
| Sessions      | A session runs as the OS user of the engine. Local owner access, a loopback token or a direct grant for `terminal` gives a shell as that user. The projects root limits file requests and the starting directory of a session. The OS controls shell commands. | Done (M4) |
| Updates       | The app installs only an update that comes over HTTPS from GitHub Releases, and whose signature the public key in the app verifies. Without that key, the app does not check for updates ([`release.md`](conventions/release.md)).                                                                                                                                                                                    | Done (M8)                |

## File navigation, search and source control

- Quick Open MUST list files of the current workspace on `mod+P`.
  It MUST filter by file name or relative path and show the worktree for ambiguous names.
  The command palette keeps `mod+Shift+P`.
- Search MUST accept include and exclude globs, a folder scope, an option to search ignored files and multiline queries.
  Replace All MUST require confirmation and check the version of each file.
  It MUST leave unsaved edits and changed files alone and report partial results.
- Source Control MUST separate staged and unstaged files per worktree.
  The user can stage, unstage, inspect changes and commit the index.
  Source Control MUST NOT create or switch branches.
  The editor MUST show the author, date, commit and branch context of the current line on cursor, document and Git changes.
  A commit records no original branch.
  The UI MUST identify the current branch separately from branches that contain the commit.

### Integrated Git review

Source Control MUST be the single activity for changes, commits and history.
It MUST use the same selected worktree for each section.
The reference workflows are [VS Code change review](https://code.visualstudio.com/docs/sourcecontrol/staging-commits)
and [GitLens history navigation](https://help.gitkraken.com/gitlens/gitlens-start-here/).

- Selecting a change MUST open a comparison in the editor.
  Staged changes compare HEAD with the index.
  Other changes compare the index with the saved working file.
  Opening the editable file is a separate action.
- The user SHOULD be able to follow a line annotation to a commit, inspect its files and compare each file with its previous revision.
  The interface MUST distinguish the current branch from the branches that contain a commit.
- Looking at a change, changing the selection and refreshing a view MUST NOT stage, discard, commit or transmit changes.
  A command that discards edits MUST require explicit confirmation.

## Roadmap

| Step                   | Scope                                                                                                                                                         | Status  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| M1 Shell               | The design tokens, the window shell, accessibility, the tabs and the menus, and the icon.                                                                     | Done    |
| M2 Engine base         | The protocol, the roots, the folders, git, and the Explorer on real folders.                                                                                  | Done    |
| M3 Engine process      | The protocol envelope with the version check, the projects root and the project list, the engine as a daemon, and the local socket.                           | Done    |
| M4 Terminals           | The sessions of the engine: the pseudo-terminal, the screen state, attach and detach, and the terminal tabs on real sessions.                                 | Done    |
| M5 Editor and viewers  | Open, edit, and save files, the diff, the Markdown preview, the media viewer, the file watch, and the Explorer menus.                                         | Done    |
| M6 Remote              | The headless install of `vvorkflow-server`, WebSocket, the token, and the connection manager.                                                                 | Done    |
| M7 Tools               | Search, the command palette, the settings, and the browser panel.                                                                                             | Done    |
| M8 Release             | Signing, updates, the packages of each platform, and the checks on macOS and Windows.                                                                         | Done    |
| M9 Workspaces          | The workspaces with their tabs and their settings, the project settings, and the engines of two versions at the same time, so that an update ends no session. | Done    |
| M10 Explorer actions   | [Open a file in its default app and show a file or folder in the system file manager](#external-apps-and-file-managers).                                      | Done    |
| M11 Workspace lifetime | [Workspace backups](#workspace-backups), draft recovery, tab layout, isolated search and terminal sessions across workspace changes.                          | Done    |
| M12 Markdown and keys  | Live Markdown preview, split view, code block colors and configurable shortcuts.                                                                              | Done    |
| M13 Editor languages   | Language detection, manual selection and file associations.                                                                                                   | Done    |
| M14 PDF                | Read PDF files in a tab with navigation, zoom and text search.                                                                                                | Done    |
| M15 Office             | View presentations, documents and spreadsheets in read-only tabs.                                                                                             | Done    |
| M16 Quick Open         | Find and open a file by name or path in the current workspace.                                                                                                | Done    |
| M17 Advanced search    | Filter files, search across lines and replace confirmed matches.                                                                                              | Done    |
| M18 Source Control     | Review changes and history, stage, unstage and commit. Show the current branch and line attribution.                                                          | Done    |
| M19 Git review         | Open working and staged diffs in editor tabs and browse recent commits in Source Control.                                                                     | Done    |
| M20 Partial staging    | Stage or unstage selected lines and hunks and inspect changes from the editor gutter.                                                                         | Done    |
| M21 Line history       | Navigate from inline blame to commit details, line history and file revisions.                                                                                | Done    |
| M22 Commit graph       | Explore branches, merges, commit details and comparisons across revisions.                                                                                    | Done    |
| M23 Git operations     | Use external Git tools to manage branches, create or remove worktrees, fetch, pull, push, sync, and manage remotes, stashes and tags.                         | External |
| M24 Linked worktrees   | Detect linked checkouts, group approved paths in Explorer and keep nested checkouts separate in Search and file watches.                                      | Done    |
| M25 Workspace mail     | Deliver messages between active Claude Code, Codex and Antigravity runs in one workspace on one engine.                                                       | Done    |
| M26 Settings layout    | Group settings by category, search across categories and show which terminal profile each layer inherits.                                                     | Done    |
| M27 Agents tab         | Find Claude Code, Codex and Antigravity on the active engine and configure their executable paths and start commands.                                         | Done    |
| M28 Agent files        | Find and edit agent instructions and configuration files in the active workspace.                                                                             | Done    |
| M29 Agent plugins      | Register ordinary terminal launches with workspace mail through plugins, a shared skill and the CLI.                                                          | Testing |
| M30 Cross-engine mail  | Discover registered runs on trusted engines and exchange mail across workspaces, including macOS and Windows.                                                | Testing |
| M31 Direct access      | [Connect directly](#direct-remote-access-m31) over WSS with device authentication and permissions on an owner-managed network.                              | Testing |
| M32 Agent usage        | Show the remaining allowance and the next reset for each supported agent in the Agents tab.                                                               | Planned |

### Agent usage (M32)

- The Agents tab SHOULD show the remaining allowance and the next local reset time for each available window.\
  Identify the engine and account scope without exposing credentials.\
  Keep token counts and cost in details when the provider supplies them.
- Prefer supported sources on the active engine.\
  Check Codex `account/rateLimits/read` and `account/rateLimits/updated`, [Claude Code status line data](https://code.claude.com/docs/en/statusline) and [Antigravity quota output](https://antigravity.google/docs/cli/commands/usage/).\
  Preserve the user's status line and settings.
- Refresh on provider events, when the view opens or on explicit refresh.\
  Do not poll in the background, start a paid turn or infer a limit from a token count.\
  Show the last update time and distinguish unavailable or stale data from a zero balance.

### Settings and agent requirements

Version 0.9.0 includes M26 through M28.\
M29 and M30 have automated CLI and engine tests.\
On macOS with engine 0.9.0, Claude Code registered at startup and Antigravity registered after the first prompt.\
With mail plugin 1.1.1, Codex 0.177.4 registered after the first prompt with `--no-daemon`.\
The default Codex launch did not register on the same computer.\
The three registrations ended when the respective programs exited.\
Two simultaneous Codex terminals on macOS registered separate runs with a local test model.
Both `resume --last` and `resume <thread-id>` continued the same conversation with `--no-daemon`.
Registration with the shared Codex daemon remains open.\
Test sessions exchanged mail between macOS and Windows.
Automatic registration in a native Windows Codex session still needs verification.\
Version 0.8.0 includes [workspace mail](#workspace-mail) through the CLI (M25).\
It does not include the Agents tab.

- **M26** The [Settings tab](#settings) MUST support category selection and search in both wide and narrow layouts.\
  Filtering MUST preserve unfinished input.\
  Each workspace or project that inherits a terminal profile MUST show the profile and its source.
- **M27** The Agents tab in the activity bar MUST show which supported programs the active engine can find.\
  The user MUST be able to inspect and change the executable path, start command and arguments for each program.\
  Opening the tab MUST NOT start an agent.
- **M28** The user MUST be able to see the project and path of each agent file, including `CLAUDE.md` and `AGENTS.md`.\
  Selecting a project file MUST open it in the existing editor with the usual save and draft recovery rules.
- **M29** After plugin setup, a normal launch of `claude`, `codex` or `agy` in a workspace terminal MUST register a distinct run without an MCP server.\
  The plugin MUST use the engine CLI for mail and the agent's hooks or monitor for events.\
  The plugin and the CLI launcher MUST use one copy of the [mail skill](../plugins/vvorkflow-mail/skills/vvorkflow-mail/SKILL.md).\
  A catalog MUST reference this source. It MUST NOT install another copy alongside the plugin.\
  Ending the run or its terminal MUST remove the registration.\
  Launch from the Agents tab is optional.\
  The existing `msg run` command MUST remain available.
- **M30** The engine MUST automatically register active mail listeners on [trusted engines](#mail-between-engines) without a workspace invitation.\
  For example, an agent in a macOS workspace can send mail to a Windows workspace on a registered engine for testing.\
  Matching workspace names, paths or Git remotes MUST NOT grant access.\
  Removing a saved engine MUST prevent further deliveries through that connection.\
  Delivery MUST preserve run IDs, retry keys, acknowledgments and event notifications.\
  A retry MUST NOT redirect a message to a replacement run.\
  The [Mail view](#mail-view) MUST let the owner inspect current registrations and recent deliveries without consuming an agent's mail.

The Agents tab does not include enable switches, session management or task coordination.\
The [terminal session](#terminal-sessions) determines how long an agent can run.

### Editor and viewer requirements

- **M12** The Markdown preview MUST use the available width with small side margins.\
  Ctrl+Shift+V MUST switch between the source and its preview without saving the file or losing edits.\
  The user MAY open the preview beside the source.\
  The preview MUST follow unsaved edits, highlight recognized fenced code and preserve the existing link and image policy.\
  Settings MUST support changing and resetting keyboard shortcuts and report conflicts.
- **M13** The editor and diff MUST detect languages by filename or extension.\
  A user choice in the status bar MUST override the association in Settings, which overrides automatic detection.\
  The user MUST be able to return to automatic detection or select plain text.
- **M14** The PDF viewer MUST show the current page and page count and support previous, next, go to page, zoom and text search.
- **M15** The app MUST provide read-only previews of PowerPoint, Word and Excel files.\
  The viewer MUST keep the original unchanged and MUST NOT send documents to an online conversion service.\
  It MUST explain any missing local dependency or unsupported file.
- The workspace MUST restore language overrides and the page, scroll position and zoom of an open viewer where applicable.

In a Markdown tab, Ctrl+Shift+V opens the preview and returns to the source from the preview.\
The file tab menu also has **Preview to the side**.\
In Settings, select a command in **Keyboard shortcuts**, focus the shortcut field and press the keys.\
The app keeps the overrides in `settings.json`.\
The editor, terminal and system shortcuts keep their own bindings.

The desktop app reads a document through the engine in ranges of one revision.
It limits the document to 64 MiB.
The PDF viewer renders one page at a time.
Search checks the text of each page.
It cannot read text from a scanned image without a text layer.

For PPT, PPTX, DOC, DOCX, XLS and XLSX, the user selects **Preview with LibreOffice**.
Only this command or an explicit retry MAY start the local converter.
Restoring a workspace or receiving a file change MUST NOT start it.
The desktop app gives LibreOffice a temporary copy and a separate profile with macros disabled.
It removes the copy, the profile and the PDF after it reads the result.
The viewer restores its page, zoom and scroll position when the user requests the preview again.
LibreOffice can lay out a document differently if a font is missing.
Password-protected files are unsupported.
