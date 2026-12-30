# Search and Git

[Architecture](../architecture.md) / [Roadmap](../roadmap.md)

## Search

1. The Search view of the side bar finds text in each open worktree that the user has kept in [Explorer](workbench.md#worktree-visibility-and-order), with the request `search.text`.\
   Its params are `{worktree, query, matchCase, wholeWord, regex, folder, include, exclude, includeIgnored}`, and its answer is the first page of the search, `{search, matches, done, truncated}`.\
   The search goes on after the first page, and `search.more {search}` answers the next page, until the page with `done`.\
   A page answers when the search ends, or when it has matches and 100 ms passed since the page before it, so the first matches show before the search ends.\
   Between two pages the search goes on, and keeps its matches for the next page, at most the 2,000 of rule 4; a search that no client asks a page of for 30 seconds stops, and then uses no processor time.\
   The matches of a file are on one page.\
   A connection has one search: a new `search.text`, `search.cancel {search}`, the end of the connection, and 30 seconds with no request for a page stop it, and its last page then has `done` and `truncated`.\
   `search.more` for a search that is not the search of the connection is refused (`notFound`).\
   Each match has `{path, version, line, column, preview, start, length}`: the line from 1, the column of the match in the line from 0, and the match in `preview`, a part of the line of at most 200 characters on each side of the match.\
   Each column, start, and length counts UTF-16 code units, as the web UI does.
2. The query has 1 to 1,000 characters.\
   As a regular expression, it uses the syntax of the Rust crate `regex`, which takes linear time, so no query can stop the engine.\
   A query that is not a valid expression is refused (`invalidArgument`), with the reason.\
   Shift+Enter inserts a newline.
   The matcher uses LF for a line break, including CRLF in a file.
   A match MAY span lines.
3. The files of a worktree of git are those that `git ls-files --cached --others --exclude-standard` lists, so the folders that git ignores are left out.\
   **Include Git-ignored files** removes `--exclude-standard`.\
   That command walks the whole worktree for the untracked files, about a second for 100,000 files, so the engine keeps the list of each worktree that a client watches, which Quick Open and the search share (`crates/vvorkflow-engine/src/file_lists.rs`).\
   Each change of the watch makes the list stale, and the next use lists the files again, whole, so a new untracked file and an edit of `.gitignore` show at once.\
   The requests that need the list of one change of the watch at the same time share its listing, and a request after a later change MUST NOT wait for an older listing, because it can miss a new file.\
   A request that stops leaves its listing, and when the last one leaves, the engine kills its git process.\
   A list that no request used for 5 minutes goes, and so does a list of more than 64 MiB after its requests ([Limits](limits.md)).\
   The engine drops the file list when the last full watch ends.\
   A desktop window keeps up to 32 recent worktree watches for 5 minutes after Quick Open or Search closes, so a second search can reuse unchanged lists.\
   Hidden worktrees MUST NOT get or keep a search watch, also while Explorer shows their rows for restore.\
   The first list and the first page of matches MUST NOT wait for the watch to start.\
   Until the first answer, the desktop starts a search watch only for the first worktree.\
   It then starts the others in the background.\
   Without a full watch the engine answers from a fresh list and discards it.\
   It remembers only the names of up to 32 such worktrees for a later start.\
   If a full watch starts within 5 minutes, its worker lists the files again to include changes since that first read.\
   Only this watched list can serve a later request.\
   With ignored files included, each use lists the files again.
   The folder is a relative path.
   The include and exclude fields take comma-separated globs, such as `**/*.{ts,tsx}`.
   A name without a slash matches at any depth.
   Exclusions take priority.
   The files of a plain folder are each file of the folder, with no `.git` entry in each letter case.\
   The engine reads each file through the handle of the root, follows no symbolic link, and reads only a regular file of at most 1 MiB.\
   A plain folder gives its files as the engine walks it, one folder at a time in the order of the names, so the search starts before the walk ends.\
   At most 4 threads, and at most half of the cores, read the files ahead of the matcher, which takes each file in the order of the paths.\
   It leaves out a file that has a NUL byte in its first 8 KiB, and it decodes the rest as UTF-8, with a replacement for each byte that is not.
4. The engine stops at 2,000 matches, and then sets `truncated`.
   A search has no limit of files: the limit of the matches, the limit of the size of a file, and the stop of a search bound its work.
5. The web UI searches the selected worktrees one after the other, and shows the matches in a tree, by worktree and by file, as each page comes.\
   A new search makes the answers of the last one stale, and stops it.\
   A match opens its file in a tab, with the match selected.\
   A click opens the preview tab of the active group, a double-click keeps the tab, and a click with Alt, or Option on macOS, opens a normal tab to the side ([Tabs](workbench.md#tabs), rules 8 to 10 and 21).\
   The menu of a file or a match, which a right-click, the Menu key or Shift+F10 opens, has **Open**, **Open to the side**, and the actions on the path of a tab of a file ([Tabs](workbench.md#tabs), rule 16).\
   Only the rows in the scroll area of the side bar, and a margin around it, render, so that a search of 2,000 matches draws with no long frame; the space of the other rows keeps the height of the tree.
   The tab stop of the tree always renders, and the keys that move to a row that did not render render it first.
   Each row tells its place among the rows of its level with `aria-posinset` and `aria-setsize`, because assistive technology does not see the rows that did not render.

6. Replace All requires a complete result set, an explicit confirmation and the file version from the search.
   Each `search.replace` request replaces the nonempty matches in one file.
   Regex replacements accept capture references such as `$1`.
   Each file is a separate write.
   A failure leaves successful writes in place and the app reports the skipped files.\
   Since protocol 18, `search.replace` answers the matches of the file after the write, `{search: 0, matches, done: true, truncated}`, which the engine finds in the written text in memory, with no new walk of the worktree.
7. While Replace is open, each match has a **Replace** button, which replaces that match with no confirmation: `search.replace` with `index`, the place of the match from 0 among the `count` matches of the file.\
   The engine replaces only that match and keeps the line endings of the file.\
   It counts the matches of the file up to `count`, so it refuses the request when the file has fewer matches (`invalidArgument`), and when the version changed (`conflict`).\
   A file with more matches, after a search that stopped at its limit, still takes the replacement; Replace All needs exactly `count` matches.\
   While the pages of a search still come, the buttons are not available, because the results still change.\
   The view takes the matches of the answer in the place of those of the file, and leaves out a file with no match left; this also works when the search stopped at its limit.\
   The focus goes to the match at the same place in the file, or else to the file that takes its place, or the file before it, or else to the query.\
   A file with unsaved edits is skipped with **Unsaved edits.**, as in Replace All.\
   The button is in the tab order only on the row of the tab stop of the tree, after the row.
8. **Show Search** (`mod+Shift+F`) takes the selection of the editor with the focus, or else of the main editor of the active tab, as the query, as VS Code does (`getSelectionTextFromEditor`), unless the focus is already in the Search view.\
   A selection of 1 to 1,000 characters, also of more than one line, becomes the query, with its line breaks as LF, and escaped as `regex::escape` escapes it while **Use regular expression** is on, and the search runs at once.\
   An empty or a longer selection keeps the query, which the view selects with no new search.\
   **Replace in files** (`mod+Shift+H`, the key of VS Code) does the same and opens Replace; the focus goes to **Replace with** when the query has text, and else to the query.\
   **Clear search results**, in the header of the view and in the palette, with no default key, stops the search, and clears the query, the results and the report; the filters stay, and the query gets the focus.
9. Quick Open lists the best files of the same visible worktrees for its text, with one request, `search.files {worktrees, query}`.\
   Its answer is `{files}`: at most 100 files of all the worktrees, the best first, each with `{worktree, path, score}`.\
   The engine ranks each file of the search of each worktree, as rule 3 gives them, with no limit of files.\
   The score is 0 for the name, 1 for the start of the name, 2 for a part of the name, 3 for a part of the path, and 4 and the place after the last letter, in UTF-16 code units, for the letters of the text in order in the path.\
   The engine compares in lower case, with `/` for `\`, and with no space at the ends of the text, and leaves out a path that does not have the letters of the text in order.\
   Between equal scores, the shorter path comes first, then the worktree that the request names first, then the earlier path.\
   The engine keeps only the best files of each worktree, in a bounded heap, and checks only those through the handle of the root: a listed file that is gone or is not a regular file gives its place to the next one.\
   A new `search.files` on the connection stops the list before it, which the engine then refuses (`failedPrecondition`).\
   For a watched worktree, each text after the first ranks the list that the engine keeps (rule 3), with no new listing.\
   The web UI asks again for each text after a pause of 50 ms in the typing, so fast typing does not list the worktrees for each key.\
   It keeps the list of the text before until the new one comes, and Enter then waits for the list of the text and opens its first file.

## Source Control

On Windows, Git commands that the engine starts MUST NOT open a console window.\
This includes folder and worktree discovery, status after a file change, history, comparisons, and index changes.\
The engine starts Git as a helper ([Child processes](engine.md#child-processes)).\
Status checks MUST skip optional index writes so that a check does not trigger another worktree refresh.\
The engine MUST keep the input, output, and errors of these commands.\
This rule does not apply to a terminal session or to **Open in external terminal**.\
The console setting does not change device access or the behavior on macOS and Linux.

The Source Control view reads `git.state` for one open worktree.\
Its list MUST leave out hidden worktrees even when a tab of one is active.
The response includes the current branch, HEAD and the index and working tree status of each changed path.
Each list of paths from Git, which are `git.state`, `git.status`, `git.commitFiles` and the files of a search, has only the paths of the worktree.
So it leaves out a path with a `.git` name, each path in a nested checkout, and, when the projects root is the worktree, each path in `.vvorkflow`.
The revision of `git.state` covers only the paths in the response.
Each Git request that takes a path refuses such a path (`permissionDenied`).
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
A click on a changed path opens its comparison as the preview tab of the active group, and a double-click keeps the tab ([Tabs](workbench.md#tabs), rules 8 to 10).
A click with Alt, or Option on macOS, opens the comparison as a normal tab to the side ([Tabs](workbench.md#tabs), rule 21).
The menu of a changed path, which a right-click, the Menu key or Shift+F10 opens, has **Open changes**, **Open changes to the side**, **Open file**, **Stage** or **Unstage**, and the actions on the path of a tab of a file ([Tabs](workbench.md#tabs), rule 16).
A deleted file has no **Open file** and no reveal, because its file is not there.

The same view shows up to 40 commits reachable from HEAD with `git.history`.
Graph mode also includes local branches and remote tracking branches in topological order.
A commit opens a modal dialog with its details: the full message, the full ID, the author, the date, the parents of a merge, the comparison range, and the changed paths.
The list does not move.
**Set as comparison base** in the dialog of one commit makes the dialog of a second commit show the paths that differ between them.
A path closes the dialog and opens its read-only comparison.
These actions MUST NOT change branches or contact a remote.
The entries of `git.history` carry the full message, and an earlier engine that omits it shows the summary.
The dialog reads up to 2,000 paths with `git.commitFiles`.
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
A stage or an unstage runs under the lock of the changes of the engine.
A commit checks the revision under that lock, and then runs outside it, because a hook of Git or the signing of the commit can wait for a long time.
So the reads and the writes of the files go on while a commit runs.
Until the commit ends, the engine refuses each other `git.update` of the worktree with `failedPrecondition` and the reason, a Git hook or the signing of the commit.
An external branch switch invalidates the previous revision even when both branches point to the same commit.

The editor requests `git.blame` after a change to the current line, document, tab visibility or watched Git data.
It waits 220 ms after the last event and drops stale responses.
The engine uses the unsaved text when supplied.
Otherwise it checks the saved file version before it runs Git.
Select the line note, or run the command **Show the line history**, which has no default key, to read its commit, the history of the original line at that commit or revisions of the current file path.
The gutter marks additions, changes and deletions in the live text against HEAD.
Click a mark to inspect the comparison.
The line note belongs to the editor view and never enters the document.

## Editor navigation

**Go to line** opens the line input of the current text editor.
**Go back** (`Alt+Left` on Windows, `Ctrl+Alt+-` on Linux, `Ctrl+-` on macOS, as in VS Code) returns to a previous editor position in the same workspace.
From a tab that does not show the editor of the current position, such as a media file, a diff or a terminal, it returns to the current position, which the user left.
From the editor of the current position, it returns to the position before it.
**Go forward** (`Alt+Right` on Windows, `Ctrl+Shift+_` on Linux and macOS) returns to the position that the last Go back left.
Only a new position clears the positions to go forward to.
The position that Go back or Go forward shows is not a new position, and neither is the cursor that the tab of its file shows before it.
The app keeps up to 100 locations in each list in memory and skips worktrees that have closed.
Changing workspaces resets the lists.
The commands appear in the command palette and support custom shortcuts, and Go back and Go forward also in the View menu.
The back and forward buttons of a mouse (`button` 3 and 4 of a `MouseEvent`) run Go back and Go forward at their release, from each part of the workbench, as in VS Code.
The workbench MUST prevent the default action of `mousedown`, `mouseup` and `auxclick` of these buttons, so that the webview never goes back in its own history.
It MUST NOT prevent the default action of their `pointerdown`, because WKWebView then sends no `mouseup`.
While a page of a browser tab has the focus, the buttons run no command, so that the page keeps them for its own history; an open dialog also stops the commands, as it stops their keys.
`mouseNavigationAction` in `apps/desktop/src/pages/workbench/model/mouse-navigation.ts` maps the buttons to the commands.
`apps/desktop/e2e/workbench.spec.ts` checks the buttons in the browser engines, and `apps/desktop/e2e-app/system-input.test.ts` checks the real buttons in the app on Windows, only on a runner of CI.
Go to line, Show the line history, Find, Replace and Toggle word wrap act on the main editor of the active tab, as their keys in that editor do.
In a diff, Find and Replace act on the editable side.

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

## Integrated Git review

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
