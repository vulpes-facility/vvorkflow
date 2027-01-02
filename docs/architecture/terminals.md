# Terminals

[Architecture](../architecture.md) / [Roadmap](../roadmap.md)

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
   It can name the key of the workspace that the session belongs to ([Terminals of a workspace](workspaces.md#terminals-of-a-workspace)).\
   The request has no command: the program is the shell of a [profile](#profiles) of the engine, and the user types each command (value 6).\
   When the shell does not start, the request fails (`failedPrecondition`), and no session stays.\
   On macOS, opens of pseudo terminals at the same moment can make the kernel return its internal error `EREDRIVEOPEN` (-6).\
   When the open call itself returns that error, the engine opens the pseudo terminal again, at most three times in all.
3. The shell gets the environment that the engine started with, without the variables that hold a secret of the engine, and with `TERM=xterm-256color`, `COLORTERM=truecolor`, and `TERM_PROGRAM=vvorkflow`.\
   When that environment names no locale (`LC_ALL`, `LC_CTYPE`, or `LANG`), as for an app that macOS starts from the Finder, the shell on macOS gets `LANG=<language>_<region>.UTF-8` from the locale of the user, as in Terminal.app and iTerm2, or `LC_CTYPE=UTF-8` when the system does not have that locale.
4. The id of a session is 16 characters, each one an ASCII digit or a lowercase letter from `a` to `f`, from a random number.\
   So an id of an engine that stopped does not name a session of the next engine.
5. A size has 2 to 500 columns and 1 to 200 rows; the engine refuses another size (`invalidArgument`).\
   The engine keeps at most 64 sessions (`failedPrecondition` for one more).
6. `session.list` answers each session in the order of its start: its id, its title, its folder, its size, the key of its workspace, or none, and the command language of its program ([Dropped paths](#dropped-paths)).\
   The title is the last title that the program set (OSC 0 or OSC 2), cut to 1,024 bytes, or the name of the shell program before that.\
   An attached terminal reads a new title from the output.
7. Each client of the engine is the same owner, and can list, attach, write, resize, and kill each session.
8. The engine does not read the state of an agent.\
   An agent runs as a program in a terminal and MAY subscribe to workspace mail.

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
7. The setting of the terminal profile names the profile of a new terminal ([Settings](workbench.md#settings)).\
   When the engine has no profile of that name, a new terminal starts the default profile.\
   With more than one profile, the command palette also has New terminal with each profile.

### Desktop terminal menu

On Windows, macOS and Linux, a right click, Shift+right click, Shift+F10 and the Menu key open the same terminal menu.\
If the program requests mouse reports, a plain right click MUST send the press and release to the program and MUST NOT open a menu.\
Shift+right click MUST open the menu without sending the press or the release.\
The browser menu MUST stay closed.

Opening the menu does not change the clipboard.\
Copy is available only with a selection. Paste requires enabled input. Select all selects the terminal buffer. Find opens the [find](#find) of the terminal.\
Paste reads the clipboard (CLIPBOARD on Linux) and commits the current IME edit before it sends the text.\
On Windows, Paste clears the terminal selection so that the next Enter goes to the program.\
Keep pending reads and subsequent input in order while focus stays in the terminal or its menu.\
Cancel the queue on a read error, a cancel of a [paste warning](#paste-warnings), a move of focus outside both, a window blur, disposal or more than 1 MiB of waiting data.\
The keyboard shortcuts and the middle button follow the [rules of each system](../conventions/design.md).

### Clear terminal

**Clear terminal** in the Edit menu and the terminal menu acts on a live session.
On the normal screen, the engine moves the cursor row to the first row and keeps its cells and the cursor column.
It clears all other rows and the scrollback.
It keeps the modes, title, character sets and keyboard stacks.
On the alternate screen the command does nothing.
It MUST NOT send input to the program.

From protocol 18, `session.clear` requires the terminal permission.
The engine changes the state under the session lock and marks a new screen for each visible attached client.
A hidden client gets the cleared state at the next attach.
The primary engine knows the protocol that each earlier engine took at `hello`.
For a session of an earlier engine of a protocol before 18, it answers `session.clear` itself with `failedPrecondition`, and does not send the request to that engine, which does not know it.
On `failedPrecondition`, only the local view clears.
In that case the next attach can bring the old lines back.

On Windows, ConPTY keeps its own cursor row.
The next output can move the cursor to that row, but the engine does not restore the cleared lines.

### Paste warnings

1. A paste of the clipboard warns only where the standard terminal of the system of the app warns with its default settings.\
   The system is the system of the app, not of the engine: a terminal of a Windows engine in the app on macOS does not warn.

   | Terminal                    | Warning with the default settings                                                                                                                                                      |
   | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Windows Terminal 1.25       | A text with CR or LF when the program has no bracketed paste. A text of more than 5 KiB, also with bracketed paste. The lines go first.                                                |
   | GNOME Terminal              | None: **Paste** calls `vte_terminal_paste_clipboard` with no question, in `src/terminal-window.cc`.                                                                                    |
   | Terminal.app                | None known: Apple's Terminal User Guide ("Copy text into a Terminal window on Mac") says that a pasted return runs the command at once. Its source is closed, so this is not verified. |
   | vvorkflow on Windows        | The same as Windows Terminal 1.25.                                                                                                                                                     |
   | vvorkflow on macOS or Linux | None.                                                                                                                                                                                  |

2. The rule of Windows comes from the source of Windows Terminal 1.25:\
   `_PasteFromClipboardHandler` in `src/cascadia/TerminalApp/TerminalPage.cpp`, `Utils::TrimPaste` in `src/types/utils.cpp`, the defaults in `src/cascadia/TerminalSettingsModel/MTSMSettings.h` (`warning.multiLinePaste` is `automatic`, `warning.largePaste` and `trimPaste` are on), and the dialogs in `TerminalPage.xaml`.\
   The app has no settings for these rules.
3. On Windows, a paste of the clipboard MUST do these steps, with the bracketed paste mode of the program when the turn of the paste comes, the mode that the paste then uses:
   - When the program has no bracketed paste, remove the white space at the end of a text of one line, so that it does not run at once, and send nothing for a text of only white space.
     A text of more than one line stays as it is (`TrimPaste`).
   - Ask first when the program has no bracketed paste and the text has CR or LF.
   - Else ask first when the text has more than 5,120 UTF-16 code units.

   In a local terminal, an empty paste, such as a paste of an image, sends nothing when the program has no bracketed paste.\
   With bracketed paste, it sends the two markers with nothing between them, as Windows Terminal does on purpose, so that the program learns of the paste.\
   Codex CLI then reads the image of the clipboard.

4. The question is a modal dialog in the style of the other dialogs, and it does not move the layout.\
   Its title names the reason: **Paste more than one line?** or **Paste a large text?**.\
   The question about lines shows the start of the text, as Windows Terminal does: a text of more than 1,024 code units shows the code points of its first 511 code units and an ellipsis.\
   **Paste** has the focus, as the default button of Windows Terminal has it.\
   **Cancel**, Escape and a click outside the dialog cancel the paste.\
   The focus then goes back to the terminal.
5. The question comes when the turn of the paste comes in the queue of the [terminal menu](#desktop-terminal-menu):\
   the earlier pastes and input go first, and the input after the paste waits for the answer, so only one question shows at a time.\
   A cancel sends nothing and drops the input after the paste, as a read error does.\
   While the question shows, the focus in the dialog and a window blur do not cancel the queue.\
   A cancel of the queue for another reason, such as more than 1 MiB behind the question or a new binding of the terminal, closes the question, and its answer is not used.
6. The same rules apply to Ctrl+V, Ctrl+Shift+V, Shift+Insert and **Paste** in the terminal and Edit menus.\
   The keys use the paste event of the WebView.\
   For a local terminal the Edit menu sends a paste event with the text.\
   For a remote terminal the Edit menu calls the same action as the terminal menu on the original input element.\
   A drop of files sends their paths with no question, as a drop in Windows Terminal does.\
   The middle button does not paste on Windows.
7. `tests/terminal-paste.test.ts` checks the rule, and `e2e/terminal-paste-rules.spec.ts` checks the dialog on the stories of each system.\
   On a runner of CI, `e2e-app/system-input.test.ts` puts an image with no text on the clipboard and presses Alt+V and Ctrl+V with real keys of the system in a terminal of the app on Windows.\
   A reader of the console input records gets the record of Alt+V that Windows Terminal sends, with the character `v` and Alt, and ConPTY gives it no record for the empty bracketed paste.\
   It sees Ctrl+V only as the release of V with Ctrl, because the paste of the WebView takes the press.\
   Programs of Node.js and Bun that read VT input, with and without the Kitty keys, as Claude Code, get exactly `ESC v`, or `CSI 118;3u` with the Kitty keys, and then the two markers of the empty bracketed paste.\
   After each program starts, the terminal has the modes that it wrote through ConPTY: bracketed paste, and the Kitty keys in the place of the win32 input records.\
   A program in the terminal reads the image as Claude Code does.

### Paste an image on another computer

The remote desktop terminal reads the clipboard only for a paste.\
A nonempty plain text format takes precedence over a PNG.\
The shortcuts of the running program, such as Alt+V on Windows, still go to the program.\
The terminal never synchronizes the clipboards of the computers.\
On Linux, GTK reads the encoded PNG from CLIPBOARD only if it found no text.\
The primary selection stays a text selection.

The terminal uses the same input queue as a paste of text.\
It reads during the gesture, then waits for earlier input before it starts a [terminal image upload](protocol.md#terminal-image-upload).\
A later paste, a key and Enter all wait for the result.\
Refuse another paste with 32 entries already waiting or more than 32 MiB of images in all.\
The status bar shows the progress.\
During the upload, Escape or Ctrl+C cancels the paste and the input behind it.\
The program gets neither the press nor the release of the cancel key.\
Composition and the keys to copy a selection keep priority.\
When confirmation starts, the program can already receive the path.\
The next Escape or Ctrl+C belongs to the program.

The desktop MUST check focus, the attachment and bracketed paste again before it confirms the paste.\
On loss of focus or connection, a hidden or closed terminal, a refusal or a timeout, drop the queue.\
If focus leaves during the upload, show the reason for cancellation in the status bar.\
Never repeat an input after a lost answer.\
Use the [rules for dropped paths](#dropped-paths) of the receiving computer for the path, without the final space.\
A program that accepts the path can read the image immediately or later.\
Keep the file for the life of the session, subject to the [image limits](limits.md#pasted-images).

### Paste filter

1. Each paste, of the clipboard or of dropped paths, sends its text through the filter of the standard terminal of the system of the app, with or without bracketed paste.\
   On each system, xterm.js then turns CRLF and LF into CR, as each of these terminals does.

   | Terminal              | C0 apart from HT, LF and CR                        | DEL     | C1 (U+0080 to U+009F) |
   | --------------------- | -------------------------------------------------- | ------- | --------------------- |
   | Windows Terminal 1.25 | Removed                                            | Removed | Removed               |
   | GNOME Terminal (VTE)  | Shown as its Control Picture: ESC becomes U+241B ␛ | Removed | Shown as U+FFFD       |
   | Terminal.app          | Not verified                                       |         |                       |
   | vvorkflow on Windows  | The same as Windows Terminal 1.25                  |         |                       |
   | vvorkflow on Linux    | The same as VTE                                    |         |                       |
   | vvorkflow on macOS    | Sent as it is, apart from ESC in a bracketed paste | Sent    | Sent                  |

2. The rules come from the source:\
   Windows Terminal 1.25 filters each paste in `ControlCore::PasteText` with `FilterStringForPaste` in `src/types/utils.cpp`, after the trim and the warnings of `_PasteFromClipboardHandler`, also a drop of paths.\
   VTE filters each paste in `Terminal::widget_paste` with `pastify_string` in `src/pastify.cc`, which `src/pastify-test.cc` checks.\
   A NUL cannot come from the clipboard of GTK, so VTE never gets one; the app shows it as U+2400, the Control Picture of its C0 rule.
3. On macOS the paste stays as xterm.js sends it until a check of Terminal.app on a real Mac:\
   whether it sends ESC, asks "Paste control characters?", or filters the controls.\
   xterm.js shows ESC as U+241B in a bracketed paste, so that a pasted end marker cannot end the paste.\
   The evidence so far: in 2018, a report to oss-security said that Terminal.app sent pasted controls; a report of the same year in Apple Community described a question "Paste control characters?" on macOS Mojave.
4. The filter comes last: on Windows, the trim and the warnings see the text before the filter, as in Windows Terminal.\
   An empty text after the filter sends nothing with no bracketed paste.
5. `tests/terminal-paste.test.ts` checks the filter of each system, and `e2e/terminal-paste-rules.spec.ts` checks the paste event, PRIMARY on Linux and a drop of paths.

### Dropped paths

1. A drop of paths on a terminal, from the system ([Drops from the system](workbench.md#drops-from-the-system)) or from the Explorer ([Explorer drags](workbench.md#explorer-drags)), pastes each path in the quotes of the shell of the session, in the order of the other pastes.\
   For an agent, it pastes each path as the standard terminal of the system of the app drops a file, because the user often drops an image or a file into Claude Code or Codex, as in the terminals of the [Paste filter](#paste-filter).\
   Each path is a full path with one space after it, and the text has no line break.
2. The engine tells the command language of a session, `shell`, in each answer of `session.create`, `session.list` and `session.attach`, and in the event `session.created`.\
   It reads the language from the file name of the program of the profile when the session starts, and from its folder for Git Bash (rule 4), or gives `agent` to a launch of an agent, and the value never changes, also when the user starts another shell in the session.\
   The title of the session, the folder of the worktree and the default profile never choose the quotes.

   | `shell`      | Program                                                                 | Quotes                                                                       |
   | ------------ | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
   | `posix`      | sh, bash, zsh, dash, ksh, mksh or ash on macOS and Linux                | `'…'`, and each `'` becomes `'\''`                                           |
   | `fish`       | fish on macOS and Linux                                                 | `'…'`, and each `\` becomes `\\` before each `'` becomes `\'`                |
   | `powershell` | pwsh or powershell                                                      | `'…'`, and each single quote, also `‘`, `’`, `‚` and `‛`, is there two times |
   | `cmd`        | cmd.exe on Windows                                                      | `"…"`                                                                        |
   | `msys`       | The bash or sh of Git for Windows (Git Bash)                            | The path in the form of Git Bash (rule 4), in the quotes of `posix`          |
   | `agent`      | An agent that a launch started                                          | As the standard terminal of the system of the app drops a file (rule 3)      |
   | `other`      | Another program, or another POSIX shell or fish on Windows, such as WSL | None                                                                         |

3. For `agent`, the standard terminal of the system of the app sets the paste:
   - on Windows, as Windows Terminal, a path with a space is in double quotes, and another path has no quotes;
   - on macOS, as Terminal.app, a backslash comes before each space and each other ASCII character apart from letters, digits and `_@%+=:,./-`;
   - on Linux, as GNOME Terminal, each path is in single quotes, as for `posix`.
4. For `msys`, a path of Windows takes the form of Git Bash, which the MSYS runtime of Git for Windows reads: `C:\Users\a b\x.png` becomes `/c/Users/a b/x.png`, with the drive letter in lowercase, and the UNC path `\\server\share\x` becomes `//server/share/x`.\
   The share of a UNC path is one name that is not empty, `.` or `..`, and has no `:`, `?`, `*`, `"`, `<`, `>` or `|`; another UNC path has no form in Git Bash.\
   The form assumes the default drive prefix of Git for Windows, `/` (`cygdrive` in its `/etc/fstab`); an install that changes it gets wrong paths.\
   The engine gives `msys` to a `bash.exe` or `sh.exe` in the `bin` or `usr\bin` folder of an install of Git for Windows, a folder with `cmd\git.exe` or `git-bash.exe`.\
   MSYS2 and Cygwin outside Git for Windows stay `other`.
5. The drop pastes nothing, and tells why in the status bar, when:
   - the engine does not tell `shell`, as an earlier engine on the same computer ([Engine versions](engine.md#engine-versions));
   - `shell` is `other`;
   - a path has a control character: a C0 control, such as LF, CR, a tab or ESC, DEL, or a C1 control, because xterm.js turns an LF into CR, and the shell runs the line;
   - a path is not a full path for that shell: a path that starts with `/` for `posix` and `fish`, a drive or a UNC name for `cmd` and `msys`, where a device path, such as `\\.\pipe\x`, has no form in Git Bash, and either one for `powershell`, which also runs on macOS and Linux, and for `agent`;
   - a path for `cmd` has `%`, `!` or `"`, because `%` and `!` expand variables in double quotes.

   One path that cannot be pasted stops the whole drop.

6. `shell` is optional: an earlier engine leaves it out, and an earlier client ignores it, so the field does not change the protocol version ([Protocol](protocol.md#protocol), rule 4).
7. Known limit: WSL takes no drop of paths, because its mounts (`/mnt/c/…`) depend on the `wsl.conf` of each distribution, which the engine cannot read without a start of WSL.\
   Fish on Windows takes none either, because it runs in an environment, such as MSYS2 or Cygwin, whose paths the engine does not know.
8. A user who starts an agent from the shell of a session gets the quotes of that shell, because the value never changes (rule 2).
9. `session_shell` in `crates/vvorkflow-engine/src/profiles.rs` reads the language of a program, and `pastePaths` in `apps/desktop/src/pages/workbench/model/paste-paths.ts` has the rules of the paste.\
   `tests/paste-paths.test.ts` checks each shell, an agent on each system, and the paths of Git Bash, with the name `O'Brien $a & b.txt` and with each kind of control character.

### Links

The terminal finds web links and file links in the output of a program with one rule set for all programs.\
It has no rule for one program, such as Claude Code or Codex.

1. A link opens on Command+click on macOS, as in iTerm2 and Terminal.app, and on Ctrl+click on Windows and Linux, as in Windows Terminal and GNOME Terminal.\
   A click without the modifier selects text or goes to the program, as before.\
   A link shows the pointer cursor and an underline while the pointer is on it.\
   The link MUST stay, with its pointer and its underline, while the program draws its row again and the pointer does not move, as Claude Code draws its screen many times in a second.\
   xterm.js asks for the links of a row again after each draw of the row of the link, and a file link waits for the engine.\
   Thus each terminal, and so its engine, keeps the answers of the paths of the last line that xterm.js asked for, by the reported folder and the text of the path, and gives them at once for the same paths.\
   A move of the pointer to another line, another reported folder, a change to the extensions in rule 11 or a failed check asks the engine again.\
   A click always looks for the file again: a file that is deleted after the check keeps its underline until the pointer moves to another line, and a click on it tells that it is not there.
2. A link in plain text can continue on the next rows of a line that wraps, and the whole link opens from each of its rows.\
   The empty cells at the end of a row that wraps are not text:\
   a wide character that does not fit at the end of a row goes to the next row and leaves one,\
   and a terminal that grows without a reflow of the line, such as the line of the cursor, leaves the rest of the row.\
   A space that the program writes is text.
3. A web hyperlink of the program (OSC 8) opens outside the app, such as in the browser.\
   Both a web hyperlink and a web address in plain text MUST start with `http://` or `https://`, have a host and have no user name or password.\
   The terminal uses the same address check as the Markdown preview before it shows a link, offers to open it on Android or opens the standard form of the URL.\
   A program can put a different address in the text of a hyperlink.\
   On hover, the terminal MUST show the URL that it will open, including the ASCII form of an international host name, without moving the terminal grid.\
   The pointer can move onto the address. A long address scrolls with the wheel or the keyboard.\
   The address closes when the focus leaves the terminal.\
   Escape closes the address without sending a key to the program. If another control has the focus, it still gets Escape.\
   A hyperlink to `file:` is a file link (rule 5).\
   A hyperlink with another scheme opens nothing.\
   A hyperlink comes before a link in plain text at the same place.
4. A web address in plain text is a web link, as in Windows Terminal, GNOME Terminal and Terminal.app, and opens outside the app, as a hyperlink does:
   - It starts with `http://` or `https://`, in any case, after a character that cannot be part of a scheme, so `myhttp://example.com` is not a web link.\
     An address without a scheme, such as `www.example.com`, and another scheme, such as `ftp:` or `mailto:`, are not web links.
   - It ends before a space, `<`, `>`, `"`, a backtick or a control character.
   - A `.`, `,`, `:`, `;`, `!` or `?` at its end is not part of it, because a sentence can end after it.\
     A `'` at its end is not part of it when it has no pair in the address or comes after another `'`.\
     A `)`, `]` or `}` at its end is not part of it when the address has no opening bracket for it:\
     `(https://example.com)` gives `https://example.com`,\
     and `https://en.wikipedia.org/wiki/Rust_(programming_language)` and `http://[::1]:8080/` stay whole.
   - The text that remains MUST pass the web address check in rule 3.\
     A refused address such as `http:foo` or `https://user@example.com` and its query MUST NOT give a file link.
   - The rules take linear time in the length of the line, so a long line does not stop the terminal.
5. A file link names a file or a folder on the computer of the engine, also for a remote engine.\
   It is a `file:` hyperlink, such as `file:///C:/repo/src/main.rs` on Windows or `file://host/home/me/repo/src/main.rs` on Linux and macOS, or a path in plain text:
   - an absolute path: `C:\repo\src\main.rs`, `C:/repo/src/main.rs`, `\\server\share\notes.md` or `/home/me/repo/src/main.rs`;
   - a path in the home folder of the user of the engine: `~/notes/todo.md`, or `~\notes\todo.md` on Windows (rule 15);
   - a relative path (rule 8): `src/main.rs`, `./build.rs`, `../shared/button.tsx` or `src\main.rs`;
   - a file name with an extension, such as `README.md` or `.gitignore`.

   The rules find each text that can name a file, and the engine decides which ones do (rule 10).\
   Two texts can overlap, such as a path with and without the word after it.\
   The longest text that names a file is the link, and the other texts are none:
   - A path ends before a space, a quote, a bracket, `,`, `;`, `:`, `*`, `?`, and the curly quotes, the brackets and the punctuation of Korean, Japanese and Chinese text.\
     A `.` at its end is not part of it.
   - A path starts at the start of the line, or after one of these characters, also after a colon, as in `error:src/main.rs`.\
     It does not start in a URL, such as `ftp://host/path`.
   - A text in quotes also counts as a whole, so `"my notes/plan 1.md"` can name a file with spaces, and `` `app/[id]/page.tsx` `` one with brackets.\
     The quotes are `"`, `'`, a backtick, `“”`, `‘’`, `「」`, `『』` and `《》`.
   - Korean, Japanese and Chinese write a word right after a path.\
     So a path also counts without the word in these scripts that follows an ASCII character at its end: `src/main.rs에서` gives `src/main.rs`.
   - A name that is not ASCII also counts in its composed (NFC) and its decomposed (NFD) form, because a file that comes from macOS can have the other form of a name that looks the same.

   The terminal asks for at most 128 of these texts for a row, of at most 4,096 characters each.\
   Known limits: a word after a name that is not ASCII, as in `그림/폴더에`, stays a part of the path, because a cut could name another file.\
   A path with spaces and no quotes is not found, and a file name with no extension, such as `Makefile`, needs a folder before it, as in `./Makefile`.

6. A line and a column can follow the path: `:12`, `:12:5`, `(12)` or `(12,5)`, and `#L12` or `#L12C5` after a `file:` URL.\
   They count from 1.
7. The host of a `file:` URL does not change the path, because the program that writes it runs on the computer of the engine.
8. The engine tries a relative path in the folder that the shell reported last, then in the current folder of the foreground process of the terminal, and then in the folder of the session ([Paths of links](files.md#paths-of-links), rule 2).\
   The shell can report its folder with OSC 7 (`file://host/path`), as for Terminal.app and GNOME Terminal, or with OSC 9;9 (`path`), as for Windows Terminal.\
   The whole decoded path is the folder, also the root `/` and a name that ends with `:12`, because a folder has no line.\
   A terminal that opens again, such as after a reload, knows no reported folder until the shell reports one again.\
   Known limit: on Windows, the engine does not read the folder of the process, so a relative path after a `cd` that the shell does not report can name no file.
9. On Windows, the paths of the engine compare without case, and the path takes the name of the entry on the disk.
10. A path in plain text is a link only when it names a file or a folder of an open worktree, or a file outside them that the engine finds with `entry.locate` (rule 15), so a word such as `example.com` is a link only when a file has that name.\
    The terminal asks the engine while the pointer is on the line.\
    A folder outside the open worktrees is not a link.\
    A path on a share of another computer, such as `\\server\share\notes.md`, and a file outside the open worktrees on a network drive or behind an automount point are not links either, because a lookup there can make the engine wait ([Engine](../conventions/engine.md), rule 12).\
    A path in a web link is a part of the web link, such as `src/app.ts` in `https://example.com/?p=src/app.ts`.
11. A click on a folder shows it in the Explorer, selected and with the focus.\
    For a file path in plain text or a `file:` hyperlink, compare the last extension of the file that the engine found with **Open terminal links in default app** ([Settings](workbench.md#settings), rule 6), without regard to case.\
    For a match inside or outside the open worktrees, the click runs **Open in default app** (rule 16), without the question for a tab.\
    Before that action, the app MUST check the name, first bytes and execute bit on the local or remote engine.\
    If the file is a program or shortcut, or the check fails, the click MUST open nothing and tell the reason in the status bar.\
    A click on a `file:` hyperlink that the workbench cannot resolve tells the reason in the status bar, such as a missing file or a relative path without a known folder.\
    When the extension does not match, these rules apply:
    - A file of an open worktree opens in an editor tab at its line and column.
    - In a window of the local engine, a click on a file outside the open worktrees asks first, and then opens that one file in a tab at its line and column ([Files outside the worktrees](files.md#files-outside-the-worktrees)).
    - In a window of a remote engine, the click opens that file in a tab that only reads it, with no question.
    - A PDF or an Office document outside the worktrees cannot open in a tab.\
      The click tells in the status bar that the file is not in an open folder of the workspace ([Shared workspaces](peers.md#shared-workspaces), rule 5).\
      When the menu can open the file in another app (rule 16), the notice MUST say **Shift+right-click** if the program requests mouse reports when the notice appears, or **Right-click** otherwise.
12. A click on a link goes to the app or to the program, and never to both.\
    A program that asks for mouse reports, such as Claude Code, can open a link itself, on the computer of the engine.\
    So when the app takes a click with the modifier of rule 1, the program MUST get no press, no drag and no release of it.\
    The press decides: the app takes the click when the modifier is down and the link shows its pointer and its underline.\
    The link opens at the release on the same link.\
    If the release is not on the link, or the link goes away during the press, nothing opens, and the program still gets no part of the click.\
    A press of another button during the click is a part of the click.\
    The program gets each other click whole, such as a click without the modifier, a click where the terminal shows no link, a press on a path before the check of rule 10 ends, or a press while another button is down.\
    Links do not change the moves of the mouse with no button and the wheel.\
    When a second button goes down, xterm.js 6.1 installs the same listeners for a drag and a release before it removes the old ones.\
    The browser keeps only one copy of each, so the program loses the releases of both buttons and of later clicks.\
    The adapter in `xterm-internals.ts` gives each additional press its own callbacks to the same listeners.\
    The mouse mode and the encoding of each report stay with xterm.js.\
    Known limit: a mouse report can tell Shift, Alt and Ctrl, but not Command, so a Command+click where the terminal shows no link reaches the program as a click without a modifier.\
    Use **Shift+right-click** when the program requests mouse reports and **Right-click** otherwise.\
    On a file link or a `file:` hyperlink, the menu shows the items of the link (rule 16) before the items of the terminal menu.\
    A menu that the keyboard opens has no items of a link.
13. The engine MUST NOT set `FORCE_HYPERLINK` in the environment of a session, as the standard terminals do not.\
    Each child process gets the variable, and the `supports-hyperlinks` package then writes OSC 8 also when its output is not a terminal.\
    So the commands that an agent runs with captured output, and the output that goes into a file, would get escape sequences.\
    The paths in plain text (rule 5) and the `file:` hyperlinks cover Claude Code and Codex without it.
14. A touch screen has no modifier key, so a page can let a tap of a finger on a web address in plain text open it, as the [Android app](android.md#terminals-and-recovery) does.\
    A tap ends in less than 700 ms.\
    The distance from the first point MUST stay below the touch slop of the device, including at release.\
    A scroll away from the first visible row, a second finger or a pointer cancellation MUST cancel the tap.\
    Output that the view follows at the bottom, or that leaves the same row at the top of the view, MUST keep the tap.\
    Scrolling MUST leave the soft keyboard open if it was open, or closed if it was closed.\
    The press on the address makes no mouse events, so the terminal does not take the focus for it.\
    On a page that enables these taps, a tap elsewhere focuses the terminal input in the same gesture.\
    The desktop keeps the modifier of rule 1 also on a touch screen.
15. The engine finds each path of rule 5, also one in the home folder of its user, which the client never knows ([Paths of links](files.md#paths-of-links)).\
    The terminal sends the paths of a line in one request with `entry.locate`, as the program wrote them.\
    It keeps no error and no `late` answer, so it asks again for such a path.\
    A `late` path is no link, and neither is a shorter text in it, because that text can name another file.\
    Known limit: xterm.js asks for the links of a row only when the pointer comes to the row, so the next question comes when the pointer is back from another row.
16. The menu of a link to a file has **Open in default app**, **Open with…** where the system has its chooser, and the action of the file manager of the system: **Reveal in Finder**, **Show in File Explorer** or **Show in File Manager**.\
    For a file of an open worktree whose extension matches rule 11, the menu starts with **Open in tab**, which keeps the line and column.\
    Each file outside the open worktrees that supports a [tab](files.md#files-outside-the-worktrees) also has **Open in tab** first, which opens it as the click of rule 11 does.\
    The menu of a link to a folder has only the action of the file manager, because the default app of a folder is the file manager.\
    They are the actions of the Explorer menu, through the same command of the app core ([External apps and file managers](files.md#external-apps-and-file-managers)), and they open each type of file, as the system does.\
    A file outside the open worktrees opens by the token of its `loose` answer.\
    For an engine on another computer, a path names nothing on this computer, so:
    - **Open in default app** and **Open with…** open a [checked copy](files.md#copies-of-remote-files) on this computer.\
      The app copies only that file.\
      For an HTML page, the copy does not include images, scripts or stylesheets at relative paths.\
      There is no action of the file manager.
    - For a program or a failed probe, one disabled item, “Programs from another computer do not open here”, replaces the external actions.
    - A link to a folder has one item that is off and tells that the folder is on another computer.

### Keyboard focus and the IME

1. A primary pointer press on a terminal tab gives the keyboard focus to the terminal input of that tab in the same event, as a click on a tab does in Windows Terminal.\
   The tab does not keep the focus.\
   The keyboard navigation of the tabs, Shift for a floating group, the close icon, the middle button, a drag and the tab menu do not change.\
   The same rule applies to the other tabs of the editor area, with the same reason for an editor ([Design](../conventions/design.md#accessibility)).
2. A terminal that the user shows MUST have its input before the next key.\
   When its font is loaded, the terminal opens in the task that shows its host, and does not wait for the next frame.
3. The reason is the IME model of Chromium in WebView2.\
   For each key, the browser uses the focus that the page reported last.\
   While an element that is not editable has the focus, such as a tab, the Explorer or the body, the IME is off: Chromium focuses a disabled TSF document.\
   A busy page gets the key later and gives it to the element that has the focus then.\
   Thus a key that the user types after a press on a terminal can go to the terminal without the IME, as a Latin letter: with the Korean IME, "그래" becomes "rmfo".\
   An IME edit that the page gets while an element that is not editable has the focus is lost.\
   So the focus MUST go from one terminal input to the next directly, and MUST NOT stay on an element that is not editable between them.
4. While the terminal input has the focus, a busy page gets the keys and the IME edits in their order, and the terminal sends each syllable once ([Design](../conventions/design.md)).\
   On Linux, IBus can show the IME edit outside the page.\
   WebKitGTK then sends `insertFromComposition` and `compositionend` without `compositionstart`.\
   The terminal MUST mark the start of the edit before the insertion so that xterm.js sends only the new text.
5. Open issue: the page cannot change the IME decision for a key that comes before the page handles a press.\
   If an element that is not editable, such as a row of the Explorer, has the focus, and the user presses a terminal and types while the page is busy, these keys skip the IME.\
   This does not yet meet the requirement that Hangul input stays correct while the computer is slow.

### Control keys

1. While no keyboard mode is on, Ctrl with a key sends the control character of the character that the [keyboard rule](workbench.md#keyboard) gives, by the rule of the VT220 keyboard that Windows Terminal follows (`_makeCtrlChar` in `src/terminal/input/terminalInput.cpp`); the key map of VTE (`src/keymap.cc`) has the same control characters for Ctrl+2 to Ctrl+8, `/`, and the space:

   | Character                                                            | Control character                 |
   | -------------------------------------------------------------------- | --------------------------------- |
   | `@`, a letter, `[`, `\`, `]`, `^`, `_`, `` ` ``, `{`, `\|`, `}`, `~` | The character AND 0x1F: NUL to US |
   | Space, `2`                                                           | NUL                               |
   | `3`, `4`, `5`, `6`, `7`                                              | ESC, FS, GS, RS, US               |
   | `8`, `?`                                                             | DEL                               |
   | `/`                                                                  | US                                |

   `controlKey` in `apps/desktop/src/pages/workbench/model/terminal-keys.ts` has the rule.\
   libX11 (`_XTranslateKeySym` in `src/KeyBind.c`) has the same control characters, except `?`, and the legacy table of the Kitty keyboard protocol agrees.\
   xterm.js 6.1 reads these keys by their key codes, so it sends nothing for Ctrl+1, Ctrl+2, Ctrl+9 and Ctrl+?, and the rule replaces its part for each of these keys.

2. The rule reads the character of the layout, as for a shortcut:
   - A digit is the digit of its position, also on French AZERTY, so Ctrl+Shift+2 sends NUL on each layout.
   - A character that is not ASCII counts only by the letter or the digit of its position, as Windows Terminal falls back to the virtual key of a letter or a digit: a Korean letter sends the control character of the Latin letter of its key.
   - A dead key, a key of an IME and the text of AltGr send no control character.
   - With Alt, only Windows sends a control character, and only for a letter, with ESC before it, because Windows can give AltGr as Ctrl+Alt.
3. A key of the number row with no control character sends the character that the layout prints, as `_XTranslateKeySym` of libX11 and `_makeCtrlChar` of Windows Terminal do, and as the fallback of VTE and the legacy table of the Kitty keyboard protocol do: Ctrl+1 and Ctrl+9 send `1` and `9`, and Ctrl+Shift+1 on a US layout sends `!`.\
   No standard terminal has a key binding for Ctrl+1 to Ctrl+9.\
   Ctrl+0 sends nothing: on Windows and Linux, Ctrl+0, Ctrl+- and Ctrl+= are keys of the [zoom](#zoom), as in Windows Terminal and GNOME Terminal.\
   Another key with no control character, such as Ctrl+;, goes on to xterm.js, which sends nothing for it.
4. Known limit: what Terminal.app sends for Ctrl with a digit is not verified; a check on a real Mac follows.
5. On Windows and Linux, Ctrl+1 to Ctrl+9, the first keys of **Focus editor group** as in VS Code, go to the program by this rule, and the second keys Ctrl+Shift+1 to Ctrl+Shift+9 stay keys of the workbench.\
   On macOS, Command+1 to Command+9 stay keys of the workbench ([Terminal](../conventions/design.md#terminal)).\
   On macOS, Ctrl goes to the program, so Ctrl+Shift+2 sends NUL there.
6. `apps/desktop/tests/keyboard-layouts.test.ts` checks the rule with one layout for each class, and `apps/desktop/e2e/terminal-control-keys.spec.ts` checks the bytes that the terminal sends on each system, with the digits of French AZERTY and a Korean letter.

### Keys on Windows

1. In the desktop app, a terminal of a session that runs on Windows sends the keys as Windows Terminal 1.25 sends them.\
   The page gives the terminal these modes (`windowsKeyboard` of `TerminalSurface`), and the terminal does not read the system from the path itself.\
   The Android app gives them to no terminal, because a soft keyboard sends text and IME compositions, not the keys of a hardware keyboard ([Android](android.md#terminals-and-recovery)).\
   For the desktop page, the folder of the session tells the system of the engine: a path of Windows is a drive, a UNC name or a device namespace.\
   The engine gives the folder as its own absolute path, the open folder or the projects root where the shell starts, also for a WSL profile and for a folder of a WSL distribution (`\\wsl.localhost\...`).\
   So each session of an engine on Windows, which runs through ConPTY, has a path of Windows, and a session of an engine on macOS or Linux has a path that starts with `/`.\
   A terminal of a session on macOS or Linux takes neither mode below, as Terminal.app and GNOME Terminal: for example, Shift+Enter sends CR.
2. ConPTY asks for the win32 input mode (DECSET 9001) at its start and after each full reset.\
   In this mode, the terminal sends a win32 input record (`CSI Vk ; Sc ; Uc ; Kd ; Cs ; Rc _`) for each keydown and each keyup, also for a modifier key alone.\
   So a program that reads key records, such as PSReadLine or a crossterm program such as Codex, gets Shift+Enter, Ctrl+Enter, and Alt+Enter.\
   A lone key-up record goes with the next write of the session, or after at most 100 ms when no other input comes (`KEY_UP_HOLD` in `apps/desktop/src/shared/ui/terminal-keyboard.ts`), and the order of the records and the text does not change.\
   The reason is the one write in flight of a session (Attach, output, and input, rule 7): a keydown that comes during a write of a key-up waits for its answer, and in the app-windows job, keys at 40 ms then came about 7 ms later with the mode than without it.\
   The limit is longer than the time between the keys of a fast typist, and short enough that a program that follows the release of a key gets it within 0.1 s.
3. A program can push Kitty keyboard flags (`CSI > flags u`), as Claude Code does.\
   While the flags of the screen in use are not 0, the terminal sends the Kitty keys and no records, for the keydown and for the keyup, as `HandleKey` in `src/terminal/input/terminalInput.cpp` of Windows Terminal does.\
   ConPTY gives them to the program: for example, Shift+Enter sends `CSI 13 ; 2 u`.
4. A record has these values:
   - the virtual-key code of the active layout, which Chromium gives in `keyCode` on Windows, or the code of the position when `keyCode` is 0 or 229: on French AZERTY, the key on the position of Q gives the code of A;
   - the scan code of the position (`code`);
   - the character of the key, with Caps Lock, or for Ctrl and a letter, the control character of the letter of the virtual-key code, as Windows gives it, also on a layout that is not Latin, such as Korean;
   - the states of Shift, Ctrl, Alt, and the enhanced keys, and of Caps Lock, Num Lock, and Scroll Lock.
5. The [keyboard rule](workbench.md#keyboard) does not change: an IME keeps its keys, and its text goes as text, as the text of AltGr and of a paste.\
   The IME also keeps the keyups of its keys (`isComposing`, or the key code 229): no record goes before its text, so the text does not wait for the answer of an earlier write.\
   The keyups of the keys of AltGr text go as records, and the programs ignore them.\
   Plain CR is Enter in each mode, so the Pager and the paste still end a line with CR.\
   The terminal sends the [control keys](#control-keys) itself only without either mode, because each mode sends these keys.
6. xterm.js 6.1 has both modes, but it sends records before the Kitty keys, its record has the code of the US position and no lock states, and it sends records for the keyups of the keys of an IME.\
   `apps/desktop/src/shared/ui/terminal-keyboard.ts` changes these private parts of xterm.js once for each terminal of a session on Windows, through `apps/desktop/src/shared/ui/xterm-internals.ts`, as the limit of REP uses a private function (Screen state, rule 5).\
   If a later version does not have one of them, the terminal takes the Kitty keyboard protocol only and sends no records, the app writes one warning to the log, and `apps/desktop/tests/xterm-internals.test.ts` fails for the installed xterm.js package.
7. `apps/desktop/e2e/terminal-keyboard-modes.spec.ts` checks the records and the Kitty keys of Enter, Shift+Enter, Ctrl+Enter, and Alt+Enter in Chromium, with one layout for each class: English (US), German (AltGr text), French (AZERTY), and Korean (2-set) with a composition.\
   The `app-windows` job of CI runs a reader of key records and a Kitty program in the real app.
8. Ctrl+C in a terminal on Windows does what it does in Windows Terminal.\
   A program that reads its input in raw mode, such as Claude Code or Codex, reads Ctrl+C as a key.\
   For a program that does not, such as `ping -t`, ConPTY sends the Ctrl+C event to the processes of the terminal, which the engine lets them take ([Child processes](engine.md#child-processes), rule 3).\
   The `crates (windows-2025)` job of CI starts the engine as the app starts it and checks that a program in a terminal gets the event (`crates/vvorkflow-server/tests/client.rs`).

### Zoom

1. The zoom keys of a terminal follow the standard terminal of each system: Windows Terminal 1.25 (`adjustFontSize` and `resetFontSize` in its default key bindings), GNOME Terminal and Terminal.app.\
   A zoom changes the font size of one terminal, and does not change the window ([Zoom](workbench.md#zoom)):

   | Command    | Windows and Linux                                                                              | macOS                                          |
   | ---------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------- |
   | Zoom in    | Ctrl+=, and Ctrl++ with or without Shift: Ctrl+Shift+= on US, + on German, + of the number pad | Command+=, and Command++ with or without Shift |
   | Zoom out   | Ctrl+-, also - of the number pad                                                               | Command+-                                      |
   | Reset zoom | Ctrl+0, also 0 of the number pad with NumLock on                                               | Command+0                                      |

2. The [keyboard rule](workbench.md#keyboard) gives the keys.\
   The character `+` is the key `Plus` in the table of the commands, because `+` joins the parts of a key, and the menus and the palette show it as `+`.\
   On macOS, the menu of the system has the accelerator Command+Shift+= for Command++.\
   On Windows and Linux, `terminalKeyTarget` gives these keys with Ctrl to the workbench.\
   On macOS, Ctrl stays with the program, and these keys with Command are keys of the window.\
   A key that the user gives a zoom command in Hotkeys follows the rule of the other keys of the window in a terminal, and the keys of the table stay with the workbench.
3. These keys stay with the program or with their other rule:
   - Ctrl+Shift+- on a US layout gives `_`, which sends US (0x1F) by the [control keys](#control-keys).
   - Ctrl with 0 of the number pad and NumLock off is Ctrl+Insert, which copies.
   - Known limit: French AZERTY prints `-` on the key of 6 of the number row, so Ctrl with that key is Ctrl+6, which sends RS (0x1E).
     On AZERTY, - of the number pad zooms out.
4. A zoom command, by its key, its menu item or the palette, zooms the terminal that has the focus when the command runs.\
   With the focus in another place, it zooms the windows ([Zoom](workbench.md#zoom)).\
   The menu bar of Windows and Linux and the palette take the focus, so their zoom items zoom the windows.\
   The menu of macOS keeps the focus in the terminal, so its zoom items zoom the terminal.
5. Each step changes the font size by one pixel, from the font size of the settings (`terminalFontSize`, or the token `--vv-terminal-font-size`), in the range of 8 to 48 pixels.\
   **Reset zoom** returns to the font size of the settings, and a change of the setting keeps the steps of a zoomed terminal.\
   A key that the user holds zooms again at each repeat.\
   The terminal then fits its columns and rows to the new cells and sends the new size to its session, by the same path as a change of the font in the settings.
6. The zoom belongs to the terminal of one tab, and the app does not keep it, as the standard terminals do not.\
   While the terminal of the active tab has a zoom, the end of the status bar shows its font size, such as `15px`, and a press on it resets the zoom.\
   On Android, a pinch or **Text size** zooms all the terminals of the device by the same steps, and the device keeps the font size ([Text size](android.md#text-size)).
7. On Windows, Ctrl with the wheel zooms the terminal under the pointer, as Windows Terminal does: `ControlInteractivity::_mouseZoomHandler` takes one step for each wheel event, by its sign.\
   A program that reads the mouse gets the wheel with Ctrl, and Ctrl+Shift with the wheel makes no zoom, as in `ControlInteractivity::MouseWheel`; Alt and the Windows key also make no zoom.\
   A touchpad pinch makes no zoom.\
   On macOS and Linux, Ctrl with the wheel does not zoom the terminal.
8. The pinch rule follows the wheel events of Chromium, which WebView2 has (the sources of `main` of 2026-12-23):
   - A mouse notch has a wheel tick (`wheel_ticks_y`, `WebMouseWheelEventBuilder::Build`), and a `deltaY` of the lines of the system, 100/3 pixels each.
   - A pinch update makes a wheel event with Ctrl, a tick, and a `deltaY` of 100 × ln(scale) (`CreateSyntheticWheelFromTouchpadPinchEvent`).
   - The browser multiplies the deltas and the ticks by the display scale (`ScaleWebInputEvent`).
     Blink then gives `deltaY` over `devicePixelRatio`, which is the display scale times the zoom of the page, and `wheelDeltaY` as 120 times the ticks over `devicePixelRatio` (`WheelEvent`).
     Thus `wheelDeltaY` is not constant: a notch is 100 at a window zoom of 120%.
     The display scale cancels out, and `deltaY` and `wheelDeltaY` both change with the zoom of the page.
   - So the ratio of `deltaY` to `wheelDeltaY` does not change with the zoom: at least 0.27 for a notch of one line, and 0.83 × ln(scale) for a pinch.
     A wheel event in pixels with `deltaY` under 0.2 times `wheelDeltaY` is a pinch, which covers a pinch update of up to 1.27.
   - When the setting of Windows scrolls one screen at a time, a notch has a `deltaY` of one page (`deltaMode` 2), which is a step and never a pinch.
   - WebKit gives `wheelDeltaY` as 120 times the ticks, with no division, and the wheel zoom does not run there.
9. `apps/desktop/tests/zoom.test.ts` checks the steps, the range and the pinch rule at several zooms of the page, `apps/desktop/tests/keyboard-layouts.test.ts` checks the keys of each layout class, `apps/desktop/e2e/zoom.spec.ts` checks the font size, the columns, one zoom for each terminal, the status bar and the wheel at a window zoom of 120%, and `apps/desktop/src-tauri/src/menu.rs` checks that the accelerator parser of Tauri reads each key.

### Find

1. The find of a terminal searches its screen and its scrollback, as the find of Windows Terminal 1.25, GNOME Terminal and Terminal.app.\
   On macOS, Command+F opens it, as in Terminal.app.\
   On Windows and Linux, Ctrl+Shift+F opens it, as in Windows Terminal and GNOME Terminal, and Ctrl+F stays with the program, which gets ACK (0x06).\
   **Find** of the Edit menu, of the palette and of the [terminal menu](#desktop-terminal-menu) opens the find of the terminal of the active tab.\
   **Show Search** of the View menu and of the palette still opens the Search view.
2. The find bar is over the top right corner of the terminal, and does not move the terminal.\
   It has the query, the count, **Previous match**, **Next match**, **Match case**, **Whole word**, **Regular expression** and **Close**, as the find bar of the editor.\
   The key that opens the bar selects the query again while the bar is open.
3. The find follows the query and the options while the user types.\
   It highlights each match, up to 1,000 matches, and selects one of them.\
   The selected match stays while it still matches, and the first match is the newest one, at the bottom of the scrollback.\
   The count shows the number of the selected match and the number of matches, such as `2 of 3`, and `1000+` when the limit hides more matches.\
   The terminal finds again after new output, after a switch between the normal screen and the alternate screen of a program, and after a change of the color scheme.\
   The highlights use the tokens `--editor-match` and `--editor-match-current`, and the selected match also has the ring `--ring`, so it differs by more than its color.
4. The keys of the find bar:

   | Action                             | Windows         | Linux                         | macOS                            |
   | ---------------------------------- | --------------- | ----------------------------- | -------------------------------- |
   | Previous match, up to older output | Enter, Shift+F3 | Enter, Shift+F3, Ctrl+Shift+H | Enter, Shift+F3, Command+Shift+G |
   | Next match, down to newer output   | Shift+Enter, F3 | Shift+Enter, F3, Ctrl+Shift+G | Shift+Enter, F3, Command+G       |
   | Close                              | Escape          | Escape                        | Escape                           |

   Enter goes up first, because the search of Windows Terminal goes backward first (`GoBackwardButton` of its `SearchBoxControl`), and the terminal of VS Code gives Enter to its previous match.\
   F3 and Shift+F3 are the keys of VS Code, Command+G and Command+Shift+G the keys of Terminal.app, and Ctrl+Shift+G and Ctrl+Shift+H the keys of GNOME Terminal.\
   While the focus is in the find bar, the window does not take these keys (`terminalFindKey`), and Enter on a button of the bar presses the button.

5. A regular expression is one of JavaScript, with the flags of the xterm.js search add-on.\
   For a query that is not one, the bar shows the error next to the query, and the terminal does not search.
6. The IME keeps its keys: Enter and Escape of a composition are not keys of the bar, and the find waits for the end of the composition.
7. **Close** and Escape remove the highlights and the selection of the find, so that Enter on Windows goes to the program and does not copy.\
   They give the focus back to the input of the terminal before the bar closes, so that the IME of WebView2 follows the input.\
   Without a find, the selection of the user stays.
8. The find belongs to the terminal of one tab, and the app does not keep it.
9. `apps/desktop/tests/terminal-find.test.ts` and `apps/desktop/tests/terminal-keys.test.ts` check the keys, and `apps/desktop/e2e/terminal-find.spec.ts` checks the keys of each system, Ctrl+F, the count, the options, a regular expression that is not valid, the two screens, the IME, and Find of the menus and the palette.

### Inline images

On macOS and Windows, the terminal loads the xterm.js WebGL add-on after it opens.\
The add-on draws block and box characters to the edges of their cells.\
If WebGL cannot start, the display scale is inconsistent or the context cannot recover, the existing terminal switches to the DOM renderer and fits the grid again.\
The session and buffer MUST survive this switch.\
Only a terminal that shows holds a WebGL context, because a page has at most 16 and Chromium takes the oldest one from a terminal that shows.\
A terminal that stops to show, such as in a hidden tab, releases its context and hides its session (Attach, output, and input, rule 2), and loads the add-on again when it shows; so a terminal that lost its context tries WebGL again when it shows.\
An attached terminal uses the xterm.js image add-on to draw SIXEL, iTerm2 and Kitty inline images.\
The add-on reports SIXEL support in the primary device attributes (DA1) and answers Kitty graphics queries.\
Kitty programs MUST send the bytes directly (`t=d`).
The terminal does not read image paths or shared memory from terminal output.\
The client waits for pending image decoding before it resizes the grid.
It queues the output for the new grid until the resize completes.\
The shell profile does not change these capabilities.\
The engine omits images from the screen it sends to a client.\
After a client gets a new screen, the program MUST send the image again to show it.

On Windows, `portable-pty` looks for `conpty.dll` next to the engine.\
The matching `OpenConsole.exe` [forwards the terminal output](https://github.com/microsoft/terminal/blob/release-1.25/src/host/_stream.cpp#L390-L465) to the engine.\
The Windows system host can discard SIXEL before the engine gets the output.\
An existing shell keeps its host until the session ends.

### Screen state

1. The engine reads the output of each session, also while no client is attached, and keeps the state that the output makes:\
   the screen and the requested scrollback (5,000 lines by default), with the lines that wrap, within the [shared budget](limits.md#scrollback);\
   the alternate screen, and the normal screen under it;\
   the cursor, its saved copy, and the scroll region;\
   the colors and the styles;\
   the title;\
   the modes that change the input or the output, such as bracketed paste, the mouse modes, the focus events, the application cursor keys and keypad, the reports of a change of the color scheme (DECSET 2031), and the win32 input mode (DECSET 9001);\
   and the Kitty keyboard flags of the program, as xterm.js keeps them: the flags in use, the flags that each screen saves at a switch, and a stack of at most 16 entries for each screen, with the push, the pop, and the set of the program.\
   ConPTY sets the win32 input mode at its start and after each full reset.\
   The screen bytes set these keyboard modes again, so that a terminal that takes them sends the same keys after an attach, after a new connection, and when it shows again after `session.hide`.\
   A terminal of a session on Windows takes these modes ([Keys on Windows](#keys-on-windows)).\
   A terminal of a session on macOS or Linux does not turn them on in xterm.js (`vtExtensions`), so it ignores their sequences, and a program that asks for one of them gets the keys of a terminal without it.\
   xterm.js has no modifyOtherKeys, so the engine does not keep it.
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
   A test makes the screen bytes of that largest state.\
   An overload snapshot (Attach, output, and input, rule 4) is the screen bytes with no line of the scrollback.
5. Known limits of the state:\
   a cell keeps the combining characters only up to its 32 bytes;\
   an empty cell keeps only its background color;\
   after DECRC, the charset in use comes back as the charset of its G set;\
   links (OSC 8) and images are not kept, but the text of a link keeps the dashed underline that xterm.js shows;\
   the colors that OSC 4, 10, 11, and 12 set are not kept;\
   a saved cursor on a line that left the screen bytes comes back on the first line;\
   with one row, the empty end of a line that wraps comes back as spaces.\
   A REP (`CSI Ps b`) prints at most as many characters as the terminal has columns, in the engine and in the terminal of the web UI (`REPEAT_LINES` in `crates/vvorkflow-engine/src/terminal/emulator.rs` and in `apps/desktop/src/shared/ui/terminal-repeat.ts`).\
   A program repeats a character in one line, so its output does not change.\
   Without the limit, one REP in the engine could print 2.6 million cells under the lock of the session, and xterm.js copies all the characters into one array before it prints them, so that a count of 2,147,483,647 blocks the window for about a minute.\
   For a larger count, xterm.js without the limit prints more lines, and moves more lines into the scrollback.\
   For the limit, the terminal of the web UI uses the private function `_core._inputHandler.repeatPrecedingCharacter` of xterm.js: if a later version does not have it, a REP with a larger count prints nothing, so that the line can differ from the engine until the next screen frame, and `apps/desktop/tests/xterm-internals.test.ts` fails for each installed xterm.js package.\
   The keys of a terminal of a session on Windows also use private parts of xterm.js, with the same kind of test ([Keys on Windows](#keys-on-windows), rule 6).
6. For each block of output, the engine selects one attached client to answer the queries of the program.\
   The client uses its terminal for the answers, for example the cursor position, device attributes and colors.\
   The engine selects the queue of the most recently active client that can receive the block, with priority for a client that cannot read passive output, as an earlier terminal always answers.\
   A client is active in a session when it attaches it, writes input to it, changes its size or clears it, as the most recently active client sets the size (Attach, output, and input, rule 6).\
   So a client whose peer is gone, which the engine ends after its silent time ([Engine process](engine.md#engine-process), rule 7), does not keep the queries from the client that the user works in.\
   A client that watches only for the end, waits for a screen, is behind (Attach, output, and input, rule 4), hid its terminal (Attach, output, and input, rule 2) or would exceed the queue limit cannot receive the block.\
   After a detach, the next block uses the remaining queues.\
   The block that completes a split query sets which client answers it.\
   If no queue can receive the block, a client that waits for a screen, is behind, or hid its terminal can answer its queries.
   A terminal that shows comes first.\
   When only a hidden terminal can answer and every query in the block is a cursor report request (`CSI 6 n` or `CSI ? 6 n`), the engine answers directly.
   It uses the cursor position at each request.
   This keeps repeated screen restores out of the stream while the WebView is stalled.\
   For other queries, including a mixed block, each query gets exactly one answer from the selected terminal.
   The engine queues a snapshot of the state after the block, then the queries, before the screen that the client waits for.\
   The queries are the requests that xterm.js and its image add-on answer: the device attributes, the device status and the cursor position, a mode (DECRQM), the version (XTVERSION), the size of the window or of a cell, the graphics attributes, a color (OSC 4, 10, 11, and 12), a status string (DECRQSS), a capability (XTGETTCAP), and the Kitty graphics commands.\
   Known limit: the answer comes from the state after the block of at most 64 bytes, not from the state at the query, and a query string of more than 4 KiB is not given.\
   If no client is attached for the output, the engine answers only the cursor position and device attributes.\
   If the selected client loses the output or disconnects before it answers, the engine does not replay the query.

### Attach, output, and input

1. `session.attach` adds the connection to the attached clients of the session, asks for a screen for that client, and answers the session.\
   The optional `scrollback` field sets the requested number of lines from 500 to 50,000.\
   The engine MUST reject a value outside this range with `invalidArgument` before it changes the session.\
   A new session starts with 5,000 lines. The last explicit request applies to all clients and stays in effect while detached and across resets and resizes.\
   The workbench sends the current setting on attach and asks for a new screen when the setting changes on a visible terminal.\
   A hidden terminal sends the setting when it shows again. An earlier engine ignores it.\
   A smaller limit removes the oldest lines immediately. An increase cannot restore removed lines.\
   A client that can draw output without answering queries sets the optional `passiveOutput` field to true.\
   An earlier engine ignores the field.\
   An earlier client always answers, so two such clients or an earlier engine can still give duplicate answers.\
   A screen that a client waits for is a mark, not bytes: while the mark is set, the engine queues no output of that session for that client.\
   When the writer of the connection is ready for it, the engine makes the screen frame from the state of that moment and takes the mark away, in one step under the lock of the session; the output after that moment goes to the queue.\
   So the client gets the answer, then the screen, then each byte of output after it, with no byte lost and no byte twice, and the engine keeps at most one screen frame for a client at a time.\
   The writer of the connection sends the answers before the frames that are ready at the same time, so that the answer of a request comes before the frames that it causes.\
   The sessions of a connection take turns: in each take, the writer takes at most 16 KiB of the queued output of each session, and the rest of that session at its next turn, after the answers that wait.\
   So the echo of one terminal, such as the composition of Korean input, waits behind at most 16 KiB of the output of each other session of the connection, and not behind all of it.\
   `session.attach` on an attached session asks for the screen again.\
   A session that ended answers `notFound`, and sends nothing.
2. `session.detach` stops the screen and output for this client.\
   From protocol 6, the router sets `watchEnds` to true in `session.list` for other local engine versions.\
   Each listed session sends the connection one `session.ended` even if the terminal never attaches or detaches before it ends.\
   An end watch alone receives no output and leaves terminal queries to the engine.\
   Closing the connection removes the watch and the session continues.\
   From protocol 14, `session.hide` hides the terminal of an attached client, which does not show, for example in a hidden tab.\
   Until the next `session.attach`, which brings the full screen, the engine queues no output and no size change of that session for that client.\
   It queues only what the hidden terminal needs: the title sequence (OSC 2) after each read that sets a title, so that the tab shows it; a snapshot and the queries that the hidden terminal must answer (Screen state, rule 6); and the full screen before the end of the session, so that the terminal shows the last output.\
   A client that is not attached gets `notFound`, also for a session of an engine of an earlier version, which keeps sending the output of the session to the terminal.\
   The web UI hides a session while none of its terminals shows, and attaches it again when one shows; after `connection.closed`, it attaches each session again and hides it again if no terminal of it shows.\
   After `session.detached` ([Protocol](protocol.md#protocol), rule 13), it does the same only for the sessions that the event names.
3. Terminal output is a binary frame.\
   Byte 0 is the kind, and bytes 1 to 16 are the session id.\
   Kind 0 is output: the other bytes are the next bytes of the program.\
   Kind 1 is a screen: bytes 17 and 18 are the columns, bytes 19 and 20 are the rows, each as a big-endian number, and the other bytes are the screen bytes.\
   The client sets its terminal to that size, resets it, and then writes the screen bytes.\
   The screen bytes set the modes of the program again, but the terminal sends no focus report for the focus mode (1004) that they set, because the focus did not change.\
   Kind 2 has the same bytes as kind 0 after the first byte.\
   The engine MUST send kind 2 only to a client that set `passiveOutput` to true.\
   All views draw the output, but only the first view of the client that receives kind 0 answers queries.\
   The terminal changes this role in the output queue so that a later block cannot change the handling of an earlier one.
4. Each attached client has an output queue for each session, with a limit of 1 MiB for its output frames.\
   The thread that reads the pseudo-terminal never waits for a client.\
   It reads each read into the state in parts of at most 64 bytes, each in one hold of the lock of the session, and each other thread that waits for the lock gets it before the next part.\
   So the writer of a connection and the requests of the session wait for at most one part: about 20 ms on a current desktop computer for the output that makes the most work for its size, such as RIS, ED, or REP.\
   The parts of one read go to a client as one output frame, unless the writer of the connection takes the frame before the last part.\
   When a queue is full, the client falls behind: the engine discards the queue, and the frames that the writer of the connection already took stay in their order.\
   While a client is behind, the output and the size changes change only the state, and the client gets overload snapshots: screen frames of the visible rows, with no line of the scrollback.\
   The engine makes a snapshot when output or a size change came after the last one, at most one in each 50 ms ([Limits](limits.md#memory-limits), `SNAPSHOT_TIME`), and the writer of the connection wakes at the time of the next one.\
   A snapshot wakes the writer again, so that it takes again after it sent the snapshot.\
   When that take finds no output after the snapshot, the client took the last snapshot, and the overload ends with the full screen, with the scrollback; the end of the session also ends the overload with the full screen.\
   So a terminal in a flood skips frames, as a standard terminal does, and its end state is the same as after a full screen.\
   A screen frame does not count for the limit.
5. `session.write` sends input to the program.\
   Each view MUST send the input of the user, even if the bytes are the same as an answer.\
   The web UI uses the user input event of xterm.js to distinguish keys, IME input, paste and mouse reports from answers.\
   The engine does not filter writes by their contents.\
   Its `data` is the input bytes in Base64 (RFC 4648, with padding): the web UI encodes the text of the keyboard as UTF-8, and takes each character of binary input, such as an old mouse report, as one byte.\
   The engine puts all the bytes of a write in the input queue of the session, or refuses the write and takes none of them (`failedPrecondition` when the queue of 1 MiB has no room).\
   An answer tells that the bytes are in the queue, not that the program read them.\
   One thread of the session writes the queue to the pseudo-terminal, in order.
6. `session.resize` changes the size of the pseudo-terminal and of the kept state.\
   The web UI sends the width and height of the grid in CSS pixels in the optional `pixels` field, even if only the pixel size changes.\
   The engine passes these values to the pseudo-terminal so that a program can calculate the size of a cell.\
   If the client omits this field, the pixel dimensions are zero.\
   A session has one size, set by the most recently active client.\
   The engine applies the last `session.resize`, and keeps that size when a client disconnects.\
   A visible terminal checks its fit when it gets focus or user input, when its tab or page becomes visible, and when the window gets focus.\
   A visible terminal in the active window requests a changed fit immediately after a window or font size change and checks the fit again when it restores the screen after reattachment.\
   If the session grid differs from the local fit, the terminal MUST request its fitted size once.\
   A size event alone MUST NOT start another request, so two clients with different sizes can stay attached.\
   The engine then sends the event `session.resized` with the size to each attached client, before the output that follows the change; each terminal takes that size.\
   A terminal MUST change its size only at that event, after it draws the output that came before the event.\
   The output before the event is for the size before it: a terminal that changes its size first draws that output in the wrong cells, and its screen is no longer the screen of the engine.\
   So the web UI asks for the size of the tab with `session.resize`, and its terminal keeps the size of the session until the event.\
   Known limit: the engine and the terminal each wrap the long lines of the scrollback again by their own rules, so these lines can differ until the next screen frame.
7. The engine does `session.attach`, `session.detach`, `session.hide`, `session.clear`, `session.write`, and `session.resize` when it reads them, in the order of the connection, and they never wait for the pseudo-terminal.\
   The web UI sends the input of each session in order.\
   While it waits for a reply, it combines consecutive writes with the same encoding.\
   It sends size changes independently and keeps only the last size that it did not send.\
   Attach and detach wait for both queues. Neither queue can pass an attach or detach.\
   The web UI keeps at most 1 MiB of input without confirmation per session.\
   If a write fails, the connection closes with input pending, or the limit is exceeded, pause input and discard pending writes.\
   Show the number of bytes without confirmation. Never show the input or send it again.\
   **Resume input** accepts new input only.
8. The session ends when its shell ends.\
   The engine then reads the output that is left, for at most 1 second, and sends it.\
   After it, each attached client gets the event `session.ended` once, with the exit code (a number from 0 to 4,294,967,295, or none) and the signal that ended the shell (a number, or none; always none on Windows), and no frame of that session after it.\
   Then the engine removes the session and closes the pseudo-terminal, also while a job that outlives the shell keeps it open: the engine stops the read and the write of the pseudo-terminal, and the jobs that are left get the hangup of their terminal, as when the user closes a terminal window.
9. `session.kill` does what the close of a terminal window does: the engine sends SIGHUP to the shell and to the foreground job, and closes the pseudo-terminal when the shell ends.\
   A condition variable wakes the waiting thread when the session ends.\
   If the session is still running at the 3-second deadline, the engine sends SIGKILL to the shell and the foreground job.\
   When the user closes a terminal, only that client MUST acknowledge screen frames without restoring them from the time it requests `session.kill`.\
   If the request fails, the client MUST attach again to recover the screen of an open tab.\
   When the shell exits on its own, each attached terminal MUST still show the last output, even in a hidden tab.\
   When the web UI disposes of a terminal, it releases the history of that terminal and its reference to the find controls.\
   On Windows, it closes the ConPTY and continues to read the output on its own thread until the end.\
   If a tab or the engine closes during shell startup, stop the starting process before closing its console.\
   Closing the console first can make Windows report a startup error (`0xc0000142`).\
   Check immediate close with and without an attached client, normal shell exit, and shutdown of active sessions.\
   The change MUST preserve the exit event and MUST NOT affect a different session.\
   Known limit: a program that left the terminal, or a background job that ignores SIGHUP, can continue.
10. On Windows, the console host of a session (`OpenConsole.exe` or `conhost.exe`) MUST end with the session.\
    The host usually ends when its ConPTY closes or when the engine process ends.\
    A host that another program holds, or that hangs, does not: it stays with its shell, and its program file stays in use, which blocks a later build or update.\
    So the engine puts the host and the shell of each session in a job object that ends them when it closes.\
    The job closes when the session is gone and when the engine process ends in any way, also in a crash or a failed test.\
    10 seconds after the ConPTY closes, the engine also ends what is left in the job.\
    That is longer than the time that Windows gives each console program to handle the close of its console (5 seconds by default).\
    The close of the ConPTY can wait for the host, so it runs on its own thread.\
    A program that the shell starts is not in the job, so it continues as after the close of a console window.\
    The engine finds the host of each new ConPTY as the new `OpenConsole.exe` or `conhost.exe` child of its own process, and it opens one ConPTY at a time for this.\
    Known limit: a host that the engine cannot find, or a session whose job the system refuses, has no job, and its host can stay as before.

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
   The primary uses `shutdown` without `force` to retire an earlier engine only when that engine can stop safely ([Engine versions](engine.md#engine-versions)).\
   `force` stays in the protocol for the engines and the apps of protocol 4 and earlier.

Status: the sessions of the engine are done (M4), in `crates/vvorkflow-engine/src/session.rs`, with the methods, the frames, the events, and `shutdown` with `force`.\
The engine in `crates/vvorkflow-engine/src/terminal/` follows the screen model of xterm.js 6.0.0.
The desktop tests compare the restored screen with the pinned xterm.js version, including the way it wraps long lines after a resize.\
The terminal tabs show the real sessions: New terminal on the Welcome tab (`Ctrl+Shift+~`, Shift with the key of `` ` ``) starts a session in the first open worktree, a tab that stays hidden for 5 minutes drops its terminal, and the close of a terminal tab ends the session, after a question.\
The primary uses the sessions of an earlier engine and stops it only when it has no session ([Engine versions](engine.md#engine-versions)).
