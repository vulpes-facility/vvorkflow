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
8. The engine stops when a client sends `shutdown`, or when no client is connected for a time ([Memory limits](limits.md#memory-limits)).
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
    To use another root, set `VVORKFLOW_ROOT` and start the app after the engine stops ([Engine stop with sessions](terminals.md#engine-stop-with-sessions)).

Status: done (M3), and the names with the version (M9).

### Engine versions

```text
app core ──► engine of its own version: projects, files, watches, workspaces, new sessions
        └──► engine of an earlier version: only its sessions, until each one ends
```

1. An update of the app does not end a terminal session ([Decisions](../core-values.md#decisions)).\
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
     The limit of 1 MiB of the channel ([Protocol](protocol.md#protocol), rule 12) applies to the bytes of all its connections together, because the web UI tells the bytes that it took and not their connection.
   - When one of its connections ends, the app core sends `connection.closed`, and the web UI attaches each terminal again ([Protocol](protocol.md#protocol), rule 13).\
     The connection to an engine with no session closes with no such event, because no terminal of the web UI is on it.
   - When two engines have a session with the same id, the app core shows only the session of its own engine.
8. Only the local engine has other versions: the app does not start, stop, or replace a remote engine ([Connection manager](peers.md#connection-manager), rule 5).
9. Windows lets no installer write over a program that runs, but lets it rename one.\
   The Windows updater checks write access to the desktop executable for up to 15 seconds before moving the engine.\
   If the file stays locked, the updater reports the file and the Windows error and leaves both programs in place.\
   The installer moves the program of an engine that runs aside, as `vvorkflow-server.<n>.old`, before it writes the new program (`apps/desktop/src-tauri/windows/installer-hooks.nsh`), and the engine of the earlier version runs on from it.\
   The app deletes such a program at its start when its engine has ended, and the uninstaller deletes each one that it can.

Status: done (M9), in `crates/vvorkflow-server/src/endpoint.rs` and `crates/vvorkflow-server/src/router.rs`, which the app core uses for each request.\
CI checks the router with the engine of the last release whose endpoint differs from that of the commit as a real process, from its Linux package (`crates/vvorkflow-server/tests/earlier_release.rs`); on this Mac, the engine of v0.3.0 passed the same test.\
The `app` job of CI checks it in the real apps on Linux: a terminal of the app of that release keeps its session, its tab, and its screen after the update to the app of the commit (`apps/desktop/e2e-app/app.test.ts`).
