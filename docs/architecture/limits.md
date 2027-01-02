# Resource and security rules

[Architecture](../architecture.md) / [Roadmap](../roadmap.md)

## Memory limits

Each part keeps its memory in a limit.\
The defaults are proposals.\
A setting changes each one.

| Part                | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Default                                                                                                                        |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Engine process      | The local engine stops after the last client leaves and the last terminal ends. Remote access and the [Linux service primary](engine.md#linux-user-service) disable idle shutdown.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 5 minutes or immediately                                                                                                       |
| Requests            | At most 32 clients, and 128 mail connections in a pool of their own, so that the two lasting mail connections of each agent of the 64 sessions never take the place of a workbench; the handshake after a full pool gets 503 with the reason; at most 32 handshakes at a time; at most 8 requests of all clients run at a time, and 8 more blocking threads stay for the work of the engine; at most 16 open requests on each connection, and 16 more for the ordered requests of the terminal sessions; a message to the engine has at most 1 MiB, and from M5 at most 32 MiB.                                                                                                                                                                                              | -                                                                                                                              |
| Keepalive           | The app core sends a ping when no byte moves for a time, and ends the connection when no byte moves in the same time again. A network that drops with no reset gives no error for minutes, or never on an idle connection; so the web UI hears the end in at most twice the time after the last byte, and restores its parts ([Protocol](protocol.md#protocol), rule 9).                                                                                                                                                                                                                                                                                                                                                                                                     | 20 seconds                                                                                                                     |
| Text files          | The engine reads and writes the text of a file up to a limit. The web UI keeps the text of a file, and its text in `HEAD`, only while a view of the file is open: the text of a closed tab, such as a preview tab that the next one replaced, goes from the query cache at once.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | 4 MiB                                                                                                                          |
| Sessions            | The engine keeps a limited number of sessions, launched ones included ([Agent launches](#agent-launches)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 64 sessions                                                                                                                    |
| Session screen      | The engine limits the scrollback of each session, its title and the incomplete escape sequence. See [Scrollback](#scrollback).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | 500 to 50,000 lines (default 5,000), 1,024 bytes, 4 KiB                                                                        |
| Shared scrollback   | The engine removes the oldest lines across sessions and protects a share for each session.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 256 MiB per engine, 1 MiB protected per session                                                                                |
| Screen frame        | The engine leaves the oldest lines of the scrollback out of a screen frame that would be larger than the limit. A cell keeps a limited number of bytes of text.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 32 MiB; 32 bytes                                                                                                               |
| Engine output       | The engine sends output only for attached sessions. Each client has an output queue for each session, with a limit. When the queue is full, the client falls behind: the engine discards the queued output, sends overload snapshots of the visible rows until the client catches up, and then sends the full screen ([Terminals](terminals.md#attach-output-and-input), rule 4).                                                                                                                                                                                                                                                                                                                                                                                            | 1 MiB                                                                                                                          |
| Overload snapshot   | A client that fell behind gets at most one snapshot in each interval (`SNAPSHOT_TIME`). A terminal in a flood skips frames as a standard terminal does: at most 20 snapshots a second show the progress, and each one costs little, about 4 KiB that the engine makes in about 0.1 ms. A full screen with 5,000 lines is about 490 KiB, which the engine makes in about 15 ms under the lock of the session, and which the web UI parses in about 35 ms.                                                                                                                                                                                                                                                                                                                     | 50 ms                                                                                                                          |
| Session input       | The input of a session waits in a queue with a limit. The engine refuses a write to a full queue.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 1 MiB                                                                                                                          |
| App terminal output | The app core stops to read the connection when the bytes that the terminal of the web UI did not take yet reach the limit. One frame can go above it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | 1 MiB                                                                                                                          |
| App stream batches  | The app core sends the events and the frames of the engines to the web UI in batches, because each channel message of the Tauri IPC costs an evaluation of script in the WebView, and from 1 KiB a fetch too. The echo and the IME latency come first, so a batch goes at once when the web UI acknowledged every earlier batch. At most one batch goes in each frame time of a 60 Hz display while the web UI is busy, because it shows the output at most once in each frame. A batch holds at most the limit of the app terminal output, or one larger frame.                                                                                                                                                                                                             | 16 ms; 1 MiB                                                                                                                   |
| App terminals       | A terminal of a hidden tab releases its WebGL context and hides its session at once, so that it takes no output. The web UI drops the terminal of a hidden tab after a time, and gets the screen again from the engine when the tab shows.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 5 minutes                                                                                                                      |
| Terminal images     | Each open terminal keeps decoded images in a queue. It discards the oldest images first. Each image can have up to 8 million pixels.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 32 MB per tab, 8 MiB per image                                                                                                 |
| Media and previews  | The engine reads a large file in ranges, not all at once. The app core keeps a whole file in memory only for a request with no range, and reads at most two whole files at a time. A Markdown preview keeps an image only near its visible part ([Design](../conventions/design.md#markdown-preview-and-media-viewer), rule 6). A hidden media tab stops playback and decoding. The formulas and the diagrams have limits of their own ([Block worker](#block-worker)).                                                                                                                                                                                                                                                                                                      | 1 MiB ranges; 64 MiB; 2 whole files                                                                                            |
| Workspace backups   | The engine and the app core keep in memory the last workspace states and local backups that they wrote, so that a save compares the new state with the last one ([Workspace backups](workspaces.md#workspace-backups)). They forget the state that they used least recently first, and always keep the last one. A journal has a limited number of records before a compaction.                                                                                                                                                                                                                                                                                                                                                                                              | 16 MiB; 64 records                                                                                                             |
| Folder picker       | A `folder.browse` answers at most a number of folders of one folder, by name, and tells that the folder has more, so that a folder with many folders gives an answer of a limited size. The user can still type the path of a folder that is not in the answer ([Engine connections](peers.md#remote-engine), rule 5).                                                                                                                                                                                                                                                                                                                                                                                                                                                       | 2,000 folders                                                                                                                  |
| Paths of links      | At most a number of lookups of the paths of links (`entry.locate`) run at a time, on threads of their own, and a request answers after a time with the places that it found. A request takes a second place only when one path takes more than half a second. So a drive that does not answer holds only these threads, and no other request ([Engine](../conventions/engine.md), rule 12).                                                                                                                                                                                                                                                                                                                                                                                  | 2 lookups, 2 seconds                                                                                                           |
| Explorer            | The web UI reads only the open folders, and drops the folders that it does not use. The tree renders only the rows near its scroll area, so a folder of 2,000 entries opens with no long frame.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 5 minutes                                                                                                                      |
| Focus references    | A reference that outlives the element that had the focus, such as the element before the command palette or the menu bar took the focus, keeps the element only weakly, and its reader takes an element out of the page as none. A dialog that gives the focus back to an element, such as About or Keyboard shortcuts, forgets the element when it closed and gave the focus back. So the editor of a closed tab, with its view and its whole document, does not stay in memory through the focus.                                                                                                                                                                                                                                                                          | -                                                                                                                              |
| File watch          | The engine watches Git registrations for collapsed projects and files for active readers. It skips ignored folders and batches changes. A connection has at most one event that waits for a worktree, with a limited number of paths.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | 100 ms; 256 paths                                                                                                              |
| Reconnect           | After the connection of the app core ends, the web UI sends one probe at a time until one reaches the engine: the first at once, and each next one after a wait that doubles up to the limit. So a short loss ends soon, and a long loss costs at most one request in each 10 seconds ([Protocol](protocol.md#protocol), rule 14).                                                                                                                                                                                                                                                                                                                                                                                                                                           | 0.5 to 10 seconds                                                                                                              |
| Git status          | The web UI reads the status again after the last batch of changes. An ignored folder is one line.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 300 ms                                                                                                                         |
| Mail history        | Each engine keeps the mail that crossed it for a day. It drops the oldest messages first and unacknowledged letters last. At a limit of the profile, it drops whole shards, the room logs before the agent ledgers. One thread writes the shards; a change that comes when the queue is full is not saved, and its shards show the count of such changes. A read or `mail.clear` waits instead ([Pager](mail.md#history)).                                                                                                                                                                                                                                                                                                                                                   | 24 hours; 512 messages or 1.5 MiB for each address; 512 records or 1 MiB for each room; 64 rooms; 32 MiB; 1,024 queued changes |
| Search              | The engine reads only text files up to a size, and stops after a number of matches. Each connection has one search, which runs on one of the 8 requests and reads with more threads, at most 4 and at most half of the cores; 16 files at most wait in memory for the matcher, and the matches wait for the next page of the client. A new search, `search.cancel`, the end of the connection, and 30 seconds with no request for a page stop it. Quick Open keeps only the best files of each worktree in memory. The engine keeps the list of the files of each watched worktree of git, as text with 4 bytes for each path: 100,000 paths of 30 bytes take about 3.4 MB. A list goes after 5 idle minutes or the last full watch. Lists over 64 MiB end with their reads. | 1 MiB, 2,000 matches, 4 threads, 16 files, 30 seconds, 100 Quick Open files, 5 minutes, 32 idle watches, 64 MiB per list       |
| Diff                | The diff of the diff views finds the changed lines in a limited number of steps for each diff: each line that the patience diff reads, and each diagonal and each line of a snake of the diff of Myers, which looks for a limited number of edits in each part. The diff of characters takes a group of changed lines up to a size. After the steps, each part that is left is one change of whole lines, so the diff of any text ends in a time that its size sets. The limit is a count and not a time, so a text gives the same diff on each device ([Design](../conventions/design.md), "Editor", rule 5).                                                                                                                                                               | 2,000,000 steps; 1,000 edits; 16,000 characters                                                                                |

### Transfer limits

Each [transfer connection](peers.md#transfer-connections) has one active request, one folder cursor and one open file for reading.\
After 60 seconds without use the engine closes the idle cursor or file.\
A page has at most 128 entries.\
A list stops after 100,000 entries.\
A transfer job MUST count skipped entries in its limit of 100,000 entries and descend at most 64 folders.\
A batch can read or write up to 64 files of at most 16 KiB each, with at most 64 KiB of path text in all.

One job runs per remote desktop window.\
The system picker opens at the time of the command, even while a transfer runs.\
Only a confirmed selection or a native drop joins the queue.\
Only the current job opens a transfer connection.\
Selected siblings share the open handle of their parent while they wait.\
The desktop can prepare at most 64 small files in a batch.\
Within a download batch, it syncs and checks the origin of at most four files at once.\
It publishes the results and reports errors in batch order.\
The desktop ends a download batch before a name held by a part and after a final name ending in `.part`.\
This lets the user download both `model` and `model.part` in either order.\
A larger file runs alone. The desktop keeps a bounded part in memory and writes a `.part` file to disk.\
The app core reports progress at most once per 120 ms during a file, with immediate updates for questions and queue changes.\
The notification list shows up to 20 issues per page.

A connection can hold two open uploads, including a file that waits for a name decision.\
The engine MUST try to remove an unfinished upload after 60 seconds without use.\
After a late name conflict it keeps the sealed file for up to 15 minutes from the first conflict.\
An expired upload needs a new transfer.\
If removal fails at expiry, the connection keeps up to two error messages for the next requests with those upload IDs.\
It releases the file handles and MUST NOT retry removal.\
The file size and each offset use unsigned 64-bit counts.\
There is no smaller limit on the full size of a file.

The client starts at 8 KiB and waits for each answer before it sends another part.\
A part can grow to 1 MiB of file data.\
Three small requests give the shortest round trip on the open connection.\
The client estimates the rate in Base64 bytes from the time above that delay.\
It uses the second highest rate of the last 16 samples to tolerate jitter.\
A long delay can limit the next part even before older samples leave the window.\
After six consecutive answers more than 12 ms late, or an answer faster than the measured round trip, the client measures the delay again.

For two seconds after terminal input through `session.write`, the client aims for 12 ms on the wire.\
After two seconds of quiet, it aims for 94 ms to use more of a slow link.\
Terminal output alone MUST NOT start or extend the short budget.\
The client ignores a single focus or cursor position report for this decision.\
The request gives only the bytes, so an identical paste or key sequence looks like a report.\
Other automatic replies and combined writes count as input.\
The terminal receives the same bytes in all cases.\
A key changes the next budget at once.\
It cannot interrupt a part already on the wire.\
A change of rate, scheduling or network delay can make the actual time longer.

### Pasted images

A [terminal image upload](protocol.md#terminal-image-upload) starts with up to 8 KiB.\
The app core uses the same rate control as a file transfer, on the terminal connection.\
An upload can have up to 16 MiB of PNG data.\
The engine accepts one still image of at most 8,192 pixels per side and 16,777,216 pixels in all.\
On a worker it checks the PNG through the last row and the end marker.\
A header alone can describe an image that the receiving program cannot read.\
The decoder has an 8 MiB allocation limit and skips text and color profiles.\
The engine does not allocate a full decoded image.

Each connection can have two unconfirmed uploads.\
Discard each one after 60 seconds without use or 180 seconds in all, on cancellation, or when the session or connection ends.\
A session can hold 256 files and 64 MiB, including the full reserved sizes of unfinished files.\
All engines of the user that share the cache can hold 4,096 files and 256 MiB in all.\
Reserve space under one file lock.\
Refuse a new image at the limit so that a program can still open each earlier path.\
A confirmed file stays until the session ends, even while the desktop is closed.

On Windows the cache is `terminal-images` under the per-user endpoint in local app data.\
It inherits the access control list of the profile folder.\
On macOS and Linux the cache is `vvorkflow-terminal-images` in the user cache directory.\
The engine checks the owner and private directory permissions and creates files with mode `0600`.\
Each live engine holds a shared lock.\
Only an engine that gets the exclusive lock on startup can remove files left by a crash.\
It removes only regular files with the generated names.\
Until removal these files count against the shared limits.

### Scrollback

Each engine MUST share a 256 MiB scrollback budget across its sessions.
The engine charges the stored cell data, color and style runs, row storage with spare capacity and an allowance for combining text and extended attributes.
Unused cells at the end of a line take no cell storage.
The active and alternate screen rows, queues, temporary screen frames and allocator overhead are outside this budget.
Process memory can exceed the budget.

The engine checks the total after each read of terminal output, resize, clear or change of the requested line count.
Concurrent reads can exceed the budget until these checks run.
The engine removes the oldest eligible line first across sessions.
It protects up to 1 MiB of each session's history and keeps the whole line at that boundary.
The requested line count and the 32 MiB frame limit still apply.
On Linux with glibc, the server requests at most eight allocation arenas before the engine starts its worker threads.
This keeps the threads of a terminal burst from leaving a separate heap for each worker.
An explicit `MALLOC_ARENA_MAX` or `glibc.malloc.arena_max` setting takes precedence.
When the last session releases its state after the total reached 8 MiB, the engine asks the Windows process heap, macOS or glibc on Linux to return unused pages.
The allocator and the operating system decide how many pages to release.

## Office preview limits

The desktop app reads at most 64 MiB of one revision for each [document preview](files.md#document-pages).\
The Office parser accepts up to 4,096 entries in an archive, 16 MiB per entry and 64 MiB of uncompressed data in total.\
Worksheet limits include 100,000 rows, 250,000 cells, 32 MiB of owned UTF-8 data and 64 MiB of JSON.\
The image decoder has a budget of 32 MiB. The timeout for a worker request is 15 seconds.\
These limits apply to individual operations. They do not cap the total memory of the process.

The desktop build emits the parser and renderer workers as scripts of the app.\
Both the development server and the app core give each worker the policy in `apps/desktop/src-tauri/office-worker.csp`.\
It allows local code and resources. It blocks remote requests and nested workers.\
The worker holds incoming messages until it checks that the policy blocks a script from a data URL.\
The built-in viewer does not start a macro, follow a document link or fetch a remote font.\
A hidden tab drops its renderer. The active query can keep the snapshot so the tab can open again without a second transfer.

## Workspace resume limits

One `workspace.resume` takes one open request slot.
The session list has a two-second deadline that includes time in the ordered terminal queue.
After the workspace opens, all repository reads share a separate two-second deadline.
At most four run at a time for a request.
They use the engine's existing blocking worker pool.
A read that finishes late keeps its worker permit until it exits and cannot send a second reply.
The client can read deferred sections separately.

The state limit stays at 16 MiB.
The engine counts the encoded JSON reply, including the envelope, against 32 MiB.
It MUST keep saved state whole and apply the [overflow rules](protocol.md#workspace-resume).

## Desktop display values

The base engine keeps at most 32 MiB of [display values](protocol.md#desktop-display-values) in memory.\
The limit includes 256 KiB for the index, keys, revisions and space for the response envelope.\
Each encoded value can use at most 1 MiB.\
The complete JSON answer to a window on its first render MUST fit in 1 MiB, including settings, engine names and window claims.\
If the display data does not fit, the page uses its live reads.\
If the settings and catalog alone are too large, the page reads them separately.\
The store keeps the base engine and up to 64 saved engines.\
A source key has 1 to 128 ASCII letters, digits, hyphens or underscores.\
Each list keeps up to 20 recent workspaces, the same limit as the engine.\
The list of terminal profiles of each engine can have up to 256 entries.\
The local inventory can name up to 4,096 files, 64 programs and 64 plugins.\
A full store still accepts removals.\
The store MUST NOT write the values to disk or keep file contents, credentials, terminal screens or message bodies.

## Agent launches

An agent launches a terminal only through `vv ide`, on the local mail endpoint of its engine, and only as the owner allows in the launch policy ([Protocol](protocol.md#ide-actions-of-agents)).

1. The policy is in the private file `agent-launch.json` beside `listener.json`, the catalog of the models is in `agent-catalog.json` beside it, and the commands of the agent programs are in `agent-commands.json` beside it ([IDE actions of agents](workbench.md#ide-actions-of-agents), rule 6).\
   On macOS and Linux, the folder belongs to the user, the engine makes it with mode 0700, and each file is 0600.\
   Each read and each write first checks the folder and each folder above it: the folder MUST NOT be a link, and no other user can change it; then a read refuses a file that is a link (`O_NOFOLLOW`) or that other users can read.\
   A file in a folder that fails the check never loads, also at the start of the engine.\
   An isolated endpoint has its own settings folder, so it keeps its own copy.\
   No such file is ever in a project or in the settings of a workspace.
   The files `agent-usage-claude.json`, `agent-usage-codex.json` and `agent-usage-agy.json` have the same protection.\
   A managed engine keeps them beside `listener.json`.\
   Without `--app-settings`, the server uses the `standalone` subfolder of the engine's local data folder for this OS user, including for a local forward.\
   The profile key for the projects root, the standalone folder and the build kind selects a subfolder there.\
   This choice affects only usage reports.\
   An isolated endpoint without settings MUST NOT use the user's data folder.\
   Each file holds one versioned report with at most 128 allowance windows.\
   The engine MUST reject a file over 64 KiB, an unknown version or a report with an invalid provider, label, time or number.\
   In a desktop profile, only the primary engine can replace these files.\
   A failed write leaves the report available in memory.
2. The policy is off by default.\
   It allows 1 to 4 launched sessions at once, 2 by default, and approves each profile: `claude`, `codex`, `agy` and `shell`.\
   An agent profile lists its models and its efforts, with a default of each in its list; `shell` has no model and no effort.
3. A model ID has 1 to 128 bytes, matches `^[A-Za-z0-9][A-Za-z0-9._:/@+\[\]-]*$`, and so never begins with `-`; a profile has at most 32 models.\
   An effort has 1 to 32 bytes and matches `^[a-z][a-z0-9_-]*$`, but is never `true`, `false`, `inf` or `nan`.
4. A failed read of the catalog never replaces the last good read in the file; its error and the stale mark are in memory only.\
   A read of an agent program keeps at most 1 MiB of its output and 64 KiB of its errors, and drops the rest as it reads it, so a program that prints more takes no more memory; the program dies after 10 seconds.
5. The engine refuses a launch when the policy is off, when the profile is not approved, when the model or the effort is not in its list, and when the caller is not one verified terminal at depth 0.\
   A launched session has depth 1, which the session keeps, not its environment, so `/clear`, `/resume` and a nested agent in it launch nothing.
6. The engine counts the live launched sessions of all its engines, also those of an earlier engine during a handover, and checks the count and the gap under the one lock of the session starts, so two launches never pass the check together.\
   At most 4 launched sessions run at once, whatever the policy says, and an accepted launch comes at least 3 seconds after the last one.\
   A terminal of the user does not count as a launch, but each session counts toward the limit of 64 sessions.

7. The CLI and the engine MUST require a first prompt of 1 to 4096 UTF-8 bytes for an agent.\
   A shell launch MUST have no prompt.\
   The CLI reads at most 4097 bytes for `--prompt -` and rejects a larger prompt or invalid UTF-8.\
   The only allowed control characters are tab and line feed.\
   The selected shell starts a private helper whose command contains no prompt text.\
   The helper passes the prompt as one program argument and removes its launch variables from the environment of the child.\
   Only the launch record in the caller's ledger keeps the text.
8. On Windows, the engine finds a program name without an extension, such as `codex`, as a shell does: the first `.exe`, `.cmd` or `.bat` file in `PATH` and in the folders where the agents install themselves.\
   A program path without an extension gets the first of these files that exists.\
   The standard library starts a batch program (`.cmd` or `.bat`) through `cmd.exe`, with each argument escaped, and `cmd.exe` runs a line of at most 8191 characters.\
   Before it starts a terminal, the engine MUST refuse a line feed in the prompt of a batch program, and a line longer than 8191 characters.\
   The error MUST NOT show the prompt, and it MUST ask for a shorter prompt or a native program.\
   A native program takes each prompt of 1 to 4096 bytes.
9. On Windows, the helper waits for the agent and exits with its exit code.\
   When the agent handles a Ctrl+C event, the helper and the shell keep the terminal until the agent exits.\
   A PowerShell profile also exits with the code of the agent after a Ctrl+C.\
   Known limit: after a Ctrl+C, `cmd.exe` asks whether to end a batch program when its agent exits, as in any terminal.

## Linux engine update limits

The CLI accepts a manifest of at most 64 KiB, checksums and individual signatures of at most 8 KiB each and packages of at most 64 MiB each.
The archive expands to at most 128 MiB including headers and padding.
Only the three expected regular files can occur, each once.
The installer sets mode 0755 on the executable and 0644 on the template and license.\
Each HTTPS request has a ten-second connection limit and a two-minute total limit.
The client follows at most five redirects on port 443 among `github.com`, `release-assets.githubusercontent.com` and `objects.githubusercontent.com`.

## Security

| Subject       | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Status                   |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| Access        | Remote access is off by default. Direct connections use mutual TLS and per-device permissions. The optional loopback listener uses a token for the app and a separate key for mail. The owner controls network exposure.                                                                                                                                                                                                                                                                                                                 | Testing (M31)            |
| Paths         | A request can reach only the folders that the user opened, and [verified worktrees](workspaces.md#projects-root) of their repositories. The engine reads the folders through directory handles, and runs git only with the git directory that it found when the folder opened. It also reads and writes the workspace files that the user opens, and the state of the workspaces in `.vvorkflow/state/` in the projects root ([Workspaces](workspaces.md#workspaces)).                                                                   | Done (M9)                |
| Projects root | The engine also lists the [projects root](workspaces.md#projects-root) and makes new projects in it, through a directory handle. A remote client can open only the projects in it.                                                                                                                                                                                                                                                                                                                                                       | Done                     |
| Installs      | Only **Settings > Plugins** on the local engine can start a mail plugin command.                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Done                     |
| Commands      | The user presses Enter for a suggested command. The plugin buttons send a fixed command and Enter to a new system shell.                                                                                                                                                                                                                                                                                                                                                                                                                 | Done for the engine (M4) |
| Previews      | The Markdown preview removes HTML and scripts from the document. Of raw HTML, only the address, the text alternative and a limited size of an image count, by the rules of a Markdown image. It blocks remote images by default, and the user can allow them for each document. A link opens outside the app only with `http`, `https`, or `mailto`, and the app core checks it again. The libraries of the formulas and the diagrams run in a worker with no network, and only elements of a list show ([Block worker](#block-worker)). | Done                     |
| Files         | A request reads and writes only in the open worktrees, through their handles, and never in a `.git` entry at any depth or in any letter case, which it also never makes; a write also refuses a file with a second name. A Git list or a Git request has no path in `.vvorkflow` or in a nested checkout. A write needs the version that the client read. A delete goes to the trash. A file from the file scheme of the app core is only an image or media, and never a document.                                                       | Done                     |
| Drops         | A local copy takes only paths from the native drop of that window. A remote upload takes a single-use token and targets an open worktree. Neither replaces an entry. Both exclude links, special files and Git data. The limits are 100,000 entries and 64 folder levels.                                                                                                                                                                                                                                                                | Done                     |
| Sessions      | A session runs as the OS user of the engine. Local owner access, a loopback token or a direct grant for `terminal` gives a shell as that user. The shared projects limit the file requests and the starting directory of a session, but `terminal` with `files.read` also opens a file outside them, only to read it. The OS controls shell commands.                                                                                                                                                                                    | Done (M4)                |
| Mail history  | The mail history is on disk only in shards that ChaCha20-Poly1305 encrypts. The key is in Windows Credential Manager, or in a private file on macOS and Linux. An agent cannot read a room log, or change or delete the history ([Pager](mail.md#history)).                                                                                                                                                                                                                                                                              | Done                     |
| Updates       | The [standalone engine packages](../conventions/release.md#linux-engine-packages) use the desktop signing key. The Linux CLI verifies each update on request. Debian packages require manual installation. The app installs only an update that comes over HTTPS from GitHub Releases, and whose signature the public key in the app verifies. Without that key, the app does not check for updates ([`release.md`](../conventions/release.md)).                                                                                         | Done (M8)                |

### Block worker

A worker of the page runs the libraries that draw a block of a Markdown document ([Formulas](../conventions/design.md#formulas), [Diagrams](../conventions/design.md#diagrams)).\
The text of a document can come from anybody, so the worker has no way out, and it cannot stop the window.

1. The app core sends the script of the worker with its own content security policy, `default-src 'none'; script-src 'self'` (`apps/desktop/src-tauri/block-worker.csp`).\
   Tauri gives the policy of the app only to a page, and a worker takes its policy from its script.\
   The policy of the page does not change.
2. The worker tests its policy before each library, and draws nothing without it.\
   So a formula in the tests of the real app on Windows, Linux and Android fails when the header is missing, and the check of the app core on macOS starts a worker for the same test.
3. Before the code of a library runs, the worker removes from its scope and its prototypes each name that is not on a list (`lock-down.ts`), such as `fetch`, `WebSocket`, `navigator`, `Worker` and `eval`.\
   A text cannot become code.
4. The page gives the worker a time for each block, and ends it after that time.\
   A worker that has no work ends after 30 seconds.\
   A worker also ends after any block exceeds a limit, so the next block starts with a new worker.
5. Before a block draws, the web UI stores a mark with a hash of its source, and removes it after the block shows or fails.\
   The app opens its tabs again at each start, so a block with a mark waits for **Draw again**, and one document cannot end each start of the window.\
   The mark of a diagram includes its language, so the same text in another language can still draw.\
   A change of the theme keeps the same mark.\
   The mark never has the text.\
   A close during a drawing leaves a mark too, and one **Draw again** clears all marks.
6. The window checks the SVG text of a diagram again, because an SVG image can stop the window too: short dashes on a long line and wide lines over the whole picture take seconds in WebKit.\
   `diagramPicture` counts them with the limits of the table and refuses the picture before the browser reads it.
7. For DOT, the worker checks the source before it parses it and the number of nodes and edges before layout.\
   It counts each pair in a group of edge targets before it expands that group, even for a repeated edge of a strict graph.\
   Only text, sizes, shapes and directions reach the drawing code.\
   DOT and Mermaid share the time and picture limits and the budget of the document.

| Limit                                  | Value                                                     |
| -------------------------------------- | --------------------------------------------------------- |
| Source of a formula                    | 5,000 characters                                          |
| Macros that a formula expands          | 5,000 of the library; 300 in all with an own macro        |
| Text of a macro of the document        | 150 tokens, and each parameter one time                   |
| Size of a TeX length                   | 20 em                                                     |
| Elements of a formula                  | 5,000; two times more for each fraction around an element |
| Elements side by side in a row         | 500                                                       |
| Depth of the elements                  | 40                                                        |
| Elements of the formulas of a document | 20,000, counted the same                                  |
| Source of a Mermaid diagram            | 50,000 characters                                         |
| Parts of a Mermaid diagram             | 1,000 nodes, 1,000 links and a depth of 50                |
| Source of a DOT graph                  | 16,384 UTF-16 code units                                  |
| DOT syntax tree                        | 4,096 nodes and a nesting depth of 8                      |
| Parts of a DOT graph                   | 80 distinct nodes and 128 pairs of edge targets           |
| DOT name or label                      | 160 UTF-16 code units and at most 4 lines per label       |
| SVG text of a diagram                  | 200,000 characters and a depth of 200 elements            |
| Dashes of the lines of a diagram       | 300,000, and one dash pattern of 1 pixel or more          |
| Widths of the lines of a diagram       | 50,000 pixels in all                                      |
| Largest side of a diagram              | 8,000 pixels; a larger one shrinks                        |
| Pictures of the diagrams of a document | 1,000,000 characters                                      |
| Time of one block                      | 3 s, and 20 s for the library to load                     |
| Time before a worker with no work ends | 30 s                                                      |
| Answers that a window keeps            | 8 million characters; the oldest go first                 |

These limits come from a search for slow and large inputs, and are not a proof.\
The search used nested fractions, roots, tables, accents and macros in Chromium and WebKit.\
It also used each macro of the library, repeated up to the largest source: the slowest formula took about 0.2 s.\
Inside the limits, no input of the search stopped the window for more than 0.6 s on the computer of the owner.\
In the real app on Windows and Linux in CI, the largest documents of the search added at most about 200 MB to the window, which stayed under 480 MB.\
On Android, the window stayed under 400 MB after all of these documents, one after the other.

The [diagram checks](https://github.com/vulpes-facility/vvorkflow/pull/532) scroll through 40 large requirement diagrams and three documents of 120 diagrams each.\
The checks count both pictures and blocks that show the source and a reason.\
The checks measure the renderer before a forced collection.\
They use the peak working set on Windows, peak resident memory on Linux, samples of proportional memory on Android and the peak physical footprint on macOS.\
These observations give a baseline for each system. They do not set a memory limit.

These points stay open:

- An engine of a browser can have an error in its worker, its MathML or its JavaScript that these layers do not stop.
- The worker is in the process of the page.\
  A library that takes all memory in less than the time limit can still end the window; then rule 5 stops the next start.
- The worker can use its processor time until the time limit, and it can measure time.
- The browser decides when it gives back the memory of a picture that left the view.\
  Before the document budget, a scroll through 120 diagrams of the largest size reached 1.1 GB in Chromium and 1.6 GB in WebKit.\
  The same document as plain text took about 430 MB and 540 MB.
- Chromium keeps the names `TEMPORARY` and `PERSISTENT`, which are two numbers.
