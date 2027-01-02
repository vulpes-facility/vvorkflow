# File access

[Architecture](../architecture.md) / [Roadmap](../roadmap.md)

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
| `worktree.watch`   | `{worktree, registrationsOnly?}`              | `{}`                     |
| `worktree.unwatch` | `{worktree}`                                  | `{}`                     |

M5 adds three error codes: `conflict`, the state is not the state that the client read; `notText`, the file is not text; and `tooLarge`, the file is larger than the limit of the request.

### Paths

1. The `worktree` of a request is the path of an open worktree on the machine of the engine, as `folder.open` answered it; a client never reads it as a path of its own machine.\
   Each other path is a plain relative path in that worktree, as [`conventions/engine.md`](../conventions/engine.md) says, and it MUST NOT be empty.\
   The engine does each request through the handle of the worktree, and never opens a path of the request as an absolute path.\
   It opens that handle for the request, and refuses a folder that is no longer the one that the user opened ([Engine](../conventions/engine.md), rule 3).
2. Each path and each name in the protocol is the exact name, as UTF-8.\
   A listing and the git status leave out a name that is not valid UTF-8.\
   `folder.open` refuses a folder whose path is not valid UTF-8 (`invalidArgument`), and leaves out a worktree of its repository whose path is not valid UTF-8.\
   The engine never puts a replacement character in a name, so two entries never have one name in the protocol.\
   Inside the engine, each path that git writes, such as the path of a worktree or of a git directory, keeps its exact bytes; the engine leaves out a path that is not UTF-8 only in its answers.
3. The engine refuses each request of this section for a `.git` entry at any depth of a worktree, and for each path in it (`permissionDenied`).\
   This rule also applies to a `.git` name that does not exist yet, so no request can make a `.git` entry, and to a folder with no repository.\
   The engine compares each name of the path, and each name after the symbolic links in the worktree, with `.git` in each letter case.\
   It also compares the entries that the request reaches through its handles:\
   the engine refuses when the entry, or a folder above it in the worktree, is the same entry of the file system as the `.git` entry of its folder.\
   So a symbolic link, and another name of the file system for that folder, such as a short name on Windows, are refused too.\
   `directory.list` has the same rule for its folder, and leaves out each `.git` entry in each letter case.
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
   With `expected`, a file that already has the text of the write passes with no write, so a save that the client sends again after it lost the answer gets the version of its text, and not a false `conflict`.\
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
   The question stays, with its answers disabled, until the write over the file ends, and a new `conflict` asks again.\
   An answer to a save is about the text of that request: the edits that the user made after it stay unsaved.
8. A save with no edit writes the bytes that the engine read: the web UI keeps the line endings and a byte order mark of the text.
9. From M5, a message to the engine has at most 32 MiB, because the JSON of a text of 4 MiB can have 24 MiB.\
   Each reader of a connection takes a message of that size.
10. `git.show` answers the text of a file in the commit `HEAD` of its worktree, and its version, for the diff.\
    It has the limits and the errors of `file.read`.\
    A file that is not in that commit, and a repository with no commit, answer `notFound`: the diff then shows each line as new.\
    Each other error, such as `notText`, shows as an error in the place of the diff, and never as an empty text.

### Read a large text file

If the first read of a desktop file returns `tooLarge`, **Open** can show the working file in read-only parts.\
The query keeps the size refusal and checks the revision with a zero-length read on later changes.\
A file at or below the edit limit returns to the normal read.\
A failed refresh of an open editor keeps its full text and edits.\
A restored draft takes priority over the reader. A save or a read of `HEAD` cannot offer this action.

