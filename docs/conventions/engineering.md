# Engineering rules for designs and reviews

## Dependency inversion

You MUST check dependency inversion in each design and review.\
Does the code depend on the behavior of a specific host, operating system, or external tool?\
Can the host call an interface that vvorkflow owns?

Each subsystem SHOULD own a small, stable interface for the operations that it needs.\
The code that connects a platform or an external tool to the subsystem MUST adapt to this interface.\
It MUST NOT expose the internal formats or conventions of the platform or tool to the rest of the code.

If the code requires behavior specific to a host, you MUST keep that dependency in one module.\
Document the reason and test the interface to the host.

The web UI applies these rules as follows:

1. The UI and the model of the Android page MUST reach the PC, the app core and the system of the phone only through the ports of the page (`apps/desktop/src/pages/android/model/ports.ts`).\
   `apps/desktop/src/pages/android/api/ports.ts` builds them, and the root of the app gives them, so that a story or a test can give other ports.\
   A rule of oxlint refuses another import of the engine client or Tauri there: only types and the helpers that send no request.
2. Only `apps/desktop/src/shared/ui/xterm-internals.ts` MUST read or change the private parts of xterm.js, which the terminal needs where the public API has no way.\
   It checks each part and gives nothing when the installed xterm.js does not have it, so that the terminal falls back to xterm.js.\
   `apps/desktop/tests/xterm-internals.test.ts` fails when an upgrade of xterm.js removes a part.

## Start programs without a shell

The code SHOULD start programs without a shell.\
Pass the path of the executable and an array of arguments directly to the operating system.

If a host or hook requires a command string, use only the shell code necessary to start a script or executable that ships with vvorkflow.\
Put the program logic in that script or executable.\
If the interface accepts separate arguments, the code MUST NOT quote paths or user arguments at run time to build a command string for the host.

## Keep blocking work off the main thread

The main thread of the app core runs the windows and the web views, and the workers of the async runtime run each async command and task.\
Work that can wait MUST NOT run on the main thread or directly on a worker.\
This work reads or writes a file, reads the entries of a folder, resolves a path, uses the credential store of the system, makes a key, or waits for a process or for a program that the system starts.

1. A command that does this work MUST be async, and an async command or task MUST give the work to `blocking::run` (`apps/desktop/src-tauri/src/blocking.rs`), which runs it on a blocking thread of the runtime.\
   The code MUST NOT call `spawn_blocking` directly for this work.\
   An async API of tokio that runs the work off the workers, such as `tokio::fs` and `tokio::process`, MAY replace it.\
   Work that needs a thread of its own, such as COM in a single-threaded apartment on Windows or the wait for the end of an app that the code started, MAY start that thread.
2. A lock that an async task holds, such as the lock of the engine changes, MUST NOT wait for a dialog of the system, such as a dialog of the credential store.\
   Read the credential before you take the lock.
