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

## Start programs without a shell

The code SHOULD start programs without a shell.\
Pass the path of the executable and an array of arguments directly to the operating system.

If a host or hook requires a command string, use only the shell code necessary to start a script or executable that ships with vvorkflow.\
Put the program logic in that script or executable.\
If the interface accepts separate arguments, the code MUST NOT quote paths or user arguments at run time to build a command string for the host.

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
