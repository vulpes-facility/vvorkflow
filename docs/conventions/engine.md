# Engine

The engine follows values 2 and 6 of the [core values](../core-values.md).\
These rules keep each request of the protocol inside the folders that the user opened.

1. A request can reach only a root: a folder that the user opened, or a worktree that the engine admitted under [Projects root](../architecture/workspaces.md#projects-root).\
   A Git registration alone MUST NOT grant access to an external checkout.\
   A path in a request is absolute for a root, and relative to the root for a folder in it.\
   A relative path MUST hold plain names only, with no `..`, no `.`, and no root.
2. The engine also reaches the projects root, only to list its projects and to make a new, empty project folder in it.\
   It opens the projects root as a directory handle when it starts, keeps that handle while it runs, and does both through it.\
   The name of a new project is one plain name, so it cannot lead out of the root, and the engine never changes a folder that exists.\
   [Projects and workspaces](../architecture/workspaces.md#projects-root) gives the rules of the projects root.
3. The engine opens each root as a directory handle (`cap-std`) for each request and each watch, and reads the folders through it.\
   Between them it MUST keep only the path and the identity of the folder that the user opened, and no handle: Windows lets nobody rename or delete a folder while a handle on it, or on an entry in it, is open.\
   So a folder that no request and no watch uses is free, also in an earlier engine that stays only for its sessions.\
   A folder at the path with another identity is not the root: the engine refuses it (`permissionDenied`) until the user opens it.\
   So a path that turns into a symbolic link later cannot lead a read out of the root.\
   A symbolic link that stays in the root works.\
   `Opened::root` gives the handle and does this check.
4. Git takes paths, not handles.\
   So the engine runs git with the git directory and the worktree that git named when the folder opened, and git never looks for a repository above the root.\
   Just before git runs, the engine checks that the path of the root still leads to its handle.\
   Each path that git names or takes MUST pass the rule of a file request: no `.git` name, no path in a nested checkout, and no path in `.vvorkflow` when the root is the projects root.\
   `Root::check_entry` keeps this rule for the entries, and `Root::check_git_path` and `Root::shows_git_path` keep it for git.\
   One rule compares the names `.git` and `.vvorkflow`, and the names of a nested checkout, on each system (`vvorkflow_engine::names`): in any letter case of ASCII, and with no dot or space at the end, which Windows drops.\
   The engine process and the app core MUST use the same rule, such as for a command of an agent and a drop of files, and MUST NOT keep another copy of it.\
   A request MUST NOT read or change a path in a nested checkout or in `.vvorkflow`.\
   The check compares the text of the path by that rule, and then each folder on the path after the links in the root, as an entry of the file system, with the folder of each nested checkout and with `.vvorkflow`.\
   So another letter case, another name of the system for the folder, and a link or a junction into it are refused too.\
   A copy, a move or a delete MUST NOT take a nested checkout or `.vvorkflow` along: the engine also compares the entry itself, with no link at its end followed, with each folder on the way to them.\
   A link to such a folder holds none, because a move or a delete takes the link alone.\
   The check of an entry beside a `.git` entry compares the two entries of the file system, and MUST fail closed: an entry whose identity the engine cannot read is refused with a message that says so, and only an entry that does not exist yet passes.\
   The identity of an entry MUST NOT need a permission for the content of the entry: it is the device and the inode from a stat through the handle of the root, and on Windows the volume and the file index from an open with no access to the content, which no sharing mode of another program blocks.\
   So the check never refuses an entry that the user cannot read, such as a file with no permissions or a file that another program holds, and a delete or a rename needs only the permissions of its folder.\
   The stat follows the links in the root, as git follows a `.git` link, so the folder that a `.git` link leads to is git data too.
5. Known limit: between that check and the git process, another process could replace the folder.\
   Git could then read or change another folder that the user can access.\
   A process that runs as the user already has the same access to that folder.\
   The terminals of the engine also run as the user.\
   So this limit does not give a client more than the user has.
6. A worktree whose folder is gone, but that git still lists, is left out of the repository.
7. The engine checks each path of a file or of a folder that it lists, and opens it, under one lock, which each write and each change of an entry also takes.\
   So no request of a client can change an entry between the check of a path and its open, for example to put a link to `.git` there.\
   The readers of a search hold the lock together, and a write or a change of an entry waits for them.\
   Known limit: another process that runs as the user can, as rule 5 says, and it can change that entry itself.
8. On Unix, a rename goes through the handles of the two folders, with an operation that cannot write over an entry.\
   The trash of each system, and a rename on Windows, take a path.\
   The engine then makes the path of the entry from the folders that the handle of the root reaches, with no link in them, just after it checked that the path of the root still leads to its handle.\
   Known limit: between that check and the operation, another process that runs as the user can replace a folder, as rule 5 says.
9. The engine also reaches the workspace files that the user opens, and `.vvorkflow/state/` in the projects root, only to read and write the workspaces and their state.\
   A remote client reaches only the workspace files in the projects root and the files of the workspaces that the owner shared, and the projects root and the approved projects of the visible workspaces ([Shared workspaces](../architecture/peers.md#shared-workspaces)).\
   The private folder `.vvorkflow` of the projects root stays out of each root that holds it, also a shared folder above the projects root, and no copy, move or delete takes it along.\
   A remote request runs under its admission, also on the threads that it starts, and each entry that it opens in a root and the folder of each entry that it makes pass the check of the volumes.\
   The admission is the reach of the thread that runs the request: local or remote.\
   Each check of the reach MUST refuse on a thread with no reach, so a remote request never runs as a local one because its work moved to another thread.\
   The engine starts each of its threads with `sharing::spawn` or `sharing::spawn_scoped`, which give the thread the reach of its request, or with `sharing::spawn_shared` for a thread that serves more than one request, which has no reach.\
   The lint `clippy::disallowed_methods` of the crate refuses each other way to start a thread (`crates/vvorkflow-engine/clippy.toml`).\
   A public method of the engine runs as a local request only on a thread with no reach yet, such as a thread of the engine process or of a test.\
   A method that checks a remote request, such as `Engine::refuse_outside_projects` and `Engine::open_remote_folder`, does not make the thread local.\
   The engine process admits each remote request on the thread that runs it, before it calls the engine (`Engine::admitted`).\
   [Projects and workspaces](../architecture/workspaces.md#workspaces) gives the rules of the workspaces.
10. Each reader of a search of the text of a worktree checks each folder once for git data, and keeps the result until the search ends.\
    So a file costs only the check of its own entry, not a check of each folder above it.\
    The search opens each file once, through the handle of the root, as rule 3 says, and with no link at the end of its path.\
    That one handle gives the kind of the file, its identity for the check of its own entry, and then its text.\
    The check MUST fail closed: a file or a folder whose identity the search cannot read, beside a `.git` entry, is git data, and the search does not read it.\
    The kept results decide only which files are git data, so a kept result never lets a read out of the root.\
    Known limit: while a search runs, another process that runs as the user can change a folder that the search checked into a link to the git data of the root, as rule 5 says.\
    The search can then read a file of the git data one time, and show its lines.\
    It never reads a file outside the root.
11. The engine also reads the names of the folders of one folder for the folder picker of a remote window (`folder.browse`), and never a file or the content of an entry, and opens the folder that the user picked (`workspace.open` with `pickedFolderVersion`), which a device with the terminal permission can share ([Shared workspaces](../architecture/peers.md#shared-workspaces), rule 2).\
    A device with no terminal permission reads only the folders that rule 9 lets it reach.\
    A device with the terminal permission, and a client with the token, read each folder of a volume of the computer, except the private folder `.vvorkflow` of the projects root, because they can already run each command as the user ([Engine connections](../architecture/peers.md#remote-engine), rule 5).\
    The engine decides the reach from the text of the path before any lookup, and again from the real path after the lookup, and it opens the folder as a directory handle, which MUST pass the check of the volumes and still lead to the same folder.\
    On Windows, the text of the path MUST name a drive, so a remote browse never looks up a share and never opens a connection to another computer.\
    The engine process gives the grant of the device through `vvorkflow_engine::Grant`, so the engine knows neither the store of the grants nor the connection.
12. The engine also finds the entry of a path that a program printed in a terminal (`entry.locate`), and reads that one file when it is outside the open worktrees ([Files outside the worktrees](../architecture/files.md#files-outside-the-worktrees)).\
    A local client reaches each file of its computer, and a remote one the shared projects, or with the terminal permission each file that rule 11 lets it browse to, because it can already read the file with a command as the user.\
    Only a local client can write such a file.\
    The hover of the pointer is enough for a lookup, and any program can print any path, so a lookup MUST NOT start an automount, wait for another computer, or open a device or a pipe.\
    Thus `Lookup::find` in `crates/vvorkflow-engine/src/lookup.rs` follows the path itself, one name and one link at a time, and before each lookup it checks that the place is on a local volume of the system, or in or above an open worktree:
    - On Linux, `/proc/self/mountinfo` tells the volume of a place. The lookup stops at an automount point, at a file system of the network, and at a file system of the kernel, such as `/proc` and `/sys`.
    - On macOS, `getfsstat` with `MNT_NOWAIT` tells it from the memory of the kernel. The lookup stops at a volume that is not local and at an automount point, also when the path has another case or another Unicode form of its name.
    - On Windows, `GetDriveTypeW` tells it for a letter, with no access to the drive. The lookup stops at a network drive with a letter, a share, the name of a device, such as `NUL` or `\\.\pipe\name`, and a stream of a file.

    No step opens the content of an entry: a lookup reads only its kind and the target of a link, and the engine opens a file only after it knows that the file is regular.\
    A lookup MUST NOT hold the lock of the changes.\
    It runs in a pool of its own with a [limit of time](../architecture/limits.md#memory-limits), so a drive that is slow to answer never holds the other requests.\
    Known limits: on Linux, a file system in user space of a type that the list does not have passes as local, and on macOS and Windows a folder of a cloud drive whose content is not on the computer yet can ask its app, so only the time and the pool bound them.\
    A file outside the open worktrees on a network drive with a letter, or in a home folder on NFS, is thus not a link, also in a window of the local engine.

13. The engine can store a [pasted image](../architecture/limits.md#pasted-images) for an attached terminal in its private cache.\
    Only the engine selects the directory and the name.\
    A client MUST NOT supply a destination, list the cache or open a path through an image request.\
    The engine gives the path to the client only after it checks the complete file.\
    A direct connection needs both `terminal` and `files.write`.