The reader has only a range port. It uses [Ranges](#ranges) or `file.readCopyRange` with the token of an outside file.\
It reads a 64 KiB part with up to three preceding bytes and one following byte to keep a UTF-8 character or CRLF together.\
It refuses invalid text and NUL in the part. It never passes a part to the editor, diff, Markdown parser, undo history, save or draft backup.\
A failure to refresh keeps the visible part and the scroll position.\
Navigation stays on one revision until **Reload** or **Last part** reads the current bytes and revision together.\
If an offset is past the new end, the reader checks the size and moves to the last part.\
It tries at most three parts per action, even if the file keeps growing.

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
   The web UI reads the revision again, and makes a new URL for a file that changed, when the window gets the focus and when the tab of the file shows again.\
   For an image, it does this also after a change that the watch of the worktree tells ([Changes](#changes), rule 6).\
   So an image of a Markdown preview that was missing shows when its file appears.\
   In a folder that git ignores, no watch tells the change, and only the focus or the tab does.
4. The app core answers only a read request for such a URL, only with `file.readRange`, and off the thread of the web UI.\
   For a request with a range, it answers 206 with at most 1 MiB from the start of that range, and with `Content-Range`, `Accept-Ranges`, and the size, as the asset protocol of Tauri does; the web UI asks for the next part.\
   For a range that is not in the file, it answers 416.\
   For a request with no range, it answers the whole file when it has at most 64 MiB, and an error for a larger one.\
   It reads at most two whole files at a time, each into one buffer of its size.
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

### Document pages

The desktop reads an immutable snapshot from a worktree through the [range requests](#ranges).\
A renderer supplies the number, size, text and drawing of the pages.\
Only the PDF adapter loads PDF.js and owns its loading and drawing tasks.\
The page reader owns the keyboard, search and layout. It commits a single page or a consecutive pair together.\
An active view has at most two visible canvases. They share a limit of 16,777,216 pixels, with at most 8,192 pixels on each axis.\
A new draw cancels a previous draw. A hidden tab drops the renderer.\
The workspace keeps the selected page, the optional two-page layout, zoom and scroll position. It does not keep the snapshot, canvases or search results.

The desktop reads a PDF or one of six Office formats, up to 64 MiB per file.\
The app core checks the container header of an Office file. A normal read returns the original bytes.\
The Office adapter loads the parser for the selected type and transfers a copy of the snapshot.\
Word documents and presentations use the page reader. A workbook has a separate viewport with a sheet selector, a cell selection and a search of the visible sheets.\
A slide search uses the text of each shape, up to 1,048,576 characters per shape.\
The Word adapter joins the text runs of each source paragraph, including words split by a font change or a soft line break.\
A paragraph or a table cell starts a new line in the page text.\
The Word adapter keeps explicit tab runs.\
A line break has a source index but no drawing run.\
For each source paragraph it skips the ranges of deleted text and text moved to another position.\
It infers a break only from a remaining gap in the indices together with a change of line.\
If separate deletions reuse the same change ID, author and time, the parser can miss a range and the page text can show an extra line break.\
The page text keeps at most one empty line between runs and can omit empty lines at the page edges.\
On a file change, the reader cancels the previous load and discards its results. A page search refreshes its matches without moving to the first result.

Only an explicit conversion request MAY run LibreOffice on a temporary copy.\
Its result goes to the PDF adapter. The query cache MUST NOT use the converted PDF as the original file.\
The PDF of a workbook keeps its own position while the tab is open. Its page number MUST NOT replace the sheet number.\
A file change or a workspace restore MUST NOT repeat the conversion. See [Office preview limits](limits.md#office-preview-limits).

### Transfer sources

1. The engine reads an Explorer transfer through the open worktree.\
   It checks the volume and each component from the handle of its parent.\
   It MUST NOT follow links, junctions or other redirects to a different name.\
   On Windows it checks the reparse tag on an open handle.\
   It accepts the known Cloud, OneDrive, Data Deduplication and Windows Overlay storage tags.\
   It refuses name surrogates, unknown tags and tags it cannot inspect.\
   A storage provider can still fail to supply the file content.\
   It reports links, special files, names outside UTF-8, Git data, the private folder and nested worktrees as skipped entries.\
   A skipped name is for display only.\
   The app core applies the same source checks to local uploads through a pinned handle of the selected parent.\
   For a native selection, the app resolves the destination folder or the parent of a selected file or upload once.\
   It checks the selected and resolved paths for protected folders and keeps the handle of the resolved folder.\
   This permits links above the selection.\
   The app MUST still refuse a link as the selected source, as the file to replace or inside the selected tree.\
   The system picker and a [native drop](#drops-from-the-system) are the only sources of local paths.
2. A read keeps one open regular file.\
   The engine checks the entry of the path, file identity, size, modification time and change time around each part, including the last.\
   It uses the same range reader as a copy of a remote file.\
   A change fails the file, and the client MUST discard the incomplete copy.\
   The engine releases the lock on worktree changes between checks.
3. With no reliable change time or on a volume with coarse or unknown timestamps, the source also compares a running SHA-256 digest with a second read through the same handle before it gives the last part.\
   Both passes use bounded buffers.\
   This check cannot give a snapshot against a writer that can repeat the same changes during both passes and preserve the timestamps.

### Transfer destinations

1. The engine checks the worktree, volume, protected folders and each parent component for an upload.\
   It applies the same link and reparse tag checks as a source.\
   The receiver MUST check each new name as one component on its own system.\
   It MUST create a new folder for each folder in the source.\
   It MUST NOT merge with an existing folder.
2. For each upload or download, including each file in a batch, the receiver creates a new regular file in the destination folder.\
   It uses `<name>.part`, for example `photo.png.part`.\
   If the name is in use, the receiver tries a different name, such as `photo.png.2.part`.\
   It shortens the base name to keep the suffix within the system limit.\
   It MUST create the entry exclusively through the open parent and MUST NOT write through a link.\
   Explorer shows these files like other files.\
   The reserved `.vvorkflow-copy-` name with 32 hexadecimal digits belongs to `entry.copy`.
3. The system supplies the same permissions as for any new file in that folder.\
   These include the group of a setgid folder and inherited access control lists on Unix and Windows.\
   An incomplete file has no Unix execute bits.\
   For an upload between Unix systems, publication can add the execute bits from the source, masked with `0111`.\
   For the owner, group and others separately, the receiver MUST set an execute bit only if the new file has the read bit for that class.\
   Downloads MUST have no Unix execute bits.\
   Neither direction copies special mode bits, ownership or source timestamps.
4. On a failure, cancellation or disconnect, the receiver MUST try to remove the unfinished file immediately.\
   Before deletion it checks the identity of the entry in the original folder.\
   It leaves a replacement in place and reports the name if cleanup fails.\
   If the connection ends without confirmation, the desktop reports the path or, if the name is unknown, the folder to check.\
   After a crash, forced exit or power loss, the user decides what to do with any remaining file.\
   Startup MUST NOT search for or remove these files.\
   Other users with access can read or change a growing file.\
   A writer can change a Unix directory entry between an identity check and a rename or removal.\
   The suffix cannot prevent an external program from opening the file.
5. The receiver checks the full size and syncs the file before it publishes a new name.\
   It checks the original parent again and uses a rename through handles that cannot replace an existing name.\
   It releases the worktree lock between parts and during the file sync.\
   A [small download batch](limits.md#transfer-limits) can sync and check the origin of several files together.\
   The receiver MUST publish files and report failures in the order of the batch.\
   A failed origin check discards only that file.\
   A system check that returns after cancellation or disconnection MUST NOT publish the file.\
   Files that the receiver published stay in place.\
   The receiver groups directory syncs where the system supports them.\
   A power loss can remove a recent directory entry.
6. Before the first file byte, the receiver checks permission to add an entry through the open parent.\
   On Unix it checks write and search access.\
   On Windows it requests the right to add a file or a subfolder.\
   The receiver MUST check access before each file.\
   If the folder is not writable, the notice tells the user to select another folder.\
   The receiver tests a rename without replacement on the first empty file in each destination folder.\
   If the volume cannot do this, the receiver MUST refuse the file before it receives the content.\
   This can affect removable disks, SMB shares and network storage.\
   The final rename remains the check that prevents replacement.
7. Only a single file from the system **Save** dialog can replace an existing regular file.\
   The app core keeps its handle, parent, name and revision.\
   It checks them again immediately before the rename.\
   On Windows only an approved replacement uses `FileRenameInformationEx` with `FILE_RENAME_POSIX_SEMANTICS` to keep that handle open.\
   If the file system refuses the operation, the app MUST keep the old file.\
   If the destination changed, the user MUST choose another name, skip the item or cancel.\
   A new name never gives permission to replace a file.
8. On Windows the app core writes the Internet zone to the empty `.part` file before the first download byte.\
   It runs Attachment Services on the complete file so the system can check the content for viruses.\
   On macOS the app core applies quarantine to the complete file.\
   Before publication it verifies the required mark and checks the identity and size of the file again.\
   On Windows the app MUST call `IAttachmentExecute::Save` even when a policy tells Windows to omit the zone.\
   After a successful call, the app MAY accept a missing stream only if the user or computer policy sets `SaveZoneInformation` to the DWORD `1` and the other setting is absent or agrees.\
   A read error, conflicting settings or a stream with the wrong zone cannot authorize an omission.\
   A Windows volume without named streams cannot keep the zone, so the app refuses that destination before it requests data.\
   If a required mark fails, the app MUST stop publication and apply the cleanup rule above.\
   Linux has no such mark.\
   A user can download a program.\
   The transfer MUST NOT open or run a download automatically.

### Changes

1. `worktree.watch` tells the engine that this connection watches an open worktree, and `worktree.unwatch` ends that; each one is safe to repeat.\
   The desktop keeps one registration watch for each open Git project, also when the user closes Explorer or collapses all the rows.\
   With `registrationsOnly: true` the engine watches the common directory and the registration files without a status read or a watch of the files of the checkout.\
   A full watch of the same worktree replaces that watch and includes its events.\
   Explorer reads the folders and shows the change marks of expanded worktrees only.\
   Tabs, drafts, the worktrees of live terminals, Agent files and the worktree selected in Source Control keep their full watches.\
   The desktop starts up to four watches at once.\
   A file tab, the status of an expanded row and Source Control that wait for a watch MUST get a free place before queued search watches.\
   When the worktree already has a queued search watch, the desktop moves that request forward.\
   Quick Open and Search keep full watches only for the visible worktrees in their scope.\
   Hiding a worktree also releases its recent search watch, even if it is still in the queue.\
   A tab, a terminal or the registration of the project can still need a watch of that worktree.\
   When the user closes either view, the window keeps up to 32 recent search watches for 5 minutes, the idle time of a file list ([Tools](tools.md#search), rule 3).\
   For other watches the desktop waits 750 ms after the last reader leaves, so that a row can open again without another watch.\
   The app stops the watches for checkouts that leave the active workspace.\
   The end of the connection ends its watches.\
   A watch holds the folder on Windows, so the user can rename or delete a folder only after its last watch ends.\
   Quick Open, Search and folder reads MUST start without a wait for the watch or Git status.\
   If a folder read starts before its watch is ready, the web UI reads that folder again after both finish, so that a change in the interval shows.\
   File tabs and Git status wait for their watch before the first read.\
   After `connection.closed`, a new engine can have no open folders.\
   When the engine answers, the desktop MUST wait for `folder.open` for the projects of the current workspace before it restores the watches.\
   The web UI then reads each path again because the changes in between are lost ([Protocol](protocol.md#protocol), rule 14).
2. The engine shares each type of watch of a worktree between its connections.\
   It does not watch the folders that git ignores.\
   On Linux, the engine removes the watches of a folder and its children when the folder moves, disappears or becomes ignored.\
   A new folder at the same path gets new watches.\
   It does not follow a symbolic link out of the worktree.
3. The engine collects the changes of 100 ms, and sends each connection that watches the worktree the event `worktree.changed` with `{worktree, paths, listingUnchanged?}`.\
   `paths` holds at most 256 changed paths, relative to the worktree.\
   The engine sets `listingUnchanged` only when all events in the change and the waiting message preserve the entry names and kinds.\
   These are changes of file data and, on Windows, modifications of a regular file that is not a reparse point.\
   A rename, creation, removal or uncertain event clears this flag.\
   `paths` is `null` when each path can be new: for more than 256 paths, when the system lost changes, when a folder was made, renamed, or deleted, when an ignore rule changed, and when the path of the worktree no longer leads to its handle.
4. A connection has at most one event that waits for each worktree: the engine adds the new paths to it, up to the limit, and never waits for a client.
5. The engine also watches the git data of the worktree, in the folders that git names: `HEAD`, the index, the references, and `packed-refs`, but not the objects.\
   The engine watches `info/exclude` in the common Git directory and reads the ignore rules again when that file changes.\
   The engine watches the common Git directory for the first linked checkout and the `worktrees` directory for registrations, moves and removals.\
   A change there sends `worktree.changed` with `paths` as `null`.\
   This watch gives a client no way to read the git data.
6. After an event, the web UI reads again: the folders of the Explorer that the paths are in, the open files and diffs among them, and, 300 ms after the last event, the git status.\
   With `listingUnchanged`, it skips only the folder reads because the names and kinds of the entries did not change.\
   This also applies to writes to a growing `.part` file.\
   A change of its name or its removal still updates the folder.\
   For `paths` as `null`, it reads again each folder that the Explorer shows, each open file and diff, the worktrees of the repository, and the git status.\
   It reads the revision of an image 300 ms after the last change of its file, or, for `paths` as `null`, of any path.\
   So a program that writes an image in many steps gives one new image, and the last image stays in its place until then.\
   An image that never has a pause of 300 ms between its writes keeps its last state until the writes stop.\
   A video or a sound does not read again after an event, so that it does not stop while it plays.\
   It does these reads a few at a time, in the limit of 16 open requests, and one read of a thing stands for all the events before it.
7. An open file with no unsaved edits takes the new text.\
   An open file with unsaved edits keeps them, and shows that the file changed on the disk as a [notice](../conventions/design.md#shell) of its tab, with **Use disk version**.\
   **Use disk version** replaces the edits with the text of the disk as one step of the undo history, and a save still asks before it overwrites the file.\
   The panes of a file and its diff show one text, so they take a new text or keep their edits together ([Tabs](workbench.md#tabs), rule 18).
8. Known limit: the system can refuse a watch, for example at the limit of inotify watches on Linux, and a change in an ignored folder sends no event.\
   So the web UI also reads all again when the window gets the focus, and reads an open file again when its tab shows.\
   The engine writes a refused watch to its log.

### Entries

1. `directory.create` makes a folder, and `file.write` with no `expected` makes a file.\
   Each one refuses a name that is there (`conflict`).
2. `entry.rename` gives a file, a folder, or a symbolic link a new path in the same worktree.\
   It uses an operation of the system that cannot write over an entry, and refuses a new path that is another entry (`conflict`), and a folder that moves into itself (`invalidArgument`).\
   A change of only the letter case of a name works: the new name differs from the old name only in the letter case, and names the same entry in the same folder.\
   Another name of the same file (a hard link) is another entry, also in another letter case, so a rename onto it is refused too, and both names stay.\
   A new path on another file system is refused (`failedPrecondition`); the engine does not copy and delete.
3. `entry.delete` moves a file, a folder, or a symbolic link to the trash of the machine of the engine: the freedesktop trash on Linux, also with no desktop, the Trash on macOS, and the Recycle Bin on Windows.\
   When the trash cannot take the entry, the engine refuses (`failedPrecondition`), and deletes nothing.\
   It never deletes for good.
4. A rename and a delete act on the entry itself: for a symbolic link, on the link and not on its target.\
   So the engine checks a link through its folder and its own name, and not through its target, which can be outside the worktree.\
   No request renames or deletes the worktree itself.
5. `entry.copy` copies a saved file or folder inside one worktree.
   The engine MUST refuse links, special files, Git data, nested worktrees, and a destination inside the source folder.
   It builds a temporary copy and publishes it with the same operation as a rename.
   A destination that already exists MUST remain unchanged.
6. The Explorer keeps the cut or copied entries while the view is open.
   On a file or folder, `mod+X` cuts and `mod+C` copies the selected entries ([Explorer](../conventions/design.md#explorer), rule 9).
   While the menu of a row is open, Escape MUST close only the menu, even before the menu gets the focus.
   With the focus on a row and no menu open, Escape cancels the cut or copy.
   After a successful paste with `mod+V` or the menu, a cut entry moves and the cut ends.
   A copied entry stays available for another paste.
   A paste and a drag into a folder run with no question ([Explorer drags](workbench.md#explorer-drags)).
   Only a name that is in use MUST ask for a new name, also for a copy into the folder of its entry, with a free name such as `name copy.ext` as the suggestion.
   In that question, **Skip** leaves that entry and goes on with the next one, and **Cancel** stops the entries that remain.
   The entries move or copy one after another, in the order of the tree, and another error stops the entries that remain.
   The engine never replaces an entry.
   Entries move and copy only inside one worktree, and a paste into another worktree tells why.
   A move MUST stop if a source tab has unsaved edits.
7. On a file or folder, Enter on macOS and F2 on Windows and Linux ask for a new name of the entry of the focus, also when more entries are selected.
   The menu has **Rename…** only for one selected row.
   **Move to trash**, Cmd+Backspace on macOS and Delete on Windows and Linux MUST ask once before they move the selected entries to the trash.
   The question names one entry, or gives the count of the entries and their first three paths.
   When the trash refuses an entry, the question stays open with the error and the entries that are not in the trash yet.
8. **Copy path** copies the path of each selected worktree, folder and file, as the app shows it.
   **Copy relative path** copies the path of each selected folder and file from its worktree, with slash separators, and the menu has it only when a folder or a file is selected.
   Neither action copies a repository.
   More than one path goes on more lines, one path on each line, in the order of the tree.
   **Find in folder** opens Search with the worktree and folder of the row and selects the query.

Status: `file.read`, `file.write`, and `git.show` are done (M5), in `crates/vvorkflow-engine/src/files.rs`, with the three error codes and the messages of 32 MiB.\
The web UI opens a text file of the Explorer in a tab, saves it with `mod+S` from the version that its edits started from, asks after a `conflict`, asks before a tab with unsaved edits closes, and reads an open file again when the window gets the focus and when its tab shows (Text, rules 6 to 8, and Changes, rule 8).\
Open changes in the menu of a tab of a text file opens its diff with the text of `HEAD` (Text, rule 10); a media file and a document have no Open changes, because they do not open in the text editor.\
Open preview opens the preview of a Markdown file, with its local images.\
`file.readRange` and the scheme `vvfile` are done (Ranges, rules 1 to 6): an image, a video, or a sound of the Explorer opens in the media viewer.\
`directory.create`, `entry.copy`, `entry.rename`, and `entry.delete` are done (Entries), in `crates/vvorkflow-engine/src/entries.rs`: the menu of a row of the Explorer makes a file or a folder and renames an entry, and a cut, a copy, a paste, a drag and a move to the trash act on the selected entries, the move to the trash after a question ([Explorer](../conventions/design.md#explorer), rule 9).\
The engine watches the worktrees in `crates/vvorkflow-engine/src/watch.rs` and sends `worktree.changed`.\
The web UI starts and ends watches in `apps/desktop/src/shared/api/worktrees.ts` and reads again after each change in `apps/desktop/src/pages/workbench/model/changes.ts`.\
A link of the Markdown preview with the scheme `http`, `https`, or `mailto` opens outside the app, through the command `open_link` of the app core, which checks the link again (`apps/desktop/src-tauri/src/links.rs`); the web UI has no permission of the opener plugin.\
The listener of rule 7 of Ranges is done for WebKitGTK, in `apps/desktop/src-tauri/src/media_listener.rs`, and the `app` job of CI checks an image, a video of one part, and a video of more than one part in the real app on Linux.\
The `app-windows` job checks the same media from the scheme in the real app on Windows: WebView2 plays them, so Windows needs no listener.\
The `app-macos` job checks a video of one part and a video of more than one part from the scheme on WKWebView, with the app core built with a page of the check in the place of the web UI (`apps/desktop/e2e-app/macos.test.ts`): WKWebView plays them, so macOS needs no listener.

### Drops from the system

1. Only a window that uses the local engine can call the inspection and copy commands for dropped paths.\
   The app core MUST take paths only from the native `Drop` event of that window or its workbench webview.\
   A browser tab in the window cannot give it paths.\
   A drag over the window shows the action of the zone without a file request ([Drops from the system](workbench.md#drops-from-the-system)).
2. Before it reads any path, `inspect_dropped_paths` MUST check that each name is an exact UTF-8 name from that drop.\
   The page can select some of the paths.\
   It cannot supply a different spelling, a child path or a path from another window.
3. Only a drop on a copy target keeps its paths after a successful inspection.\
   Before it asks the engine for the target folder, `import_dropped_entries` MUST check that each source was in that inspection.\
   A drop that the page ignores while it asks about a copy MUST keep the sources of the question.\
   A failed copy permits another try.\
   A successful copy, **Cancel**, or the next accepted drop ends the permission.\
   A change of engine or the close of the window removes both lists.
4. In a remote window the app core keeps the paths of the last native drop until a new drop, a change of engine or the close of the window.\
   The first accepted [upload request](protocol.md#explorer-transfers) takes that selection and consumes its token.\
   The page can choose only a target in a remote worktree.

### External apps and file managers

The [roadmap](../roadmap.md#roadmap) includes these actions in the Explorer menu for local worktrees (M10), and the menu of a terminal link has them too ([Links](terminals.md#links), rule 16).

1. **Open in default app** MUST open the selected file with the app that the operating system assigns to its file type.\
   The action MUST use the file on disk and leave unsaved edits in the editor.
2. **Open with…** MUST show the chooser of the system, which opens the selected file with the app that the user picks.\
   On Windows it is the "Open with" dialog (`SHOpenWithDialog` with `OAIF_EXEC`) over the window of the app, on a thread of its own with COM in a single thread apartment.\
   Windows 10 and later ignore the flags that would change the default app, so the chooser never changes it, and a cancel of the chooser is no error.\
   On macOS, **Open with** MUST list the application bundles from `NSWorkspace.URLsForApplicationsToOpenURL`.\
   The app core MUST check the selected URL against a new list for the file.\
   **Other…** MUST accept only the bundle that the user selects in `NSOpenPanel`.\
   On Linux, the app core MUST pass a file descriptor and `ask=true` to [OpenURI.OpenFile](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.OpenURI.html).\
   If the portal is unavailable or its OpenURI version is below 3, the menu MUST disable the action and show the reason.
3. **Reveal in Finder** on macOS, **Show in File Explorer** on Windows, and **Show in File Manager** on Linux MUST show the selected file or folder in its parent folder.\
   If the file manager cannot select the entry, the action MUST open the parent folder.

The actions open each type of local file as the operating system does.\
The app core MUST check that the entry belongs to an open local worktree, or that the token of a loose file holds, before it asks the operating system to open or show it.\
The Explorer MUST hide the actions for remote worktrees.\
The Explorer menu MUST show the actions only for one selected row: with more selected rows, it shows none of them, because each action opens or shows one entry ([Explorer](../conventions/design.md#explorer), rule 9).

The app core sends `entry.resolve` (protocol 6) to the local engine, or `entry.resolveLoose` (protocol 19) with the token of a loose file of a terminal link.\
The engine answers `entry.resolveLoose` only for a client on its computer, on the connection that got the token, while the token holds and the connection is open ([Paths of links](#paths-of-links), rule 7).\
An empty path selects the worktree itself.\
The engine resolves symbolic links through the handle of the worktree and checks that the root still names that folder.\
It refuses remote requests, paths outside the worktree, and paths in the git data.\
The operating system takes a path, so the time between the check and the operation has the same limit as a move to the trash ([Engine rules](../conventions/engine.md), rule 8).

On Windows, the shell does not read the `\\?\` form of a path, which the engine gives, in each of its calls: the "Open with" chooser refuses it with `E_INVALIDARG`.\
So each action MUST give the shell the plain form of the path, of a drive or of a share, by the path rule of the engine ([Normalize paths at each boundary](../conventions/engineering.md#normalize-paths-at-each-boundary), rule 4).\
A device is `CON`, `PRN`, `AUX`, `NUL`, `CONIN$`, `CONOUT$`, `COM0` to `COM9`, `COM¹` to `COM³`, `LPT0` to `LPT9` or `LPT¹` to `LPT³`, in any letter case, also with one or more extensions, such as `NUL.tar.gz`.\
The engine checks the same device names for files on Windows and for new projects on each system.
The app also uses this rule for the names of copies of remote files.\
A path with no such plain form MUST NOT reach the shell, which can simplify it again, and the action MUST tell this limit of Windows.

Status: done (M10), with **Open with…** on Windows, macOS and Linux.\
The `external_entry_apps` command lists the apps on macOS and checks the portal on Linux.\
The `open_external_entry` command in `apps/desktop/src-tauri/src/external_entry.rs` calls the system opener.\
The web UI has no direct permission to start an external app.

### Paths of links

The engine finds where the path of each link leads: a path in the output of a terminal, a link or an image of a Markdown document, the file that the user names for an [untitled tab](workbench.md#untitled-files), and the path of `vv ide open` ([IDE actions of agents](workbench.md#ide-actions-of-agents)).\
A client sends each path as the program or the document wrote it, and opens what the engine answers.\
It MUST NOT join or expand such a path itself, because only the engine knows the rules of its system, its home folder and the folders of its processes.

| Method         | Params                              | Result      |
| -------------- | ----------------------------------- | ----------- |
| `entry.locate` | `{base, paths, worktrees, outside}` | `{located}` |

1. `base` tells what the paths of the request are relative to.\
   One request takes at most 128 paths, such as all the paths of a line of a terminal or all the images of a document, and `located` has their answers in the same order.\
   A path of more than 4,096 bytes gets the answer `none`, and the other paths keep their answers.\
   The engine answers after 2 seconds at the latest ([Memory limits](limits.md#memory-limits)).\
   When one path takes more than half a second, a second thread finds the paths that are left, so one slow path removes no other answer.\
   Known limit: when two paths of a request are slow, or another request has the place of the second thread, the paths that no thread finished in time get the answer `late`.
2. For the base `terminal`, a path is absolute, starts with `~/`, or is relative.\
   The engine tries a relative path in each folder that it knows, in this order: `reported`, the folder that the shell reported last; the current folder of the foreground process of the terminal `session`; and `started`, the folder where the terminal started.\
   The first folder with an entry at the path wins, so a folder that a shell reported long ago hides no file.\
   The engine reads only the folder of the process, and never its arguments or its environment.\
   On Linux it reads `/proc/<pid>/cwd`, and on macOS `proc_pidinfo`.\
   Windows has no documented way to read it, so there the engine uses the two other folders.\
   A process that is gone or that belongs to another user gives no folder, and the engine uses the other ones.\
   Known limit: a terminal that an [earlier engine](engine.md#engine-versions) still holds after an update also gives no folder of its process, because the primary engine has only its own sessions.\
   For a device without the terminal permission, the engine does not read the folder of the process.
3. A path that starts with `~/`, or `~\` on Windows, names a place in the home folder of the user of the engine.\
   On Linux and macOS the home folder is `HOME`, and a missing, empty or relative `HOME` gives no link.\
   On Windows it is the profile folder of the known folders (`SHGetKnownFolderPath` with `FOLDERID_Profile`), not the `USERPROFILE` variable.\
   The engine joins the rest of the path to the home folder after its links, so a linked home folder works, and a rest with a root or a drive, such as `~//etc/hosts` or `~\C:\Windows`, gives no link.\
   `~user/` and a `~` alone are not expanded.
4. For the base `document`, a path is relative to the folder of the document, or to its worktree when it starts with `/`, as on GitHub.\
   The client first decodes the path of the URL, and removes its query and its fragment.\
   A `\` separates names as `/` does, and `..` can leave the worktree.\
   A drive, a share, `~` and the scheme `file:` have no special meaning in a document.\
   A document outside the open worktrees has no base, so its paths lead nowhere.
5. The engine finds an entry only in an open worktree that `worktrees` names, and decides by the entry that the path leads to after its links.\
   For a remote client, it decides from the text of the path before it looks it up, and then checks the entry, as for each remote path ([Shared workspaces](peers.md#shared-workspaces), rule 1).\
   The reach of a device with the terminal permission is each file on a volume of the engine computer ([Remote engine](peers.md#remote-engine), rule 5).\
   `entry.locate` requires `files.read` for a device.\
   The lookup has the rules of [Engine](../conventions/engine.md), rule 12.
6. The answer for a path is one of these:
   - `worktree`: an entry of a worktree of the request that the rules of an entry allow, also the worktree itself, with the worktree as the client opened it and the path in it;
   - `missing`: no entry is at the path, and the part of the path that exists leads into a worktree of the request, with the worktree and the path in it;
   - `loose`: a regular file outside the worktrees of the request, by an opaque token and the name of the file, only for a request with `outside`; the token reaches that one file, never its folder, its other files, git, a search or a watch;
   - `none`: one answer for each other path, such as one that does not exist outside the worktrees, that the client does not reach, that has a `.git` name, that is in the private folder `.vvorkflow` of the projects root, or that is not a file or a folder;
   - `late`: the engine did not find the place in time.\
     A client MUST NOT keep it as an answer: the next request asks again, and a click tells the reason.\
     A preview asks again by itself for a late image, after 2, 4 and 8 seconds, and then tells that it cannot read the image.\
     After that, only a new question for another reason asks again, so a drive that never answers gets no endless questions.\
     An image that has its place keeps it when a later answer is late.

   The answer never holds the absolute path that the engine found, so it never tells the home folder or a folder out of the reach of the client.\
   `entry.openLoose` tells the real path of the file that the user opens, which its tab shows.

7. The connection keeps each token of a `loose` answer, under the admission of the connection.\
   A token ends after 10 minutes, after a contraction of what the engine shares, when the connection ends, which a change of the grants of the device also does, and when the file changes, by its revision; a token that no longer holds goes at its next use.\
   A connection keeps at most 64 tokens, and a new one ends the oldest.
8. A client MUST set `outside` only for a link that the user can click.\
   An image of a document loads with no click, and `vv ide open` comes from an agent, so the two never reach a file outside the open worktrees.
9. A click on a link of a Markdown document opens the file in a tab, or shows the folder in the Explorer.\
   A file outside the open worktrees opens as one of a terminal link does ([Files outside the worktrees](#files-outside-the-worktrees)): after the question with its full path in a window of the local engine, and only to read in a window of a remote one, because the text of a link can differ from its path.\
   No link of a document opens another app by its extension, and a link that opens nothing tells the reason in the status bar.
10. An image of a document shows only from the worktree of the document.\
    The preview finds the images of the document in one request and reads them again when the window gets the focus or the connection comes back, as each folder of the Explorer.\
    A `missing` image tells its path in the worktree, so it shows when its file appears.

`Engine::locate_entries` in `crates/vvorkflow-engine/src/locate.rs` is the only code that reads such a path.\
`locateLinks` in `apps/desktop/src/shared/api/engine.ts` asks it, `terminalFileLinks` and `openDocumentLink` in `apps/desktop/src/pages/workbench/model/file-links.ts` open the answers in the workbench, and `linkedEntry` in `apps/desktop/src/pages/android/model/document-link.ts` opens them on Android.\
`crates/vvorkflow-engine/tests/locate.rs` checks the rules, and `apps/desktop/e2e/terminal-links.spec.ts` checks the links of a terminal and of a document.

### Files outside the worktrees

A window opens a file outside the open worktrees in a tab from a link of a terminal ([Links](terminals.md#links), rules 11 and 16) or of a Markdown document ([Paths of links](#paths-of-links), rule 9), and a window of the local engine also from the save of an [untitled tab](workbench.md#untitled-files).\
A window of a remote engine only reads such a file, and a device reaches it only as [Remote engine](peers.md#remote-engine), rule 5, says.\
The tab reaches that one file by the token of `entry.locate` or `file.createLoose`, and never its folder, its other files, git, a search or a watch.

| Method             | Params                    | Result                   |
| ------------------ | ------------------------- | ------------------------ |
| `entry.openLoose`  | `{token}`                 | `{path, kind}`           |
| `entry.closeLoose` | `{token}`                 | `{}`                     |
| `file.readLoose`   | `{token}`                 | `{text, version}`        |
| `file.writeLoose`  | `{token, text, expected}` | `{version}`              |
| `file.createLoose` | `{path, text, worktrees}` | `{token, name, version}` |

1. In a window of the local engine, a link that opens a tab, by a click or by **Open in tab** in its menu, MUST first show one question with the full path of the file as plain text, and **Open** and **Cancel**.\
   The web UI gets the path with `entry.resolveLoose`, and the question shows its plain form.\
   **Cancel** has the focus first, so a key that the user meant for the terminal opens nothing.\
   Nothing keeps the answer: each new file asks again in the window.\
   A file that a tab of the window shows already shows in that tab, with no question.\
   A window of a remote engine opens the file with no question, because its tab only reads.\
   Only a click of the user opens a file outside the worktrees: an image of a Markdown document and a command of an agent never do.
2. **Open** sends `entry.openLoose`, and then opens the file in a tab by its type: the editor for a text file, with **Toggle Markdown preview** for a Markdown file, and the media viewer for an image, a video or a sound.\
   A PDF and an Office document do not open in a tab. Their links follow [Links](terminals.md#links), rules 11 and 16.
3. The engine answers these methods only on the connection that got the token.\
   For a client on another computer, it answers `entry.openLoose`, `file.readLoose` and `entry.closeLoose`, and refuses `file.writeLoose` and `file.createLoose` (`permissionDenied`).\
   The editor of that client is thus read-only, also for a device that may change files, and has no **Replace** and no save.\
   A change of the grants of a device ends its connection, and each token with it.\
   The engine also checks the grant and the file of a token again at each read.\
   `file.readLoose` and `file.writeLoose` take only a token that `entry.openLoose` opened, and answer `notFound` for each other token.\
   They have the limits and the errors of `file.read` and `file.write` ([Text](#text)): a write needs `expected`, writes into the file that is there, and refuses a file with more than one name.\
   The engine opens the file through its folder, and refuses a file that is not the file of its check (`conflict`).
4. An opened token has no time, and is not one of the 64 tokens of a connection ([Paths of links](#paths-of-links), rule 7).\
   A connection keeps at most 64 opened tokens, and a new one ends the oldest opened one.\
   The token holds while its path leads to the same entry of the file system, by its volume and file index or its device and inode, outside the worktrees that the client named.\
   So a change of the bytes keeps it: the tab reads the file again, and a save after a change by another program asks as for a file of a worktree ([Text](#text), rule 7).\
   The token ends with `entry.closeLoose`, which the web UI sends when the last pane of the file closes, with a new file at the path, also when the old file comes back later, and with the connection.\
   In a window of the local engine, a tab whose token ended tells that it no longer reaches its file, and the user opens the file again from the terminal.\
   A window of a remote engine loses its connection more often, so a read of its tab that finds no token looks up the path of the tab again with `entry.locate`, with each check of a new link and the grants of that time.\
   When the tab closes during that lookup, the web UI also closes the new token.\
   The tab then shows the file that is there, also a new one, because it only reads.\
   A path that leads to another real path or to nothing keeps the error.
5. The app core reads an image, a video or a sound of such a tab with `file.readCopyRange` of the token, from a URL of the scheme `vvfile` that names the token, the name and the revision, as it reads a file of a worktree ([Ranges](#ranges), rules 3 to 5).\
   The name gives only the media type.
6. No watch reaches the file: the tab reads it again when its tab shows and when the window gets the focus.\
   A Markdown preview of the file shows no image of its folder and opens no link to a file, because the token reaches no other file.
7. The state of the workspace does not keep such a tab, and no [workspace backup](workspaces.md#workspace-backups) keeps its edits: the tab drops at a restart, and **Reopen closed tab** does not open it again.\
   So a switch of the workspace and a close of the window MUST ask about its unsaved edits, also when the backup keeps the other edits.\
   The tab closes with its workspace.
8. A line above the content of the tab MUST show the full real path of the file, because the text of a link can name another place, such as through a symbolic link.\
   In a window of a remote engine, it starts with "Read-only: outside the open folders".\
   Of the path items of a tab menu, the tab has only **Copy path**, as a user instruction has ([Tabs](workbench.md#tabs), rule 16).
9. `file.createLoose` makes a new file with the text at an absolute path that the user chose in the save dialog of the system for an [untitled tab](workbench.md#untitled-files), and keeps its token as `entry.openLoose` keeps one (rule 4).\
   The engine MUST make the file only when no entry is at the path (`conflict`), also no link with no target.\
   It refuses a relative path, a name that the engine does not take ([Paths](#paths)), a `.git` name, a folder that does not exist (`notFound`), the private folder of the projects root, and a folder that is not on a drive of this computer, such as a share or a network drive, by the rules of a shared project (`permissionDenied`).\
   It refuses a path in an open worktree of `worktrees` (`invalidArgument`), because the client makes such a file with `file.write` and no `expected` version.\
   A file that is there takes `entry.locate`, `entry.openLoose` and `file.writeLoose`, after the question of the save dialog.\
   The user chose the path in a dialog of the system, so no question of the app asks before the save, and the tab opens the file with no question.

Known limit: a program that puts a new file in the place of the file, as an editor that saves to a temporary file and renames it does, ends the token.

`OutsideFileDialog` in `apps/desktop/src/pages/workbench/ui/file/outside-file-dialog.tsx` asks, `OutsideFileBar` in `apps/desktop/src/pages/workbench/ui/file/outside-file-bar.tsx` shows the path, `remoteLooseFiles` in `apps/desktop/src/pages/workbench/model/remote-loose-files.ts` finds the file again after a lost connection, `looseFile` in `apps/desktop/src/pages/workbench/model/files.ts` reads and writes through the token, and `apps/desktop/src/pages/workbench/ui/workbench-page.tsx` opens and closes the tabs.\
`LooseFiles` in `crates/vvorkflow-server/src/loose.rs` keeps the tokens, and `Engine::read_loose`, `Engine::write_loose` and `Engine::create_loose` in `crates/vvorkflow-engine/src/locate.rs` read, write and make the file.\
`apps/desktop/e2e/terminal-links.spec.ts` checks the question, the tab, its save and its close, and the tab of a remote window.\
`crates/vvorkflow-engine/tests/locate.rs`, `crates/vvorkflow-server/tests/server.rs` and `crates/vvorkflow-server/tests/client.rs` check the reach of each client and the rules of a new file.\
`apps/desktop/e2e-app/app.test.ts` opens a text, a Markdown file and an image of a remote engine in the real app.

### Copies of remote files

A file of an engine on another computer opens in an app of this computer only as a copy that the app core makes and checks: on the desktop from a terminal link ([Links](terminals.md#links), rules 11 and 16), and on Android from its sheet.\
The Explorer keeps its actions for local worktrees, and the file manager never shows a copy.\
On macOS, the **Open with** submenu probes the file and lists handlers with an empty file that has the name of the copy in a private temporary folder.\
The app removes the folder after the lookup.\
Only a choice starts the download, also after **Other…** returns, and the app checks a listed handler against the checked copy before launch.\
On Linux, the menu checks the portal before a download and sends a read-only descriptor for the checked copy only when the user selects **Open with…**.\
The desktop and Android share the classifier, the names, the cache and the checks of each launch; only the mark of origin (rule 4) and the openers are of each system.

1. The app core MUST read a copy only through the engine, by the parts of `file.readCopyRange`, for an entry of an open worktree or the loose file of a token ([Paths of links](protocol.md#paths-of-links)).\
   A probe reads the first 64 bytes, with the name, the size, the revision, the execute bit and the generation of the connection; each part of at most 1 MiB of a download then has that revision and that generation, and only a `conflict` or another generation starts the read once more.\
   The engine gives no path.\
   The menu of a link and the Android sheet run the probe before a download, so they tell why a file does not open before the user picks it.
2. One classifier checks the original remote name, the first bytes and the Unix execute bit before the app changes the name.
   - The app MUST NOT open a **program** from another computer.\
     Each client checks the last extension against the same lists for Windows, macOS, Unix, Android and portable programs, in any letter case.\
     The lists include scripts, shortcuts, installers, packages, disk images, configuration profiles, system tools and saved searches.\
     They also include native Office add-ins (`xll`, `wll`), Remote Desktop connections (`rdp`), Excel query and interchange files (`iqy`, `slk`) and Windows themes (`theme`, `themepack`, `deskthemepack`).\
     Thus `report.pdf.exe`, `disk.dmg`, `address.webloc` and `query.search-ms` are programs.\
     With any name, the app also refuses a Windows program (`MZ`), a Windows shortcut (`4C 00 00 00 01 14 02 00`), an ELF file, a Mach-O file, a universal Mach-O file with a plausible count of architectures, or a script (`#!`) by its first bytes.\
     The app refuses a folder and a file with the execute bit set.\
     On a system with no execute bit, the name and the first bytes decide.\
     The refusal of a program is a rule of the app on a file in reach, so it is `failedPrecondition` with its reason, and a client MUST show that reason.\
     `permissionDenied` stays for a refusal of the access of the device, for which the Android app shows how to check the permissions of the device on the PC.
   - An **office document that can hold macros**, such as `docm`, `xls` or `odt`, opens with the mark of its origin on Windows and macOS (rule 4).\
     The same rule applies to Access databases and projects (`accdb`, `accde`, `mdb`, `mde`, `ade`, `adp`).
   - Each **other file** opens as a copy.
3. The copy keeps the original extension exactly: the part after the last dot of the name, also after a dot at its start, as Windows reads it, so `.bashrc` copies as `file.bashrc` and `.exe` is a program.\
   The classifier reads a name with no trailing dots and spaces, as Windows runs `evil.exe.` as `evil.exe`.\
   In the part before the extension, the characters that no system allows in a name become `_`, a name of a Windows device and a leading dot get a `_` before them, trailing dots and spaces go, and an empty part becomes `file`.\
   A name whose extension would change, as one with a space or a character out of `[A-Za-z0-9]` in it or one longer than 16 characters, gets no copy, so a copy never opens as another type than the one that the classifier saw.
4. Before it opens a copy, the app MUST apply the origin checks of the system.\
   A failed check blocks the launch.
   - On Windows the app calls `IAttachmentExecute::Save`, which can run the virus scanner.\
     The source is `about:internet` because an engine has no HTTP or HTTPS URL and a name with no dot maps to the Local intranet zone.\
     The app checks the Internet zone (`Zone.Identifier`) with the same [policy exception as a download](#transfer-destinations).
   - On macOS the app applies quarantine (`NSURLQuarantinePropertiesKey`) and reads it back through a new file URL.
   - Linux and Android have no such mark.
5. The copies are in the cache folder of the app, in a folder for each engine and workspace key, and each copy is in a new private folder of its own, created exclusively, with its file created exclusively in it.\
   On Unix the folders are 0700 and the files 0600; on Windows they keep the access of the local app data folder of the user.\
   The copies of an earlier run of the app go at its start.
6. A remote file gets a copy only up to 256 MiB, which the app core checks before the read and with each part.\
   All copies and running reads together keep under 1 GiB: a read reserves the size of its file, and the copies that were used least recently go first when the total needs their place.\
   A cancel or an error frees the reservation and deletes the folder, and a read that finds a new size reserves again.
7. A copy opens again for 24 hours after its read, only for the same engine, workspace, place and revision of the file, on the same connection to the engine.\
   Each launch, also of a copy that the app has, probes the remote file again after the mark of the copy (rule 1), under the current policy of the engine: the name, the revision, the size, the execute bit, the class of the first bytes and the generation MUST be those of the copy.\
   Then the app core checks that the app did not remove the engine since the start of the open, that the copy has the size and the time of change of its read, and that its first bytes give its class, which is not a program; a check that fails reads the file again or refuses.
8. A removal of the engine deletes its copies, and a read that runs during the removal keeps no copy.\
   A revocation of the access refuses the next read, and a change of what the engine shares ends the connection, so no old copy opens after either.\
   A copy cannot recall the bytes that an app of this computer already read, and neither can a revocation.

Status: done on Windows, macOS and Linux, with the copies in `apps/desktop/src-tauri/src/remote_copies/`, which Android also compiles, and the quarantine of macOS in `remote_copies/provenance/macos.rs`.\
The media type of a copy comes from a table of extensions, for the intent of Android.\
The [Android confirmation sheet](android.md#workspaces-and-files) shows the refusal before a download and sends a checked copy to the viewer with a temporary read grant.
