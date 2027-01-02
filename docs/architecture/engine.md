# Engine lifetime

[Architecture](../architecture.md) / [Roadmap](../roadmap.md)

## Engine process

1. The binary `vvorkflow-server` is the engine process.\
   At start it checks the [projects root](workspaces.md#projects-root).\
   When the root is not correct, it writes the message to stderr, and stops with exit code 1.
2. On Linux and macOS, its folder is the first of these where the canonical path of the socket has at most 100 bytes:\
   `$XDG_RUNTIME_DIR/vvorkflow`, `vvorkflow-<uid>` in the temporary folder, and `/tmp/vvorkflow-<uid>`.\
   On Windows, it is `%LOCALAPPDATA%\vvorkflow`.
3. On Linux and macOS, the engine makes the folder with mode 0700.\
   It refuses a folder that is a symbolic link, that another user owns, or that other users can open.\
   It also refuses a folder above it that a user other than this user and root owns, or that other users can write without the sticky bit.\
   If a folder fails these checks, use a new private folder under a safe parent.\
   For example, run `mkdir -m 700 "$HOME/.vvorkflow-run" && export XDG_RUNTIME_DIR="$HOME/.vvorkflow-run"` and start the app and its engine from that shell.\
   Keep the same runtime directory for all processes of this instance.\
   Each operation on the endpoint does these checks again on the canonical path, from `/` down, and does not follow a link.\
   A folder that passes cannot change under the next one, because no other user can rename an entry in it.\
   So no other user can replace the folder or lead an operation to another folder.
4. The folder holds the files of each engine, with the version of its `vvorkflow-server` in their names, such as `engine-<version>.lock`, `engine-<version>.log`, `engine-<version>.status` ([Engine status](#engine-status)), and the socket `engine-<version>.sock` ([Engine versions](#engine-versions)), and `engine.turn` of the apps.\
   A client does the same checks of the folder before it connects.\
   Each side refuses the other side when it runs as another user (the peer credentials of the socket).
5. On Windows, the folder is in the profile of the user, which other users cannot open.\
   The engine makes a named pipe with a random name, and writes the name and its process id to `engine-<version>.pipe` in the folder.\
   The pipe lets only its owner and the system open it, and it refuses remote clients.\
   A client reads that file, and refuses a pipe whose server is not that process, or does not run as this user.\
   The engine keeps 4 free instances of the pipe, so that a client connects at once, also while the engine is busy and does not accept.\
   The engine replaces each instance that a client takes.\
   When other clients took each free instance, a client waits for the next one for at most 10 seconds, as long as an engine has to answer `hello`.\
   So a client on a busy computer, such as a loaded CI runner, does not fail while the engine runs late.
6. Only one engine of each version listens on an endpoint.\
   The engine locks `engine-<version>.lock`, then removes a socket that an old engine of its version left, and then listens.
7. The engine serves at most 32 clients, and apart from them at most 128 mail connections: the hooks and commands of agents, two for each agent that runs, and the mail links of other engines ([Mail](mail.md)).\
   So the lasting mail connections of many agents never take the place of a workbench or of the vv CLI.\
   The handshake of a connection after the limit of its path gets the HTTP status 503 with the reason, `Too many clients.` or `Too many mail connections.`\
   At most 32 local connections wait for their handshake, and apart from them at most 8 network connections, of the remote and the direct listeners ([Remote access](peers.md#remote-access)); the engine closes a connection after the places of its kind at once.\
   So network peers that prove nothing never keep out the local app, the vv CLI or the hooks of the agents.\
   A network connection takes a place of a client only after its handshake proves its identity: the token of a remote client, or the certificate of a paired device.\
   A mail link of another engine takes a mail place only after it proves the mail key, in the same deadline ([Mail](mail.md)).\
   A client has 10 seconds from its accept to `hello`, one deadline for the TLS handshake of a direct peer, the WebSocket handshake and `hello`.\
   The engine reads a message of at most 1 MiB, and from M5 of at most 32 MiB.\
   It runs each request on a blocking thread, at most 8 requests of all clients at a time, and reads the next message also while a request waits.\
   It keeps 8 more blocking threads for its own work, such as a mail registration, so that the requests of the clients never take all of them.\
   The requests of a terminal session that keep their order are the exception: the engine does them on the connection, and they never wait.\
   A client that takes no byte for 30 seconds loses its connection; a large frame that moves is not a reason.\
   A network client that sends no byte for 22.5 seconds gets a WebSocket ping, which a live client answers, and after 45 seconds with no byte it loses its connection.\
   A laptop that sleeps or a phone that changes its network leaves no error on the socket, so without this the connection would keep its place, its watches and the answers to the queries of the terminals.\
   A mail link of another engine that takes pings has the same rule, after the WebSocket ping, measured in frames ([Mail](mail.md)).\
   When a connection ends, its queued requests end too, and a request on a blocking thread keeps its place until it finishes.
8. The engine stops when a client sends `shutdown`, or, outside the [service primary](#linux-user-service), when no client is connected for a time ([Memory limits](limits.md#memory-limits)).
9. The desktop app finds `vvorkflow-server` next to its own executable: the engine of its own version.\
   It connects to the endpoint of that version, and when no engine answers, it starts one, detached ([Child processes](#child-processes)), with stderr in `engine-<version>.log`.\
   When the engine stops before it listens, the app shows the last line of that log.\
   When the engine does not listen in 10 seconds, the app stops that process.\
   The app does not stop an engine of another version: it uses the sessions of that engine ([Engine versions](#engine-versions)).\
   Only one app at a time starts an engine: the app locks `engine.turn`, and says `hello` again before it does so.\
   Thus an app does not start a second engine of its version a moment after another app.\
   An engine has 10 seconds to answer `hello`; after them the app shows an error, and the next request tries again.\
   Each window has its own connection to its active engine and sends each request of the web UI on it with a new `id`.\
   It keeps at most 16 requests open, and apart from them 16 ordered requests of the terminal sessions; a further request waits.\
   When the engine sends a text that is not an answer and not an event, the app ends the connection, and each open request gets an error.\
   When the engine stops, the next request opens a new connection, and starts an engine when none listens.
10. The engine keeps the same projects root until it stops.\
    To use another root, set `VVORKFLOW_ROOT` and start the app after the engine stops ([Engine stop with sessions](terminals.md#engine-stop-with-sessions)).

Status: done (M3), and the names with the version (M9).

### Desktop base engine

The desktop app starts a local workbench connection to the engine of its version while it prepares the first window.\
This base connection takes one client place, even when every window uses a remote engine.\
Each window keeps its own stream, acknowledgments and workspace claims.\
Switching the active engine or reloading a page MUST leave the base connection open.\
Closing the last window releases it, including when the app stays in the tray.\
A running session keeps the engine and its [display values](protocol.md#desktop-display-values) alive.

The app retries an unexpected loss after 500 ms and doubles the delay after each failure up to 10 seconds.\
A stop from the tray suspends recovery until a window asks for local work again.\
On confirmed transfer of the primary role, the earlier engine drops its display values and sends `engine.retired` to local workbenches.\
It ends each connection of another device, remote or direct, with the close code 1012 (service restart), so that its app core connects again to the new primary, which serves its files and forwards the sessions of the earlier engine ([Engine versions](#engine-versions), rule 3).\
A transfer that is not confirmed keeps these connections.\
The earlier app MUST stop launching its engine and show a request to relaunch.\
Settings remain available and the rules for sessions of earlier engines still apply.\
A transfer that rolls back keeps the earlier display values.

### Engine versions

```text
local workbench ─────► primary engine ◄───── paired workbench
                             ├────► earlier engine A, existing sessions
                             └────► earlier engine B, existing sessions
```

1. An update of the app MUST preserve running terminal sessions ([Decisions](../core-values.md#decisions)).\
   The newest compatible desktop engine is the primary for its settings file, projects root and build type.\
   A private file lock gives one engine at a time the right to listen and start sessions.\
   A later release uses the local `/access/v1` connection to ask the current primary to release the listener and the lock.\
   It asks all earlier engines at the same time, and waits at most four seconds for the first release.\
   Only the current primary releases, so an earlier engine that does not answer cannot use up that time.\
   The previous owner stops accepting new connections and cancels pairing.\
   It removes each unconfirmed pairing grant before it releases the lock ([Desktop access and pairing](peers.md#desktop-access-and-pairing)).\
   It keeps its sessions and the permission checks on existing connections until the transfer is confirmed ([Desktop base engine](#desktop-base-engine)).\
   The new owner takes the lock and opens the saved address before it confirms the handover.\
   If the address does not open, the new owner keeps the lock and its local work, and confirms the handover.\
   The connection manager shows the problem, and the new owner retries a busy or unavailable address as [Desktop access and pairing](peers.md#desktop-access-and-pairing) describes, also while the previous owner still frees the port as it drains.\
   If the connection closes before confirmation, the previous owner tries to take the lock and restore the listener.\
   The previous owner waits at most four seconds for confirmation.\
   An engine that can take live mail includes `mail_handover: 1` in its local request.\
   The previous owner MUST verify the handover proof before it freezes mail or sends a snapshot.\
   It sends `mailbox.handover.v1` and the session host tokens in two frames in place of the legacy Boolean reply.\
   The new owner accepts either reply within the same four seconds.\
   After confirmation it waits at most one second for the old owner to release its mail markers.\
   If the new owner cannot take the lock, it refuses the transfer.\
   The previous owner resumes mail only if it has the lock again.\
   The new engine publishes the profile pointer and restores the mailboxes before it serves the waiting clients.\
   See [Workspace messages](mail.md#workspace-messages) for the state that moves and how each registration owner reconnects.\
   A handover MUST NOT write the connection preference.\
   A standalone engine or an explicit listener under operator control does not participate.\
   Each desktop engine starts with an empty [display store](protocol.md#desktop-display-values) and a new epoch.\
   A workbench that disconnects leaves the store in that process.\
   A handover transfers no display values.\
   The previous engine stops serving the store when it releases the primary lock.\
   If it takes the lock back on rollback, it can serve its own values again.
2. The version in the names of an engine is the version of its release, which release-please writes to the configuration of Tauri; the build script of `vvorkflow-server` reads it, so the engine and the app core of one release have the same version.\
   The build checks this release against SemVer.\
   `vvorkflow-server --version` prints it and `hello` returns it in the optional `engineVersion` field.\
   The connection manager shows the release of the active engine if available.\
   Protocol compatibility still depends on the separate protocol number.\
   A debug build adds `-d<protocol>` to the endpoint name so that it can coexist with an installed release of the same version.\
   An engine from before this rule uses `engine.lock`, `engine.sock`, and `engine.pipe`, with protocol 4 or earlier, and the app finds it as it finds the engines of the other versions.
3. A local workbench uses `/workbench/v1`.\
   An authenticated device uses the existing direct workbench path.\
   The primary MUST check the device grant before it lists or forwards sessions.\
   On a session list the primary finds earlier endpoints in its private runtime folder.\
   It connects to each process directly on the local path `/`, which returns only the sessions of that process.\
   It tries the current protocol first and then each earlier protocol down to 4, on a new connection each time.\
   It skips engines with no common protocol.\
   An engine that identifies a different profile MUST NOT receive a request for a session.\
   A release that cannot identify its profile can supply sessions only to a local workbench.
4. The primary starts all new sessions and handles files, workspaces and the mail links.\
   To an earlier engine it sends only session operations and non-forced shutdown requests.\
   A session stays on the engine that started it.
5. The last `session.ended` event triggers a non-forced shutdown check.\
   The earlier engine refuses if a session is still running.\
   After a refusal the router requests the live sessions once to watch their ends.\
   An engine that has handed over the listener can also retire after its last session ends with no workbench open.\
   A legacy engine that still owns the configured address keeps it while its sessions run.\
   Before a retry the primary can request a non-forced shutdown of a desktop-managed earlier release on the same address and projects root.\
   An explicit change of the connection settings first asks such a release to stop listening, and then opens the selected address.\
   If the change fails, the primary asks the release to listen on its address again, so a failed change removes no listener.
6. The session requests keep their shape from protocol 4: `session.list`, `session.attach`, `session.detach`, `session.write`, `session.resize`, and `session.kill`, with their params and their results, the binary frames, and the events `session.resized` and `session.ended`.\
   A later protocol MAY add a request or an optional field, and MUST NOT change or remove one, so that an app can use the sessions of an engine of an earlier version.\
   The `updates` job of CI does each of these requests on the engines of released versions, so a change that breaks this rule fails there.
7. Each workbench sees one engine.
   - `session.list` answers the sessions of all engines: those of the engines of earlier versions first, and then those of its own engine, each in the order of its start.
   - In that list, the primary gives each session of an earlier engine the optional `engineVersion`: the version in the names of that engine (rule 2), in place of a value that the engine sent.\
     A session of the primary has no `engineVersion`, and neither has a session of an engine from before the names with a version.\
     An earlier engine does not change for this, so the sessions of a release from before this rule also get it.\
     The workbench shows this version while the tab of the session is active ([Workspaces view](workbench.md#workspaces-view), rule 11).
   - A request that names a session goes to the engine of that session.\
     The primary checks its own sessions first and refreshes the list for an unknown session.\
     The primary handles methods that an earlier protocol does not have.\
     The primary does not send `session.hide` (protocol 14) to an earlier engine, and answers `notFound`, so that the session of an earlier engine sends its output to the terminal as before.\
     The primary does not send `session.clear` (protocol 18) to an earlier engine that took an earlier protocol at `hello`, and answers `failedPrecondition`, so that the web UI clears only its view ([Clear terminal](terminals.md#clear-terminal)).\
     For `session.stageImage` and `session.finishImage`, the primary requires protocol 23 or later on the engine of the session.\
     It answers `failedPrecondition` for an earlier protocol so that the user can start a new terminal.
   - The requests of a workbench for the earlier engines, and the part of `session.list` that asks them, go through one queue in the order that the workbench sent them.\
     The primary MUST NOT wait for an earlier engine before it reads the next request of the workbench.\
     So a slow earlier engine holds only the requests for its own sessions, and the input, the other requests and the events of the workbench go on.\
     The queue holds at most 32 requests, the limit of open requests of a connection and the places of the ordered requests of the sessions ([Protocol](protocol.md#protocol), rule 8), and the primary closes a connection that sends more.
   - `session.create` and each request that names no session go to its own engine.
   - The frames and the events of all its connections go to the one channel of the web UI, each in the order of its connection.\
     The limit of 1 MiB of the channel ([Protocol](protocol.md#protocol), rule 12) applies to the bytes of all its connections together, because the web UI tells the bytes that it took and not their connection.
   - When its connection to an earlier engine ends, the primary sends `session.detached` with the sessions of that engine, and not `connection.closed`, because the connection of the workbench stays; the web UI attaches only those terminals again ([Protocol](protocol.md#protocol), rule 13).\
     The next request for one of those sessions opens a new connection to that engine.\
     The connection to an engine with no session closes with no such event, because no terminal of the web UI is on it.\
     An earlier engine that does not answer a request in 10 seconds loses its connection in the same way, so that the web UI attaches its terminals again.
   - When two engines have a session with the same id, the primary shows only its own session.
8. A workbench connects to one engine on a remote computer.\
   The app does not start, stop, or replace that remote engine ([Connection manager](peers.md#connection-manager), rule 5).
9. Windows lets no installer write over a program that runs, but lets it rename one.\
   The Windows updater checks write access to the desktop executable for up to 15 seconds before moving the engine.\
   If the file stays locked, the updater reports the file and the Windows error and leaves both programs in place.\
   The installer moves `vvorkflow-server.exe`, `conpty.dll` and `OpenConsole.exe` aside before it writes their replacements (`apps/desktop/src-tauri/windows/installer-hooks.nsh`).\
   Each file gets a separate name of the form `vvorkflow-server.<n>.old`.\
   At startup the app deletes the files that are no longer in use.\
   The uninstaller also deletes each file that it can.

The handover and routing tests in `crates/vvorkflow-server/tests/managed_access.rs` use three release endpoints, a paired device and real shells.\
`crates/vvorkflow-server/tests/router.rs` checks the router with the engines of two versions in the test process, also on Windows, and the `engineVersion` of their sessions.\
CI checks the router with the engine of the last release whose endpoint differs from that of the commit as a real process, from its Linux package (`crates/vvorkflow-server/tests/earlier_release.rs`); on this Mac, the engine of v0.3.0 passed the same test.\
The `updates` job of CI checks the desktop handover with released engines as real processes on Linux and Windows (`crates/vvorkflow-server/tests/update_sessions.rs`).\
The engines of v0.9.0, v0.16.0 and the last release each keep a terminal, and then the engine of the commit takes over.\
Each terminal takes input, also Korean text, a paste of two lines, a new size, a clear, a second window, a new start of the app, and a close.\
An operation that a release does not know, such as an image paste, gets its fixed refusal, and the terminal goes on.\
The `app` job of CI checks it in the real apps on Linux: a terminal of the app of that release keeps its session, its tab, and its screen after the update to the app of the commit (`apps/desktop/e2e-app/app.test.ts`).

### Engine status

1. Each engine writes `engine-<version>.status` beside its lock: a JSON object with its release (`version`), whether it is the primary (`primary`, which is `false` for an earlier engine after a handover), and the count of its sessions whose shell did not end (`sessions`).\
   It writes the file at start, after a handover, and after each start and end of a session, but only when the status changes.\
   It writes the status to a file beside it, and then gives that file the name, so a reader never reads a part of a status.\
   It removes the file when it stops.\
   As soon as it holds its lock, it removes the file that an engine of its version left when it crashed, so that no reader takes that status for it.
2. A reader, such as the tray of the desktop app ([Tray](workbench.md#tray)), finds the engines that run through their locks, with no connection.\
   It takes a shared lock of `engine-<version>.lock`, and gives it back at once: an engine holds its lock while it runs, so a lock that the reader cannot take is an engine that runs.\
   So a status file that an engine left when it crashed counts for nothing.\
   An engine that starts at that moment tries its lock four times, 10 ms apart, before it stops as a second engine of its version, so the probe never stops it.
3. A connection keeps an engine from its idle stop ([Memory limits](limits.md#memory-limits)), so a reader MUST NOT keep a connection to an engine or poll it.\
   An engine of a release before the status files has only its lock: the reader knows its release from the names of its files.\
   The reader asks it for its sessions through one connection that ends at once, and only for an action of the user, such as Stop.
4. A reader MUST NOT start an engine.

Status: done, in `crates/vvorkflow-server/src/local_engines.rs` (`vvorkflow_server::local_engines`), with the test of the status file and the stop in `crates/vvorkflow-server/tests/server.rs`.

### Linux user service

1. The [service commands](../guides/linux-engine.md#run-the-engine-as-a-user-service) run under the login account.
   The shell and the systemd user manager MUST agree on the profile and runtime folders.\
   The first install writes the canonical projects root to `%E/vvorkflow/engine.env` with mode 0600.
   Later installs MUST preserve an existing file and report a different value.\
   The shared template in `%E/systemd/user` runs the binary in `%h/.local/lib/vvorkflow/%i`.
   A package uses an override for its instance that selects `/usr/lib/vvorkflow/%i`.\
   The unit clears the explicit listener variables and starts the engine with `--service --app-settings` and the desktop settings path.\
   The engine keeps its own files in the folder of that path, such as `listener.json`, `agent-launch.json` and `agent-commands.json` ([Limits](limits.md#agent-launches)), and reads no settings of the app in it.
   Exit 73 means another process holds the endpoint.
   Exit 78 means the launch settings need correction.
   Neither exit starts a restart loop.
2. Installation holds the update lock and atomically saves the phase of the switch in `%E/vvorkflow/service-switch.json` with mode 0600.
   A retry MUST check the release, executable digest and root before it uses a saved previous instance.
   It can repeat each step.\
   Start the new unit and check its executable, socket peer PID against the main PID, lock, primary profile, greeting, managed settings and saved listener.
   Enable the unit only when ready and repeat the checks before disabling the exact previous instance.
   Never stop it as part of the switch.\
   The [versioned packages](../conventions/release.md#linux-engine-packages) keep the previous executable available until its service exits.\
   If a check fails, inspect both units and the journal.
   The new engine might already own the profile.
   Correct the problem and run `service install` again.
3. The service primary stays up with remote access off and no clients.
   A newer desktop engine can take ownership.
   The service then keeps only its earlier sessions and retires after the last one ends.
   A clean exit leaves the unit inactive until the next start.\
   A normal uninstall requests a non-forced shutdown of this instance.
   The session gate MUST refuse it while a session starts or runs.
4. A service stop sends `SIGTERM` to the main process.
   The host drops its listeners and pending pairing, closes local session creation and hangs up only its own sessions.
   They share a single three-second deadline from the signal before the engine forces the remaining sessions to end.\
   The [mixed kill mode](https://www.freedesktop.org/software/systemd/man/latest/systemd.kill.html) and the ten-second stop timeout let systemd clean up the unit.
   A direct stop of the unit can therefore end active sessions.
5. After both readiness checks and the change of enabled units, `service install` and `update apply` MUST link `~/.local/bin/vvorkflow-server` to the executable of the selected release.\
   This applies to the user archive and the Debian packages.
   A switch back to an earlier service follows the same rule.
   A failed readiness check MUST leave the previous link in place.\
   Only the link step creates the user command folder if it is missing.\
   The command check MUST NOT create either parent folder.\
   The installer MUST replace only a link to a versioned server in `~/.local/lib/vvorkflow` or `/usr/lib/vvorkflow`.
   It MUST preserve and report any other entry and leave `/usr/bin` alone.
   If the file system refuses [`RENAME_EXCHANGE`](https://man7.org/linux/man-pages/man2/rename.2.html) with `EINVAL` or `renameat2` returns `ENOSYS`, the installer MAY use a plain rename under the service update lock.\
   It MUST first read both links again and refuse the change if either stored target differs.\
   If `RENAME_NOREPLACE` fails with either error on removal, the installer MAY unlink the command under the same lock only after it reads the link again and finds the same stored target.\
   A writer that ignores the lock can change an entry between the last check and the rename or unlink.\
   Uninstall removes only a managed link to its own release.\
   Installation and `service status` show how to put `~/.local/bin` first on `PATH` if it is missing or a different executable comes first.

Status: done, in `crates/vvorkflow-server/src/service.rs` and `crates/vvorkflow-server/src/host.rs`.

### Linux engine updates

The [update commands](../guides/linux-engine.md#update-the-service) run only in the server CLI.
Each command checks the signed release against the current binary, the release folders of both installation formats, the user record and each running engine.
The CLI requests a fresh greeting from every local host.
The target protocol MUST reach the first session protocol of the CLI.
Its supported range MUST include the protocol of every host, including those with earlier sessions.

1. The installer holds the service lock during the download and checks the versions again before publication.
   It records the highest accepted release and any pending update in `%E/vvorkflow/engine-update.json` with mode 0600.
   Only a pending release can resume at the same version.
   Its signed manifest and checksums, account, projects root and installation format MUST match.
2. An archive goes into a private folder beside the destination.
   After verification the installer synchronizes the files and publishes the folder with one rename that cannot replace an existing entry.\
   For Debian, it stages both packages and prints the commands for the user.
   On the next run it checks the installed status, architecture and version of both packages and the owner of the executable path.
3. The installer checks the binary digest and starts the verified file through its open descriptor.
   The candidate acquires the service lock again and verifies the pending record, its own release, protocols, file and the running hosts.
   It runs the same [service switch](#linux-user-service) under this lock and clears the pending record only after success.

### Automatic Linux engine updates

1. The [automatic update commands](../guides/linux-engine.md#update-automatically) MUST default to off.\
   Only the selected user archive with a managed, enabled engine instance and the same private projects root configuration can enable the timer.\
   The CLI MUST refuse root, a preview profile, an unmanaged command or unit, and a Debian installation.\
   For Debian, the status MUST explain the manual update.
2. The CLI installs the shared [timer](../../crates/vvorkflow-server/vvorkflow-engine-update.timer) and [service](../../crates/vvorkflow-server/vvorkflow-engine-update.service) in `%E/systemd/user`.\
   The systemd adapter checks their paths and overrides.\
   The persistent timer runs daily with a random delay of up to four hours.\
   The service reads the same `engine.env` and calls `~/.local/bin/vvorkflow-server update auto run` without a shell.\
   The link follows the selected release after both readiness checks.\
   Removing the selected service or switching to Debian disables the timer.\
   Removing a retired instance MUST leave the timer of the selected service alone.
3. Each run MUST try the same installation lock as a manual update and skip a busy installation.\
   The [signed installer](#linux-engine-updates) repeats the checks before the switch.\
   An incompatible protocol MUST prevent publication.\
   The next scheduled run can resume the same verified pending release.\
   There is no immediate retry or automatic removal of old releases.\
   The earlier engine keeps its sessions until they end.
4. The CLI writes the start and end times, versions and result of the last automatic attempt to `%E/vvorkflow/engine-auto-update.json` by atomic replacement with mode 0600.\
   An unfinished record indicates an interruption when the service is no longer running.\
   The status reads the record and the timer state without a release request.\
   Detailed errors go to the user journal.

## Child processes

1. The app and the engine start each program through one module, `vvorkflow_engine::process` (`crates/vvorkflow-engine/src/process.rs`).\
   A test of that module fails when other code starts a process in another way: `Command::new`, `pre_exec`, creation flags, a process group, `CreateProcess`, `ShellExecute`, or a pseudo console.\
   The terminal sessions are the exception: each one starts its shell in a pseudo console, which has no window ([Terminals](terminals.md)).\
   On Windows, the console host and the shell of each session are in a job that ends them with the session ([Attach, output, and input](terminals.md#attach-output-and-input), rule 10).
2. A helper program MUST NOT show a window on Windows.\
   Helpers are git, the agent CLIs of the Agents view and of Settings, such as the usage and the Pager check, the version checks, the converter of documents for a preview, and the owner of a mail registration.\
   A console program gets a console window of its own when its parent has no console, and the app and the engine have none.\
   So a helper starts with a console without a window (`CREATE_NO_WINDOW`), and each program that it starts shares that console.\
   The caller reads or discards the output of a helper as before.
3. The engine that the app starts is detached: it is in a group of its own, and on Windows it has a console without a window.\
   So it keeps running when the app or the terminal of the app stops, and a program that it starts without the rule shares that console and shows no window either.\
   On Windows, a process in a group of its own ignores Ctrl+C, and each process that it starts inherits that, also the shell of a terminal.\
   So at its start, the engine MUST take normal Ctrl+C again for the processes that it starts (`restore_ctrl_c`), and a program in a terminal gets Ctrl+C as in a terminal of the system ([Terminals](terminals.md#keys-on-windows), rule 8).\
   Without a console window, the engine itself ignores the console events Ctrl+C and Ctrl+Break.\
   In a terminal of the user, Ctrl+C stops the engine, as it stops each program there.\
   The engine stops, hands over and exits from the tray by its requests, never by a console event.
4. A command that the user starts in a terminal, such as an install of the Pager plugin, shares the console window of that terminal for its prompts, its output, and Ctrl+C.\
   Without a console window, as in the app and the engine, it starts as a helper.
5. The external terminal shows its window on purpose: on Windows, a console program gets a console window of its own ([Workbench](workbench.md)).\
   An entry that the user opens with its app opens as from the file manager of the system.
6. On Windows, the `app-windows` job of CI starts the real app and opens the Agents view, with the Codex CLI and a fake `agy` that runs Windows PowerShell in `for /f` and then a console program, as the launcher of an agent can (`apps/desktop/e2e-app/app.test.ts`).\
   A passive observer records each window and each new console of the desktop with its program and its command line (`apps/desktop/e2e-app/window-probe.ps1`).\
   The default terminal of the runner is Windows Terminal, which shows each new console in a window of its own.\
   The test fails when a console window, or a window of a process under the app or its engine, shows while the Agents view reads the usage.
7. Known limit: a program with windows (the GUI subsystem) inside the tree of a helper, such as a runner of commands of an agent, has no console to share.\
   When it starts a console program without `CREATE_NO_WINDOW`, that program gets a new console, and the default terminal shows it, for example as a Windows Terminal window that opens and closes.\
   No setting of the spawn of the helper stops it, which a run of CI showed for such a program (run 50924316146 of the pull request #242).\
   Neither a hidden show state, a job with each restriction of the user interface, nor a pseudo console stopped it; a desktop or a window station of its own stopped it only with the console host as the default terminal, and Windows Terminal still showed the console on the desktop of the user.\
   Such a window comes from the agent program itself, and the fix belongs to that program.
8. On macOS, another thread can start a child between the creation of a socket and the call that sets its close-on-exec flag.\
   A child that keeps the socket can prevent the new primary engine from binding the direct listener or delay the end of a connection.\
   The command factory reads the soft `RLIMIT_NOFILE` in the parent.\
   Before exec, the child MUST set `FD_CLOEXEC` on open descriptors from 3 up to that limit, exclusive.\
   The scan stops before Darwin `OPEN_MAX` (10,240), even for a higher or unlimited setting.\
   Descriptors at or above this bound are outside the scan.\
   The child keeps its standard streams and can still report an exec failure through the pipe of the Rust standard library.\
   Exec closes the marked descriptors one at a time from the highest, and that pipe is the highest, so `spawn` can return a moment before the child closes a socket.
9. A process of vvorkflow that stays MUST NOT keep a folder of the user as its current folder.\
   Windows lets nobody rename or delete the current folder of a process, or a folder above it, and a process starts in the folder of its starter.\
   So the app, the engine, and the commands that stay beside an agent (`vv agent monitor`, the owner of a registration, `vv event wait` and `vv event listen`) move to a folder of the system at their start (`leave_folder`): `%SystemRoot%` on Windows, and `/` on the other systems.\
   On Windows, the dialog that picks a folder moves the app to that folder.\
   So the app core shows each dialog that picks a folder through `apps/desktop/src-tauri/src/dialogs.rs`, which leaves the folder after the dialog, and the web UI asks for it with the command `pick_folder`.\
   The shell of a terminal stays in its folder, because it is the process of the user.

Status: done, in `crates/vvorkflow-engine/src/process.rs`.