3. The setup of the app runs once on the main thread before the first window opens.\
   It MAY read and write the files of the app there, such as the settings, the list of engines, and the remote copies of an earlier run.\
   The credential of the first window comes on a thread of its own ([Peers](../architecture/peers.md#connection-manager), rule 3).
4. The answer to an exit request of the system is the other exception: Tauri needs it at once on the main thread, so the tray reads the engines that run there (`tray::stays`).
5. The engine server runs this work of a connection with `tokio::task::spawn_blocking`, and the check of a remote request there under the admission of the connection.

## Normalize paths at each boundary

Each boundary MUST have one normalized path type.\
Use that type or a dedicated helper to convert external paths to a single form at the boundary.\
Convert a path before you store it, compare it, or use it as a key.\
On Windows, macOS, and Linux, each lookup and comparison MUST use the form for that boundary.

The code MUST NOT compare raw paths from different sides of a boundary.\
For example, on Windows, `std::fs::canonicalize` can add the verbatim prefix `\\?\` to a path.\
The strings `\\?\C:\work` and `C:\work` differ even when they name the same folder.

The type of a local path in the Rust code is `RealPath` (`crates/vvorkflow-engine/src/paths.rs`):

1. Its text is the text of `std::fs::canonicalize`, with each link resolved and, on Windows, the prefix `\\?\`, and it is always UTF-8.\
   It is the only form for keys, comparisons, and the protocol.\
   A value compares only with another value, never with a raw path.
2. `RealPath::resolve` converts a path from a shell, an agent, another program, or a client, once, where the path comes in.
3. A text that this code wrote from a value, such as the base of the linked worktrees or an approved worktree, becomes a value again with no call to the file system, so a link at that path cannot widen an access.\
   A text in another form matches nothing.
4. On Windows, one rule in `paths.rs` gives the plain form of a `\\?\` path, of a drive or of a share (`\\?\UNC\server\share` is `\\server\share`), with no call to the file system.\
   The plain form MUST name the same entry and fit `MAX_PATH` with its NUL: at most 259 UTF-16 units, and no name that is empty, has a character that Windows refuses, ends with a dot or a space, or is a device, also with one or more extensions, such as `NUL.tar.gz`.\
   `paths::for_shell` gives that form to a shell or another program, such as the apps of the menu of an entry or an external terminal, and refuses a path with no plain form, which such a program could read as another entry.\
   The terminal sessions of the engine are the one exception: their shell starts in the form of `RealPath::for_external`, so that a folder with no plain form still opens a terminal, and a shell that does not take the verbatim form, such as `cmd.exe`, starts in its own default folder.\
   `RealPath::for_external` and `paths::external` give the same form to a person, and the text as it is for a path with no plain form; `paths::external` also takes a path that is not a value, such as the text of a request.\
   Each message for a person MUST show a path in that form.\
   The code MUST NOT store or compare that form.
5. A key of another engine, such as the key of a workspace of a remote PC, stays opaque text: this computer never resolves it.
6. A client keeps the exact text of each path of an engine as a key and as an argument of a request, and shows it through `displayPath` (`apps/desktop/src/shared/lib/display-path.ts`), which shows the plain form of a drive or a share of Windows.

## Write a file at once

A file that the code replaces MUST take its place at once, so that a reader never sees half of it, and a stop leaves the old file or the new one.

1. The engine process and the app core MUST write such a file with `vvorkflow_server::atomic_file` (`crates/vvorkflow-server/src/atomic_file.rs`), and MUST NOT write their own copy of it.\
   `write` replaces a file, and `Staged` writes the new file first, for a caller that checks something before the file takes its place (`Staged::replace`), or that keeps a file that is there (`Staged::create`).
2. The new file has a unique name in the folder of the file, so two writers never share a temporary file.\
   It is synced to the disk before the rename, and only the user can read it on Unix (0600).
3. The engine does not depend on the engine process, so it writes its one such file, a workspace file, the same way in `workspaces.rs`.
4. A file that the code writes again after each small change, as the state of a workspace and the local backup of a remote workspace, MUST keep a journal of its changes with `vvorkflow_protocol::journal` (`crates/vvorkflow-protocol/src/journal.rs`).\
   A save adds a record to the journal and syncs it, a record counts only with its end, and a compaction replaces the file at once as in rule 1.\
   The engine and the app core give their folders to it through its `Folder` port.

## Match each kind of message once

A dispatcher matches each kind of message one time, and gives a typed value to the code that handles it.\
Then the compiler finds a new kind of message with no handler, and a handler cannot get a kind that it does not handle.

1. A later step MUST NOT match a kind of message again that an earlier step filtered, with `unreachable!()` or with a wildcard arm that returns an error.\
   Give the earlier step a typed value for each group instead, such as an enum of the requests of one domain.
2. The engine server checks the gates of each request of a connection before its dispatch: the display of the local workbench, the permissions of a paired device, the routing to the earlier engines, `hello`, and the secondary engine.\
   Then `route` (`crates/vvorkflow-server/src/connection/dispatch.rs`) matches each request one time, and gives its work to the handler of its domain, such as the sessions, the files, the search or the workspaces.\
   Each handler tells if it answered, started work that answers later, or ends the connection.\
   A new request of the protocol MUST get its domain in `route`, and its place in the order rules there: a request that keeps its order runs when the reader takes it, and each other request takes a place of the open requests of the connection.
3. An actor that answers more than one kind of command gives each command a reply channel of its own type, so that a wrong reply does not compile, such as the access manager in `crates/vvorkflow-server/src/direct/access.rs`.

## Build engine errors with their constructors

1. Code MUST build an `EngineError` with its constructors in `crates/vvorkflow-protocol/src/lib.rs`: `not_found`, `denied`, `invalid`, `failed`, `conflict`, `not_text`, `too_large`, `unavailable`, `connection_refused`, or `new` with a code.\
   It MUST NOT write the struct, or a local helper that only gives a code.\
   A helper that gives a fixed message of its domain MAY stay, such as the error of a session that ended.
2. `EngineError` shows its message (`Display`) and is a `std::error::Error`, so that code can put it in a chain of errors and show it.
3. A function whose error goes to a client MUST return an `EngineError`, so that the client can read the code.\
   This applies to each command of the app core, and to each public function of the engine process that the app core calls.\
   An error MAY stay plain text where only a person reads it, such as the output of the command line.\
   The local access wire between the app core and the local engine sends a refusal as text, and its client gives `failedPrecondition` for it, or `unavailable` when no engine answers.
4. The web UI MUST call each command of the app core through `command` in `apps/desktop/src/shared/api/engine.ts`.\
   It gives each refusal as an `EngineRequestError` with its code, and parses the value of the command.

## Recover a poisoned lock

A lock of the standard library that a thread held when it panicked is poisoned.

1. The engine and the engine process take each such lock through `vvorkflow_protocol::locks`: `lock`, `read`, `write`, `wait`, `wait_timeout` and `wait_timeout_while`.\
   They go on with the state that the thread left, so that the panic of one request or one worker never stops each later request, the stream of a terminal, or the engine.\
   The helpers are in the protocol crate because each crate of the workspace depends on it.\
   Code MUST call them by their path, such as `locks::lock(&state)` after `use vvorkflow_protocol::locks;`, and MUST NOT import them by their bare names.\
   A bare name can clash with another item of that name, such as a local variable `lock` or another `lock` function of the module, also in code that only one system builds.
2. Code MUST NOT call `unwrap`, `expect` or `unwrap_or_else(PoisonError::into_inner)` on such a lock itself.\
   A test MAY.
3. A panic can stop the code that holds a lock between two steps.\
   So that code changes the state in one step where a reader cannot use a part of a change, such as an assignment of the whole value.
