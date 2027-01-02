# Files, search and Git

## Find a file or a command

Press `Cmd+P` on macOS or `Ctrl+P` on Windows and Linux to open a file by name or path.\
Add Shift to open the command palette.

In a text editor, press `Ctrl+G` to go to a line.\
Press `Alt+Left` on Windows, `Ctrl+Alt+-` on Linux or `Ctrl+-` on macOS to return to a previous location.

In a Markdown file, press `Cmd+Shift+V` on macOS or `Ctrl+Shift+V` on Windows and Linux to open the preview.\
Press the same keys again to return to the editor.\
When an image of the preview does not show, its place tells the reason and the path of the file.\
The image shows by itself when the file is there.\
Images from the internet load only after you select **Load remote images**.\
The preview also shows the images of `<img>` and `<picture>` in a document, and no other HTML.

To draw a diagram, use a fenced code block with the language `mermaid` or `dot`.\
In DOT, use `digraph` and `->` for arrows, or `graph` and `--` for lines.

````markdown
```dot
digraph Build {
  rankdir=LR
  Edit -> Test -> Publish
  Test -> Test [label="Retry"]
}
```
````

The DOT preview supports boxes, ellipses, circles and diamonds.\
For subgraphs, ports, images or HTML labels, it shows the source and the reason.\
PlantUML stays as code.

Select **Open larger** to zoom in, **Show source** to read the code or **Copy source** to reuse it.\
You can also use `$x$`, `$$x$$` or a `math` block for a formula.\
Diagrams and formulas work offline.\
If a block exceeds a [limit](../architecture/limits.md#block-worker), the preview shows the source and the reason.

To change a shortcut, open **Settings** and select **Hotkeys**.\
Search by command or key combination, then focus the hotkey field in that row and press the new keys.

## Read a large text file

On the desktop, select **Open** to read a text file larger than 4 MiB in the same tab.\
Use the arrows to move between parts, or enter a part number and press Enter.\
**Last part** shows the end of a log. The toolbar shows the byte range.\
If the file changes, select **Reload** to read the current part again or **Last part** to go to the new end.

The parts are read-only. You cannot save a part, compare it with a Git revision or jump to a line number.\
If the file becomes small enough, it opens in the editor again.

## Move and copy files in Explorer

Select more entries with `Cmd+click` on macOS or `Ctrl+click` on Windows and Linux, and a range with `Shift+click`.\
Then select **Cut** or **Copy**, and **Paste** within the same worktree.\
You can also use `Cmd+X`, `Cmd+C` and `Cmd+V` on macOS or `Ctrl+X`, `Ctrl+C` and `Ctrl+V` on Windows and Linux.\
The app asks for a new name only when a name is already in use.

Drag the entries to a folder to move them, or hold `Option` on macOS or `Ctrl` on Windows and Linux while you drag to copy them.

## Use linked worktrees

Create and remove linked worktrees with Git or another external tool.\
Explorer shows each available checkout under its project, including checkouts in other folders.\
When a project has linked worktrees, a house icon marks its main worktree, and a branch icon marks each linked one.\
Point at the row to read which one it is and its full path.\
A new checkout starts collapsed.\
Expand it to read its files and see its Git status.\
A remote window shows only checkouts that the device can access.

Select the eye on a worktree or **Hide from Explorer** in its menu to leave it out of Explorer, Search, Quick Open and the Source Control list.\
Open files, drafts and terminals stay open.\
Select the crossed-out eye on the project to see its hidden worktrees.\
Select the crossed-out eye on one worktree to bring it back.

Drag a worktree above or below another in the same project, or use **Move up** or **Move down** in its menu.\
You can also move projects in a writable workspace file.\
Each computer keeps its own worktree order and visibility, including for a single folder.

## Search and replace

Open Search with `Cmd+Shift+F` on macOS or `Ctrl+Shift+F` on Windows and Linux.\
Use **Filters** to select a worktree or folder, include `**/*.{ts,tsx}`, exclude `**/*.test.ts`, or include Git-ignored files.\
Press `Shift+Enter` for a line break.

Review the matches before you confirm **Replace All**.\
The app skips files with unsaved edits or changes since the search.

## Review and commit changes

Press `Ctrl+Shift+G` to open Source Control.\
Select a worktree, inspect each diff, stage or unstage files, and commit the staged changes.

- Select a file under **Changes** to compare the index with the saved file.\
  Select it under **Staged Changes** to compare HEAD with the index.\
  Use the file icon to edit the file.
- In a diff for a modified text file, choose **Select lines**.\
  Check individual changes or a complete hunk and select **Stage selected lines** or **Unstage selected lines**.
- Select a commit under **Recent Commits** to see its full message, ID, parents and changed files.\
  Select a file to compare it with the first parent.\
  Choose **Graph** to see merges and branch tips.
- To compare two commits, select one commit and choose **Set as comparison base**.\
  Then select another commit and a changed file.

Source Control shows the current branch of the selected worktree.\
Use GitHub Desktop or the Git CLI to create or switch branches.\
Select another worktree to inspect it without switching branches.\
Git runs on the engine computer and uses its Git configuration.

## See the history of a line

In the editor, put the cursor on a line to see its author, date, commit and current branch.\
Hover over the note to see the commit summary, full ID and local branches that contain the commit.\
Click the note to see line history, commit details and file revisions.\
Click a mark beside a changed line to open the comparison with HEAD.\
Git does not record which branch the author used to make the commit.

## Open a file in another app

In the Explorer, right-click a file or press Shift+F10 to open its menu.\
In the Explorer, these actions are available only with the local engine.

- **Open in default app** opens the file on disk and keeps unsaved edits in vvorkflow.
- To choose another app, select **Open with…**.\
  On macOS, select an app in the **Open with** submenu or select **Other…**.\
  On Linux, the chooser needs a desktop portal with OpenURI version 3 or later.
- To see a file or folder in its parent folder, select **Reveal in Finder** on macOS, **Show in File Explorer** on Windows, or **Show in File Manager** on Linux.

A [file link in a terminal](terminals.md#open-files-from-the-output) has the same actions.

## Preview PDF and Office files

The desktop app opens PDF, PPT, PPTX, DOC, DOCX, XLS and XLSX files in a read-only tab.\
You can preview local and remote files of up to 64 MiB without installing an office suite.\
The layout can differ from the source. Some fonts, objects and charts can look different or be missing.\
An encrypted file or a workbook with too many cells can fail to open.

In a workbook, select a sheet from **Sheet**. Use the arrow keys to move between cells.\
Enter text in **Find in workbook** and press Enter to go to the next result on a visible sheet.

In the page view, use Left and Right to turn pages.\
When a page is wider than the view, these keys scroll across the page.\
Up, Down, Page Up and Page Down scroll the page first. At the top or bottom, press the key again to turn the page.\
The page number and search fields keep their usual keys.

Select **Two pages** to see pages 1 and 2 together, then 3 and 4, and so on.\
At 100%, both pages fit in the view. An odd last page appears alone. The arrows move one pair at a time.\
Enter a page number or search for text to select a page in a pair.\
Select **Two pages** again to see only that page. The tab keeps its layout, page, zoom and scroll position.

If LibreOffice is installed in its usual location on the computer running the desktop app, you can also select **Preview with LibreOffice**.\
This command converts a temporary copy to a PDF of up to 64 MiB. Use it only with a file you trust.\
Select **Use built-in preview** to return to the original viewer. The app also returns to that viewer when the file changes.
