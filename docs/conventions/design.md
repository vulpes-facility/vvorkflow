# Design

The design source is the code: the tokens, the components, and the stories of `apps/desktop`.\
There is no separate design file.

## Tokens

1. Write each raw design value only in `apps/desktop/src/app/styles/tokens.css`, as a primitive `--vv-*`.
2. Give each primitive its role with a semantic variable, in both the light theme (`:root`) and the dark theme (`.dark`).\
   A semantic variable MUST refer to one primitive with `var(--vv-*)`.
3. Use the semantic variables only through the Tailwind utilities of `src/app/styles/index.css`, for example `bg-editor` and `text-muted-foreground`.\
   Do not write a raw color in a component, and do not use an arbitrary color class.\
   A size, a font size or a radius also comes from a utility of the theme or a `--vv-*` token, also inside `min()` or `calc()`: do not write a raw length, such as `text-[0.8rem]`, in an arbitrary value.\
   Merge classes only with `cn` of `src/shared/lib`, which knows each name that the theme adds, such as the font size `text-ui` and the size `h-row`; a later class of a group replaces an earlier one, and a class of another group with the same prefix, such as the color of `text-primary-foreground`, stays.
   oxlint refuses an import of the `cn` package in `src/`, and `apps/desktop/tests/class-names.test.ts` checks each name of the theme.
4. Map each third-party theme, such as dockview, to the semantic variables, as `src/app/styles/dockview-theme.css` does.
5. The app icon is the exception to rule 1, because an icon file cannot read `tokens.css`.\
   Its source, `apps/desktop/src-tauri/icons/icon.svg`, keeps the sRGB values of the tokens that it uses.\
   After a change to it, run `pnpm --filter @vvorkflow/desktop tauri icon src-tauri/icons/icon.svg -o src-tauri/icons`, and keep only the desktop sizes.\
   For the macOS tray template, keep the two paths and their group from the same SVG, use black strokes on transparency and set the view box to `148 148 728 728`.\
   Run the icon command on that SVG with `-p 22 -p 44` and save the outputs as `trayTemplate.png` and `trayTemplate@2x.png` in the same icon folder.
6. `apps/desktop/tests/design-tokens.test.ts` checks these rules in part:\
   the structure of `tokens.css` (rules 1 and 2), raw color values, raw lengths in arbitrary values and Tailwind palette colors in `src/` (rule 3), and the contrast rules below.\
   It does not check opacity modifiers such as `bg-primary/80`, so check those in review.\
   When you add a semantic color, add its pairs to that test.

## Related information

Use spacing, alignment and text weight to group related fields.
The app MUST NOT insert middle dots between fields.
When space is tight, put secondary information on a separate line.
Keep punctuation in user content, commit messages and terminal output intact.

## Accessibility

The app MUST conform to WCAG 2.2 Level AA.

1. Text MUST have a contrast of 4.5:1 or more against each surface that it is on, also in the hover and pressed states.\
   Give a state its own opaque semantic color, such as `--primary-hover`, and not a color with alpha, so that the test can check it.\
   Icons, focus indicators, and control boundaries MUST have 3:1 or more.\
   `--subtle-foreground` is for icons only, because it meets 3:1 and not 4.5:1.\
   A hairline that only divides two regions is decoration and MAY be fainter.\
   When a hairline is also a control, such as the separator of the side bar, a grip with the `--grip` color identifies the control.
2. Each pointer target MUST be 24 by 24 CSS pixels or more.\
   This is why a list row is 24 px high.\
   A check box is the shared `Checkbox`, which is 24 by 24 CSS pixels, so a row with a check box, such as a line of partial staging, is 24 px high too.\
   Keep the root font size at the default 16 px, because the Tailwind sizes are in rem.\
   `pnpm screens` measures each target of each screen.\
   Mark a target that is not a control, such as the close icon of a tab, with `data-pointer-target`.
3. Each control MUST work with the keyboard, and MUST show the focus with the opaque `--ring` color.\
   Do not put an opacity modifier on a focus color, such as `ring-ring/50`.\
   When a change removes the focused element, hides it, or makes it inert, move the focus to a visible control, as `useFocusRescue` does for the side bar and its views.\
   When the user opens a new tab, its main control MUST receive keyboard focus inside the app.\
   An open of a tab that is open already, such as Open preview for a file with a preview, shows that tab and gives its main control the focus in the same way.\
   A primary pointer press on a tab of the editor area MUST give the focus to the same control in the same event, as in VS Code and Windows Terminal: the text input of a terminal or an editor, or the content area of a tab without a text input, such as the Welcome tab, Settings, a preview or a media file.\
   The tab does not keep the focus ([Keyboard focus and the IME](../architecture/terminals.md#keyboard-focus-and-the-ime)).\
   The keyboard navigation of the tabs, the tab menu, the middle button and a drag do not change.\
   A diff gives focus to the changed text.\
   A slow read MUST NOT take focus back after the user moves it.\
   Workspace restoration and session list updates MUST NOT request focus or activate the window.\
   A composite control, such as a tree, has one tab stop, and the arrow keys move in it.\
   A view that holds one turns off the focus of its scroll area (`contentFocusable`).\
   F6 and Shift+F6 move the focus between the regions of the window, in this order: the activity bar, the side bar, the tabs of the editor area, the content of the editor area, and the status bar (`useRegionShortcuts`).\
   A terminal gives F6 to its program, so the shortcut of the Explorer is the way out of a terminal (see [Terminal](#terminal)).\
   The shortcut of a view, such as `mod+Shift+E` for the Explorer, shows the view and moves the focus to its first tab stop, as in VS Code.
4. Each control without visible text MUST have an accessible name.\
   When a control has visible text, its accessible name MUST contain that text.
5. Do not show a meaning with color alone.\
   For example, a git status has a color and a shape.
6. Each action that uses a drag MUST also have a way that does not use a drag, for example a context menu item or a command.\
   A tab moves with the items of its menu: move to the next or the previous group, and split right.\
   Split right moves a terminal, a browser page, Welcome, Settings or Pager to a new group, and opens a file in a new pane there, after which **Close** takes the old tab away.\
   Shift+F10 or the Menu key opens the menu of the focused tab (`useTabMenuKeys`).\
   The side bar width changes with the menu of its header row, or with the arrow keys on the separator.\
   A double-click on the separator gives the side bar its default width, `--vv-sidebar-w`, as **Default width** in that menu does: the panels of `react-resizable-panels` go back to their `defaultSize` at a double-click on their separator.
7. A control that is inside a tab or a row, such as the close icon of a tab, is a pointer target only.\
   Give its action a keyboard shortcut or a menu item, so that interactive controls do not nest.\
   In a terminal on Windows and Linux, the program takes the Ctrl shortcuts, so leave the terminal first with `mod+Shift+E` (see [Terminal](#terminal)).
8. The window MUST reflow at 320 CSS pixels wide, as at 400 % zoom, with no horizontal scroll.\
   At `--vv-narrow-max-w` (640 px) and less the side bar closes by itself.\
   There the activity bar and `mod+B` open it as a drawer under the header row and over the editor area.\
   The editor area and the status bar are inert until Escape or the activity bar closes the drawer, and the header row with the window buttons stays usable.\
   Each tab that the drawer or the palette opens, such as a file of the Explorer, a match of the Search view or a change of Source Control, closes the drawer first, so that the tab shows and takes the focus.\
   In a wider window the side bar cannot make the editor area narrower than `--vv-editor-min-w`.\
   The Welcome tab lays out by the width of the editor area, and the status bar items wrap to more rows.\
   The editor content and the terminal are two-dimensional content, which the criterion leaves out.
9. Respect `prefers-reduced-motion`.\
   A dialog, popover, menu or command palette MUST release keyboard input as soon as it starts to close.\
   During the exit animation it MUST NOT take focus from another control.\
   Only menus, popovers, and the command palette move, for 120 to 160 ms.
10. `pnpm screens` checks each screen story with axe-core, for the rules of WCAG 2.0, 2.1, and 2.2 at Level A and AA.\
    It also measures each pointer target, and finds horizontal scroll in the page and in each scroll area.\
    A screen MUST pass all of these checks.\
    The checks leave out the focus guards of Base UI (`[data-base-ui-focus-guard]`), visually hidden spans of 1 by 1 CSS pixels that keep the focus order of a popup, because they are not controls: in WebKit on macOS, Base UI gives them `role="button"` only so that its focus trap catches the cursor of VoiceOver (`e2e/screen-checks.ts`).\
    Each axe-core check of a spec MUST use the same audit, `audit` in `e2e/screen-checks.ts`: the same rules, the open popups in their portals, and no focus guard.

## Shell

The shell follows value 5 of the [core values](../core-values.md).

1. The activity bar and the side bar take the full window height.\
   Their top row is a strip with the height, the background, and the bottom border of the title bar, and no vertical border.\
   So the strip and the title bar stay separate elements but look like one header row across the window.\
   The mark of vvorkflow MUST align with the activity icons when the system window buttons are absent.
   When macOS shows the buttons, the mark follows them in the open side bar.\
   The view title of the side bar is in the row below the strip, at the height of the editor tabs.
2. On macOS the window has an overlay title bar, and the system window buttons are in the top-left corner.\
   On Windows and Linux the window has no decorations, and the title bar holds the window buttons of the platform.\
   The title bar shows the name of the workspace of the window, and the branch when the workspace has one project.\
   The title of the native window is the name of the workspace and `vvorkflow`, such as `atlas - vvorkflow`, or `vvorkflow` with no workspace, so that the taskbar and the window switcher tell the windows apart.\
   When the menus and the window buttons share a narrow title bar, hide the workspace and branch to keep the buttons in view.\
   `src-tauri/tauri.macos.conf.json` repeats the whole window object of `tauri.conf.json`, because Tauri merges the platform file as a JSON Merge Patch, which replaces an array and does not merge it.
3. The title bar and the top strip of the activity bar and the side bar drag the window (`data-tauri-drag-region`).
4. When the side bar is closed on macOS, the window buttons reach into the title bar, so the title bar content starts after them.
5. Actions open from context menus, as value 5 says.\
   The desktop workbench MUST prevent the default browser menu in debug and release builds.\
   A right click on an empty area of the tab strip, status bar, side bar, activity bar or Welcome tab MUST open no menu.\
   Web pages in browser tabs and terminal sessions keep their own controls.\
   A right click, Shift+F10 or the Menu key in a code editor MUST open Cut, Copy, Paste and Select all with the shortcuts of the platform.\
   A text field MUST also show Undo and Redo.\
   The edit menu MUST disable commands that cannot apply to the current selection, access or history.\
   Escape MUST close the menu and return focus to the editor or field without closing its dialog.\
   If two menus close together, only the menu that received the last input MAY return focus.\
   Other context menus show only the actions that apply now, and hide the others.\
   When an action opens a new tab, its content receives focus after the menu closes.\
   When an action takes away the element that opened the menu, the focus goes to the element that is active after it.\
   Otherwise the focus goes back to the element that had it before the menu opened.\
   A press that opens a menu on a part that cannot take the focus, such as the side bar header, keeps the focus where it is.
6. A question to the user, such as the name of a new project, is a modal dialog over a scrim (`--scrim`).\
   The dialog keeps the focus and blocks window shortcuts (`hasModal`).\
   Before the action starts, Escape MUST close the dialog and discard changes.\
   When the dialog closes, focus MUST return to the control that opened it.\
   If the action removes a row, move focus to the next row or, for the last row, to the previous row.\
   If a refresh removes a device or its action before confirmation, close the dialog and move focus to the nearest available row.\
   If another window changes the remote connections switch during an address edit, keep the draft, disable submission and explain the change.\
   While the engine applies a change, the dialog MUST show progress and stay open.\
   If the change fails, the dialog MUST show the error and keep the input.\
   Each time a dialog opens, it MUST discard input that the user did not save.\
   An edit dialog MUST show the current values.\
   The Rename dialog MUST focus the name field and set the selection before it first appears or accepts input.\
   Select the text up to the last dot. If there is no dot after the first character, select the whole name.\
   The first typed character MUST replace the selection.\
   If the first key is Shift+F10, the edit menu MUST open with Copy enabled.\
   A dialog for a new name MUST start empty.\
   A control that opens a list for a single choice SHOULD use the command palette (`ChoiceButton`).\
   The palette MUST mark the current value separately from the option under the keyboard cursor.\
   Filtering and moving through options MUST NOT change the value.\
   Escape MUST cancel the choice and return focus to the control that opened the palette.
7. Do not write a description under a title, an item, or an empty state.\
   The name, the icon, and the data, such as a path, are sufficient.\
   An error shows as a warning icon, with its message in a tooltip on hover and on keyboard focus, and in an alert for assistive technology.\
   The owner asked for this rule on 2026-11-09.
8. A notice of the workbench, such as a failed workspace backup, a failed save, a file that changed on the disk, a problem with the workspace file, a failed action or a terminal problem, MUST NOT move or resize the editor area, the content of a tab or another region.\
   It shows in the status bar (`Notice`), never as a row above or below a region.\
   The status bar shows one notice at a time, by one rule (`firstNotice`).\
   It shows first the notice that can lose edits, then the result of the last action, also an action of an agent, and then the state of a file, the workspace or a terminal.\
   A notice of a tab, such as a change on the disk, shows only while its tab is active (`PanelNotices`).\
   Until then it waits on the tab: the tab shows the icon of the notice in the place of the unsaved mark, and gives the message after "Unsaved changes" in its description.\
   The notice takes only the free space after the start items, on their row, so it never adds a row to the status bar.\
   With too little space, it covers the items before it on that row, so that its icon and its actions stay whole.\
   Each covered item hides whole and keeps its place, so that no label shows cut, until the notice goes.\
   The text stays on one line and ends with an ellipsis when it is cut.\
   The icon and the text are one button, with the full message as its name and in a tooltip on hover and on keyboard focus, also when only the icon has room.\
   An action with a name, such as **Use disk version**, is a text button, 24 CSS pixels high, before the icon buttons.\
   **Retry** and **Dismiss** are icon buttons of 24 by 24 CSS pixels with a name and a tooltip.\
   An error is in an alert, and information is in a status (WCAG 2.2 SC 4.1.3).\
   These live regions stay in the page without a notice, so that a screen reader reads each new notice.\
   The colors are the tokens of the status bar, with `--destructive` for an error.\
   The text of an error notice comes from one rule (`errorText`): the message of an error, or of a refusal of the app core, which comes as a plain object with a message.\
   The owner asked for this rule on 2026-12-19, after a backup notice pushed the editor down.

## Side bar views

1. A view of the side bar MUST NOT fold out an item in its content.\
   Only these parts fold: a whole section, the Explorer tree, the file groups of the Search results, which are a tree, and the Replace and Filters rows of the Search view, which are tools of the view and fold in their row.\
   Each section that folds as a whole uses `SideBarSection` (`src/pages/workbench/ui/side-bar/side-bar-section.tsx`): one header with the title, an optional count, and optional controls at its end.\
   While a section reads its items again (`busy`), a spinner takes the place of its count, and the name of its header ends with **Refreshing**.\
   A section is open each time its view opens, and the app MUST NOT keep its state.
2. Details MUST open with no change of the layout.\
   A summary and a direct link stay in the row.\
   Short details open in a popover at their control (`Popover` in `src/shared/ui/popover.tsx`).\
   Long text, a long list, and a confirmation open in a modal dialog, with the `Dialog` of `src/shared/ui/dialog.tsx`, as in Settings.\
   A confirmation acts only on the scope that it names when it opens: it binds the engine and the target at that time.\
   When that engine or that target is no longer valid, the confirmation MUST close without an action, and it MUST NOT act on a different scope.\
   A modal dialog is not only for a question (item 6 of [Shell](#shell)).
3. A popover opens from its control with a click, Enter, or Space, and not on hover.\
   Escape, a click outside, and the control close it.\
   When the focus was in the popover, it goes back to the control.\
   A click on another control keeps the focus on that control, also during the exit animation (`keepMovedFocus`).\
   A popover is not modal: Tab can move the focus out of it, and then it closes.\
   While a popover is open, the shortcuts of the window and the input of a terminal keep working (`hasModal`).\
   A shortcut that moves the focus out of the popover, or opens another layer such as the palette, a dialog or a menu, closes it.\
   Such a shortcut acts from the trigger of the popover (`focusOrigin`): the layer gives the focus back to the trigger when it closes, and F6 moves from the region of the trigger.\
   Its targets are 24 by 24 CSS pixels or more, it uses only the design tokens, and it stays in a window of 320 CSS pixels.\
   Content that shows on hover or keyboard focus, such as the tooltip of its control, follows WCAG 2.2 SC 1.4.13: Escape closes it, the pointer can move onto it, and it stays until the user moves away.\
   A tooltip slides in by no more than its offset from its control, so it never moves over the control where the pointer rests.
4. A browser page hides while a popover covers it, because a webview stays over the web UI ([Browser panel](../architecture/workbench.md#browser-panel)).
5. `e2e/details.spec.ts` checks these rules on the `Screens/Details` stories: the place of each row before and after a popover or a dialog opens, the keyboard, the focus, the window of 320 CSS pixels, and the browser page.

## Editor tabs

These rules apply to each kind of tab in each group of the editor area: a file, a diff, a review, a preview, a terminal, a browser page, Settings and Welcome.

1. A tab is as wide as its title, up to `--vv-tab-max-w` (200 CSS pixels), and never wider than its group.\
   The icon, the unsaved mark and the close icon keep their size.\
   The row of the tabs is as wide as the tabs that it shows, also when a tab cuts a long title, so the empty part of the header starts after the last tab, and the count of the hidden tabs and the scroll of the row are right.\
   The limit of the group is a container unit of the header (`100cqw`), because a percentage counts as no limit in the width of the row.\
   While the header shows the count of the hidden tabs, the limit is the part of the row that shows, so that the hidden part of a tab does not count against the size of the targets near it (WCAG 2.2 SC 2.5.8).
2. A longer title ends with an ellipsis on one line.\
   The suffix of a file tab stays, and the file name ends with the ellipsis, as in `very-long-na… (changes)`.\
   A suffix is `(changes)`, `(preview)`, `(read-only)` or the comparison of a review.\
   A suffix that is longer than the tab, such as a commit range, leaves `--vv-tab-name-min-w` for the start of the name.
3. The accessible name of a tab is its whole title.
4. A hover, after the delay of the tooltips, and a keyboard focus of a tab show its tooltip: the whole title, and after it the path of a file or the address of a page, on one line above the tab.\
   When the line does not fit above the tab, as in a narrow window or with a long path, the tooltip opens under the tab.\
   The tooltip never covers its tab, also while it slides in.\
   A terminal, Settings and Welcome show only the title.\
   Two files with the same name are different in the paths of their tooltips.\
   Escape closes the tooltip, and the pointer can move onto it (WCAG 2.2 SC 1.4.13).\
   The close icon keeps its own tooltip, and the tab menu and a drag close the tooltip of the tab.\
   The focus that the tab menu gives back when it closes is not a new keyboard focus, so the tooltip stays closed.\
   A browser page hides while a tooltip covers it, because a webview stays over the web UI; a tooltip at the side of the page, such as the tooltip of its tab above the tab, leaves it shown ([Browser panel](../architecture/workbench.md#browser-panel)).
5. A row with more tabs than it shows scrolls on one line.\
   The selected tab of each group and the focused tab show in their row.\
   When the row changes width, at a resize of the window, a move of a divider, a split or a maximize, it scrolls the least that shows the whole selected tab, as VS Code reveals its active tab at each layout (`keepActiveTabsInView`).\
   When a split opens or closes and moves a group or a branch of groups, each row that moved MUST show its selected tab again, even at the same width.\
   A change of layout MUST preserve the user's scroll position in other rows that keep their width.\
   The count of the hidden tabs keeps its width, so that a scroll does not change the width of the row.
6. The focus ring and the accent line of the active tab follow the bounds of the tab.\
   The keyboard navigation, the tab menu, the middle button, a drag and a press on a tab do not change (see item 3 of [Accessibility](#accessibility)).
7. A pinned tab shows a pin in the place of the close icon, and an unpin icon while the pointer is over the pin; the pin is a pointer target only, as the close icon is.\
   Its unsaved mark or its notice mark shows next to the pin, so that the pin never hides it (WCAG 2.2 SC 1.4.1).\
   A pinned tab keeps the width rule of item 1, so that its title stays readable.
8. The menu of a tab has, in this order: **Pin tab** or **Unpin tab** and **Keep open**; the close actions; the split and the moves; the paths of a file; and the actions of a file, such as **Open changes**.\
   A separator divides the parts, and the menu shows only the actions that apply.
9. A file tab shows the icon of the type of its file ([File icons](#file-icons)).\
   A diff, a review and a preview keep the icon of their kind.

## Settings

1. The Settings tab opens on **Appearance** and shows one category at a time.\
   Show the full list only when the user selects **All settings**.\
   Keep short descriptions for consequences or choices that the label cannot explain.\
   A wide tab shows the categories on the left.\
   A narrow tab uses the command palette to select a category and puts each control below its label when space is limited.\
   The list of the settings is the content area of the tab.\
   When Settings opens, also on a category, and when the user presses its tab, the content area MUST take the focus, so that the arrow keys and Page Up and Page Down scroll it.\
   No setting changes until the user moves to a control with Tab or the pointer, so an arrow key never changes the color theme.
2. Search covers all categories that have controls in the current window.\
   A change of category clears the search.\
   Clearing the search restores the previous category.\
   A search or a change of category MUST preserve unfinished input.
3. Show the app terminal profile first.\
   Put the workspace and project profiles in a disclosure and expand it for matching searches.\
   If the workspace or a project has no available profile of its own, its row shows which profile a new terminal will use and where it comes from.
4. The **Engine settings** command MUST open **Engine** in the one Settings tab.\
   Clear the search and scroll to the top of the category.\
   Show the remote connections switch, the devices and the idle preference in the category.\
   Show the actions to send and receive pairing requests before the advanced methods for certificates and local forwards.\
   The editor tabs, settings search and category controls MUST stay in place when the user scrolls the results.
5. **Hotkeys** MUST show a search field above a table with **Command** and **Hotkey** columns.\
   Include commands with no assigned key.\
   Show the reset action in each row that has a user shortcut.\
   The field of a command shows its first key, and the other keys of the command show under the field, as the description of the field.

## Agents

1. The Agents view has three sections that fold as a whole: **Allowance**, **Workspace**, and **User** (item 1 of [Side bar views](#side-bar-views)).\
   **Refresh** in the header of the side bar reads the programs, the user files, and the usage reports again.
2. **Allowance** has one flat row for each supported agent.\
   The row shows the agent name and the freshness of its report: **Updated** or **Stale as of** with a local time, **Checking**, **Waiting for limits**, **Usage unavailable**, or **Not installed**.\
   Under the name, each limit window shows its period, a meter of the allowance left, the percentage left, and its local reset time when it is available.\
   The windows of a group of models, as Antigravity reports them, show under the name of their group.\
   A refresh keeps the last figures visible.
3. Activating the row of an agent opens its usage details in a popover at the side of the row: the status and the engine, and the source, the update time, and the token and cost figures when the report has them.\
   A click anywhere on the row opens the popover.
4. **Workspace** shows the instruction files of one worktree of the workspace, each with its path relative to the worktree.\
   The picker changes only the worktree that this section shows.
5. **User** shows the instruction files in the home folder and in the configuration folders of the agents on the local engine.\
   On a remote engine, it says that only the local engine shows them.\
   They open in read-only editor tabs, apart from the files of the workspace.
6. The Agents view is read-only.\
   It shows no executable path, no custom command, no Pager state, and no setup text: **Settings > Agents** and **Settings > Plugins** show them.\
   Opening the view and refreshing it MUST NOT start a terminal or change a plugin.
7. In **Settings > Agents**, each agent has **Path** above **Arguments**, with the input fields to the right of their labels.\
   Each field is a single-line input.\
   Only **Start** runs the saved command.\
   **Save** and **Reset** apply only to that agent on the selected engine.\
   Cancel and Escape MUST discard edits without a change to the saved command.
8. **Settings > Plugins** shows **Pager** on the local engine.\
   It shows **Install** or **Uninstall** beside the version, and **Use** with the IDE version when a switch is available.\
   A dot on **Settings** and an icon beside each agent show what needs attention.\
   On hover and keyboard focus, the dot shows a summary, and the icon shows the agent, the versions, the session information, and the action.\
   For Pager in Codex, the `/hooks` action stays until Codex confirms the approval of all seven hooks.\
   A failure to read the approval state shows its reason.\
   Both marks go away when the problem is solved.
9. **Settings > Plugins** shows the usage source and the last Claude Code report.\
   The app MUST change the Claude Code status line only after consent in a modal dialog in **Plugins**, the same dialog as the other confirmations in Settings.\
   The dialog shows the file and the command, closes on Escape, and gives the focus back on cancel.\
   Removal MUST restore the previous state only when the entry is unchanged.\
   For an existing command, **Plugins** shows the one line to add and leaves the command unchanged.

## Pager

1. The side bar has two sections, **Rooms** and **Agents**, which fold as a whole ([Side bar views](#side-bar-views)).\
   The header of each section shows the count of the items that match.\
   **Rooms** stays when there is no room, and says so.
2. A room row shows the room ID and the count of its members, or **Ended** for a room that only the history keeps.\
   The details button at the end opens the description and the members in a popover.
3. The **Group agents by** menu in the **Agents** header has three radio items, **Workspace**, **Machine** and **No groups**.\
   The field above the list filters agent names without regard to case.\
   Announce the number of matches only while the filter has text.\
   Each group has a list of agents.\
   Group headings MUST NOT fold.\
   Put the current workspace first in **Workspace** and the **Ended** group last in all modes.\
   Omit empty groups.\
   A row shows the agent name and the first four characters of its ID above the machine and the workspace, with the icon centered across the lines.\
   The tooltip shows the full ID and the location on hover and keyboard focus.
4. Click, Enter or Space on a row activates the [Pager tab](../architecture/workbench.md#pager-view) and focuses its named history region.\
   The row that the tab shows has `aria-current="true"`.\
   In a room, **Room member** selects all members or one member.\
   The name filter in the side bar keeps the selection and the records in the tab.
5. The tab shows the count of records the engine could not save above the records.\
   Each message shows the sender, recipient or room, local time, delivery mark, full selectable plain text, message ID, reply reference and each delivery and acknowledgment in the tab.\
   When the sender and the recipient have the same name, each name has the first four characters of its ID.\
   A join, a leave and a description change show the time.\
   A launch shows the details and, when present, the read-only **First prompt**.\
   **Show older** adds the next page.
6. **Clear history** in the tab opens a confirmation that names the selected agent, the room or the whole history of the engine when there is no selection.\
   It says that unacknowledged messages stay and binds the scope when it opens (item 2 of [Side bar views](#side-bar-views)).

## Workspaces

1. The view has one section for each engine that a window uses, named as the connection manager names the engine, with the local engine first (item 1 of [Side bar views](#side-bar-views)).\
   Each header shows the count of its workspaces.\
   An engine that gives no list shows its error as the text of its section, and has no count.
2. A row shows the icon of a workspace file or a folder, the name, and the path, which loses its start first when the row is too narrow.\
   Under the name, the row tells its facts in words: its running terminals, its unsaved edits, and its window.\
   A row with no fact has one line.\
   The workspace of the window has a heavier font and `aria-current`.
3. A disabled item of the menu of a row shows its reason under its name, in the same item.\
   The palette list shows the engine and the window of each choice after its name, and marks the workspace of the window.
4. The status bar shows the name of the workspace of the window after the engine, with the icon of a workspace file.

## File icons

1. Each list of files shows the icon of the type of each file before its name: the Explorer, the editor tabs, Quick Open, the Search results, the changes of Source Control, and the file lists on Android.\
   `FileTypeIcon` of `apps/desktop/src/shared/file-icon/` draws the icon, and `fileIcon(name)` gives its icon and its tone.\
   A view gives only the name of the file, and does not keep its own map of the types.
2. `fileIcon` reads the name in this order, without regard to case on each system:\
   the whole name, such as `Cargo.toml` or `.gitignore`;\
   the longest known extension, such as `d.ts` or `test.ts` before `ts`;\
   the category of an extension;\
   and then the generic file icon.\
   The leading dot of a dotfile starts a suffix, so `.bashrc` has the suffix `bashrc`.\
   A lock file, such as `Cargo.lock` or `pnpm-lock.yaml`, shows the lock, and a Cargo manifest shows Rust.
3. A language or a tool has the icon of the [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme), in one color.\
   `pnpm --filter @vvorkflow/desktop generate:file-icons` writes the outlines of the icons from the version of the package that `package.json` pins to `material-icons.gen.ts`, with the MIT license of the icons in its header and in `material-icon-theme.LICENSE` beside it.\
   The app does not fetch icons at run time and does not import the package.\
   Use only an icon that stays clear in one color.\
   A type whose icon needs its colors, such as pnpm or Dart, gets the icon of its category.\
   `apps/desktop/tests/file-icons.test.ts` checks that the generated file is the output of the generator.
4. A type with no icon of its own has the lucide icon of its category: code, configuration, document, image, video, audio, archive, spreadsheet, font, key, or binary.\
   An unknown type has the generic file icon.
5. The tone of an icon is one of the eight `--file-*` colors, blue, teal, green, yellow, orange, red, purple and magenta, or `--subtle-foreground` for code, configuration, documents, binaries and unknown types.\
   A tone follows the usual color of the language or the tool, so that languages of one hue share a tone.\
   Each tone has 3:1 or more on each surface that lists files, in both themes: the side bar, the tabs, the palette and its active option, the hover and the selection.
6. The icon is decoration (`aria-hidden`).\
   The name beside it shows the extension, so the color is never the only sign.\
   A git status colors only the name, and a cut entry keeps the scissors.

## Explorer

The Explorer follows value 4 of the [core values](../core-values.md).

1. The tree shows each repository, then its worktrees, then the folders and the files of each worktree.\
   A worktree shows its branch and its path, and the current worktree has a heavier font.\
   In a project with linked worktrees, the main worktree has a house in the foreground color in the place of the branch icon, and each linked worktree keeps the muted branch icon.\
   The name of the tree item says "main worktree", and the tooltip of each of these rows says **Main worktree** or **Linked worktree** with the whole path.\
   Hidden worktrees count too, so a hide changes no icon of another row.\
   A project with one checkout has the branch icon and no such tooltip, because nothing needs to be told apart.\
   The desktop reserves 24 by 24 CSS pixels for its eye on hover or focus.\
   The eye hides the row, as does **Hide from Explorer** in its menu.\
   After a hide by keyboard, focus moves to the next visible worktree or to the project when no worktree follows.\
   A project with hidden worktrees shows their number and a crossed-out eye.\
   It toggles their display, as do **Show hidden worktrees** and **Hide hidden worktrees**.\
   A displayed hidden row uses muted text and a crossed-out eye to restore it, as does **Show in Explorer**.\
   Each eye has a tooltip and its action describes the tree item for screen readers.\
   The pointer targets MUST NOT change the selection or start a drag.
2. The tree follows the [tree pattern of WAI-ARIA](https://www.w3.org/WAI/ARIA/apg/patterns/treeview/).\
   Its items are one flat list with `aria-level`, `aria-setsize`, and `aria-posinset`, so that the name of an item is only the text of its own row.
3. A git status has a color, a shape (`GitStatusMark`), and a name for screen readers, and no letter.\
   There are three colors: green for a new file (added or untracked), amber for a change, and red for a deletion or a conflict.\
   The shape tells them apart: a plus for a new file, a dot for a change, a minus for a deletion, and a warning for a conflict.\
   An ignored file has the muted color, its name is in italics, and it has no shape.\
   A folder and a worktree show the most important status in them, in this order: conflict, deleted, modified, added, and untracked.\
   A folder that git reports as a whole, such as an ignored or an untracked folder, and each path in it, have the status of that folder.
4. The Explorer reads a folder only when the user opens it, and each folder above it is open (`buildTree`).\
   So a large folder, such as `node_modules`, costs nothing until the user opens it.\
   The stories serve sample data through the same `ExplorerSource` as the engine.
5. Each level moves in by `--vv-tree-indent`, through the `tree-inset` utility.\
   An empty folder has no expanded state.\
   When an update takes away the focused row, the focus and the selection move to its next sibling, its previous sibling, or its nearest visible ancestor, in this order.
6. A file shows the icon of its type ([File icons](#file-icons)).\
   A repository, a worktree and a folder keep their own icons.
7. A drag of entries ([Explorer drags](../architecture/workbench.md#explorer-drags)) shows its target on one fixed layer over the layout, with no change of the layout: a ring on a row, and a border on a terminal or on the part of an editor group that the drop fills.\
   The badge at the pointer uses `--popover`, and a copy shows the word **Copy** with an icon, so no state depends on color alone (SC 1.4.1).\
   Each drag has an action with no drag, in the menu of the row and with the keys (SC 2.5.7).
8. The tree selects one or more rows, as the Explorer of VS Code does, and tells the selection to screen readers (`aria-multiselectable` and `aria-selected`).\
   A click selects only its row, and also opens a file or opens or closes a folder ([Tabs](../architecture/workbench.md#tabs), rule 8).\
   Ctrl+click, or Command+click on macOS, adds its row to the selection or takes it out, also the last selected row, so that no row stays selected.\
   Shift+click selects the rows from the anchor to its row, and Ctrl+Shift+click, or Command+Shift+click on macOS, adds those rows to the selection.\
   A click with one of these modifiers MUST NOT open a file or open or close a folder.\
   The anchor is the row of the last selection with no Shift: a click, a Ctrl+click or Command+click, a move of the focus, or Space.\
   Shift with Up, Down, Home or End moves the focus and selects the rows from the anchor to the focus.\
   With no modifier, a move of the focus with an arrow key, Home or End selects only the row of the focus, and so does Space.\
   Ctrl+Space, or Command+Space on macOS, adds the row of the focus to the selection or takes it out.\
   Ctrl+A, or Command+A on macOS, selects each row of the tree outside the closed folders, also the rows out of view.\
   With no menu open, Escape cancels a cut or a copy first.\
   Else, with more than one selected row, it keeps only the row of the focus selected, and with one or no selected row it does nothing.\
   A right click on a selected row keeps the selection, and a right click on another row selects only that row, also when the row has no menu.\
   A row that a closed folder hides, or that an update takes away, leaves the selection.\
   `apps/desktop/src/pages/workbench/model/explorer-selection.ts` has these rules, and `apps/desktop/e2e/explorer-selection.spec.ts` checks them.
9. The menu of a selected row and the keys act on each selected row.\
   **Open** opens each selected file in a normal tab, in the order of the tree, and the menu has it only when a file is selected.\
   Enter on Windows and Linux, and Command+Down on macOS, open the selected files in the same way, and open no folder, when a file or more than one row is selected.\
   Else, when no row or only the row of the focus is selected, they select that row, and open its file or open or close its folder; with one other selected folder, they do nothing.\
   **Open to the side** follows rule 21 of [Tabs](../architecture/workbench.md#tabs).\
   **Cut**, **Copy** and **Move to trash** take each selected file and folder once, with a selected folder for its whole subtree, and no worktree or repository ([Entries](../architecture/files.md#entries), rules 6 and 7).\
   A drag that starts on a selected file or folder takes the same entries.\
   A worktree or project drags alone ([Explorer drags](../architecture/workbench.md#explorer-drags), rule 1).\
   Its menu offers **Move up** and **Move down** when there is a sibling in that direction and the user can change the order.\
   **Paste** puts the cut or copied entries in the folder of the row of the menu, or of the row of the focus for its key: the folder itself, the folder of a file, or the root of a worktree.\
   **Copy path** and **Copy relative path** copy the paths of the selected rows that they take ([Entries](../architecture/files.md#entries), rule 8).\
   With more than one selected row, the menu MUST NOT show an action on one entry: **New file…**, **New folder…**, **Find in folder…**, **Rename…**, **Open in default app**, **Open in external terminal**, **Open with**, the action that shows the entry in the file manager ([External apps and file managers](../architecture/files.md#external-apps-and-file-managers)), and **Remove from workspace**.\
   The key of Rename renames only the row of the focus.

## Search view

1. The search field MUST use the width of the side bar.\
   Put the search action at the end of the field.\
   When the user opens **Replace**, show the replacement field below the query and move focus to it.\
   **Replace All** MUST still ask for confirmation.
2. Group the match options together and keep **Replace** and **Filters** on the same row when space permits.\
   Show the number of active filters even when the filter fields are hidden.
3. Group matches by file.\
   Each file shows the icon of its type before its name ([File icons](#file-icons)).\
   Align the counts and line numbers in separate columns.\
   A long line MUST show the match before the surrounding text.\
   The full line preview and file path SHOULD be available on hover.

## Terminal

A terminal is a tab of the editor area (value 5 of the [core values](../core-values.md)).\
An agent runs its real TUI in it (value 3).

1. The terminal uses xterm.js with its WebGL renderer on macOS and Windows.\
   It uses the DOM renderer on other platforms, when WebGL is unavailable, when the drawing resolution does not match the display or when the context cannot recover.\
   Only a terminal that shows holds a WebGL context.\
   It reads its theme from the color tokens with `readColorToken`, which converts the OKLCH values to sRGB, and it follows the color scheme.\
   It opens after its font loads, so that the cells have the right width.\
   The xterm.js image add-on draws SIXEL and iTerm2 inline images in the same terminal.
2. Each ANSI color MUST have a contrast of 4.5:1 or more against `--terminal`, except black in the dark theme, and white and bright white in the light theme.\
   A program also uses those as backgrounds.\
   The terminal raises the contrast of each color to 4.5:1 at run time (`minimumContrastRatio`), so the colors that a program picks also meet SC 1.4.3.\
   A selection has its own opaque background and foreground.
3. The program takes each key that the terminal emulators of the system give to a program, also Tab, Escape, and the function keys, such as F6.\
   `terminalKeyTarget` decides the exceptions, which are the keys that those terminal emulators keep for themselves.\
   It reads each key by the [keyboard rule](../architecture/workbench.md#keyboard), so a letter below is the letter that the layout prints:
   - On macOS, use the copy and paste keys of Terminal.app before workbench shortcuts.\
     Command+C copies selected text. Command+V pastes the clipboard.\
     Shift+Command+V and the middle button paste the terminal selection.\
     Other Command shortcuts go to the workbench. Ctrl+C and Ctrl+V go to the program.
   - On Windows, use the copy and paste keys of Windows Terminal 1.25 before workbench shortcuts.\
     A drag selects text without copying it. Ctrl+Shift+A selects all text. Escape clears a selection.\
     Ctrl+C, Ctrl+Shift+C, Ctrl+Insert and Enter copy selected text and clear the selection.\
     Without a selection, Ctrl+C interrupts the program and Enter goes to the program.\
     Ctrl+V, Ctrl+Shift+V and Shift+Insert let the WebView paste once, in the order of the input and with the [paste warnings](../architecture/terminals.md#paste-warnings) and the [paste filter](../architecture/terminals.md#paste-filter) of Windows Terminal.\
     A middle click does not paste.\
     Send clipboard reads and subsequent input in user order. Keep at most 1 MiB of data behind a pending read.\
     If a read fails, the terminal loses focus or the limit is exceeded, discard pending reads and input, including Enter.\
     If the program requests mouse events, give it the mouse unless the user holds Shift.\
     Only registered Ctrl+Shift letter and digit shortcuts run workbench commands. Send other Ctrl+Shift letters to the program.\
     Ctrl+Shift with a digit from 1 to 9 goes to the workbench, as Windows Terminal keeps it for its tabs, and Ctrl+Shift with the key of `` ` `` goes to the workbench for **New terminal**.\
     An IME keeps its keys during composition. A character from AltGr stays a character.\
     A terminal of a session on Windows sends the keys as Windows Terminal 1.25: win32 input records, and the Kitty keys after a program pushes flags ([Keys on Windows](../architecture/terminals.md#keys-on-windows)).\
     Use the same rules for all programs and clipboard formats. Remote programs have no access to the local clipboard through this feature.
   - On Linux, follow GNOME Terminal. Selecting text sets PRIMARY and leaves CLIPBOARD unchanged.\
     Ctrl+Shift+C and Ctrl+Insert copy to CLIPBOARD. Ctrl+Shift+V and Ctrl+Shift+Insert paste CLIPBOARD.\
     Shift+Insert and the middle button paste PRIMARY. Only a focused workbench can request either selection from GTK.\
     Other registered Ctrl+Shift letters and digits, and Ctrl+Shift with the key of `` ` `` for **New terminal**, go to the workbench. Send the remaining Ctrl keys to the program.
   - The terminal MUST prevent the default browser menu for both pointer and keyboard requests.\
     A right click MUST send the press and release to a program that requests mouse reports unless the user holds Shift.
   - On all desktop systems, a right click that does not go to the program, Shift+right click, the Menu key and Shift+F10 MUST open the terminal menu.\
     Show Copy, Paste and Select all. Disable Copy without a selection and Paste when input is disabled.\
     Opening the menu MUST NOT copy or paste. Escape MUST return focus to the terminal.\
     Paste MUST use the clipboard and keep the order of subsequent input.\
     The menu belongs to the terminal for pending reads. Cancel the queue when focus leaves both.
   - On macOS and Linux, a program that requests mouse reports gets the middle button unless Shift is down.\
     Keep the order of reads and later input, and use the same limits and cancellation rules as on Windows.
   - On each system, Ctrl+Tab, Ctrl+PageUp and Ctrl+PageDown, also with Shift, go to the workbench, because the terminals of the systems keep them for their tabs: Windows Terminal Ctrl+Tab, GNOME Terminal Ctrl+PageUp and Ctrl+PageDown, and Terminal.app Ctrl+Tab.\
     Only such a key of a command runs the command, and the program gets each other such key ([Tabs](../architecture/workbench.md#tabs)).
   - The shortcut of the Explorer (`mod+Shift+E`) is one of those keys, and it moves the focus out of the terminal (SC 2.1.2).
4. The Explorer tooltip and the **Show Explorer** command in the palette show the shortcut.\
   The accessible description of the terminal input explains how to move focus to the Explorer.\
   The status bar MUST NOT repeat this shortcut when the terminal has focus.
5. The cursor does not blink (SC 2.2.2).
6. The input of the terminal is invisible and takes the keys and the IME.\
   A pointer press on a terminal tab gives the focus to this input in the same event (see item 3 of [Accessibility](#accessibility)).\
   Before the first focus and each time focus returns, place the input at the visible cursor.\
   Keep the current composition and scroll position when focus returns.\
   The screen capture leaves it out of the target size check, because the pointer target is the whole terminal.
7. A syllable of an IME shows at the cursor while it changes, and goes to the program once, when it is complete.\
   The Korean IME of WebKit fires no composition events: it inserts each syllable and edits it in place.\
   `bridgeHangulComposition` gives xterm.js the composition events of those edits.\
   In Chromium and for these WebKit edits, send the completed text before the next key or a loss of focus.\
   On a paste, send the current syllable once before the clipboard text.\
   If a new composition starts during a clipboard read, keep the edit until it ends. Send it after the paste.\
   In WebKit, a direct edit after a syllable can have no preceding key event. Send that edit with the syllable, also in screen reader mode.\
   The IME can move the caret of the input back into the text that it holds. Take each syllable at the caret, not at the end of that text.\
   A key that the IME processes has the key code 229 (UI Events). Send the text that the IME inserts for this key outside a composition once, at its input event, also in screen reader mode.\
   This text can be the character of a key that ends a syllable, such as a space, a digit or a period, and Android can deliver it after the timer of xterm.js for that key.\
   A composition update outside a composition starts a composition at the caret, so the text before the caret does not go again. A compositionend after the end of a composition sends nothing.\
   If the engine does not confirm a write, show an alert outside the output stream and pause input until the user selects **Resume input**.\
   Tab MUST reach this button while input is paused.
8. A hyperlink that a program writes (OSC 8) opens in the browser on Command+click on macOS, as in iTerm2, and on Ctrl+click on Windows and Linux.\
   A click without the key does what it does in the terminal, such as a selection.

Known gaps:

- The terminal does not expose its output to assistive technology yet.\
  The screen reader mode of xterm.js comes with a setting.

## Editor

The code editor and the diff editor are tabs of the editor area (value 5 of the [core values](../core-values.md)).\
Both are CodeMirror 6, in `apps/desktop/src/pages/workbench/ui/editor/`.

1. The theme reads only CSS variables, so the color scheme changes it with no rebuild.\
   The syntax colors are the `--syntax-*` tokens, and each one MUST have 4.5:1 on each surface of the editor: the editor, the active line, the selection, a search match, and a changed line (`design-tokens.test.ts`).\
   The font and the size come from `--vv-font-mono`, `--vv-editor-font-size`, and `--vv-editor-line-height`.
2. The active line shows only while the selection is empty, so that it never hides a selection.\
   A selection and a search match have opaque colors.\
   The changed lines and the changed text of a diff are opaque too, and they hide the selection that CodeMirror draws below the lines.\
   So in a diff each selected range, not only the main one, is also a mark on the text (`cm-vv-selected`), which has the selection color above those backgrounds, in each nesting order.\
   An error in the code, such as an invalid token or a bracket with no pair, has `--editor-error`, which has 4.5:1 on each surface of the editor.
3. A search match has a fill and an outline, and the current match has a heavier outline, so that color is not the only sign.
4. The search panel is our own, on the query and the commands of `@codemirror/search` (`search-panel-view.tsx`).\
   It has icon buttons and a count, and no words:
   - The first row has the find field, the count of matches as data (`3 of 17`, `17`, or `0`; a polite live region), previous and next match, three toggles (match case, whole word, regular expression), and close.
   - A disclosure button at the start of the first row shows the second row, with the replace field, replace, and replace all.\
     A read-only editor has neither the button nor the row.
   - Each button is 24 by 24 pixels or more, has an accessible name, and has a tooltip with its name and its shortcut.\
     A pressed toggle has `aria-pressed`, a surface, and a border.
   - A regular expression that does not compile shows `aria-invalid` on the field and an `ErrorMark` with the message.
   - Enter and Shift+Enter move to the next and the previous match, Escape closes the panel and gives the focus back to the editor, and `mod+F` opens it with the selection as the query.\
     **Replace** (`Ctrl+H`, and `Option+Command+F` on macOS) opens it with the second row, or shows the row of the open panel: with a query, the replace field takes the focus, and with none, the find field keeps it.\
     A layout switch of a diff keeps the row.\
     The rows wrap at 320 CSS pixels.
5. The diff shows `original` at the left and the editable text at the right when the editor is wider than `--vv-narrow-max-w` (640 CSS pixels), and one unified column when it is not.\
   The width of the editor decides, and not the width of the window (`ResizeObserver`).\
   A changed line has a tint and a mark in the gutter, a plus for an added line and a minus for a removed line, and a removed text has a strike.\
   Unchanged lines far from a change collapse.\
   The diff finds the changed lines first, with the patience diff and the diff of Myers between its anchors, and then the changed text in each group of changed lines (`src/shared/editor/grouped-diff.ts`).\
   So a few changes far apart in a large file make a small chunk each, and the unified column draws only the chunks in sight, where one chunk of the whole range would draw all of its removed lines.\
   A group with no line in common over 1,000 line edits, or with more than 16,000 characters on its shorter side, is one chunk of whole lines.\
   The diff of lines takes at most 2,000,000 steps for one diff, after which each part that is left is one chunk of whole lines ([Resource rules](../architecture/limits.md#memory-limits)).\
   `mod+Alt+U` opens the collapsed regions that show, because a region opens by a click only.\
   In both editable and read-only comparisons, drag the divider or focus it and press Left or Right to adjust the panes.
   Each pane keeps at least 20% of the available width.
   Double-click the divider or press Enter on it to restore equal widths.
   The tab keeps the ratio when the layout changes to one column and back.\
   The layout switch keeps the content, the cursor, the focus (not from another control, also when the search is open), the search, and the undo history, and waits for the end of an IME composition.
   The merge view is the scroll area of the wide diff: it takes the height of its host.\
   Its rules are in `src/app/styles/editor.css`, scoped to `data-diff-host`, because the theme of an editor cannot reach the elements around it.
6. The keyboard can always leave (SC 2.1.2).\
   Tab indents, and Escape then Tab moves the focus on, as CodeMirror documents.\
   F6 and Shift+F6 are not bound, so they reach the window.\
   The content has the path as its accessible name, and a description that tells both ways out.\
   A read-only content keeps a tab stop.
7. The content keeps the line breaks of the text, byte for byte (`onSave` gets `state.sliceDoc()`).
   - A text with only LF, or with no line break, uses `\n` as the line separator of the state.
   - A text with only CRLF uses `\r\n`.
   - A mixed text, also with a lone `\r`, uses `\n`, and each `\r` stays in the document as a character at the end of its line, which shows as a control character.
   - A new line, and a pasted text, get the separator of the state.
   - In a document with the `\n` separator (an LF file or a mixed file), a `\r` is an ordinary character, always, and a `\n` cannot be inside a line.\
     So text that a command moves or copies keeps its bytes, and an escaped `\r\n` in a replacement gives exactly the bytes `\r\n`, as the user wrote them.
   - In a document with the `\r\n` separator (a file with only CRLF), a line never holds a `\r` or a `\n`.\
     A guard on each transaction (`separatorGuard`) turns, in the inserted text, each `\r\n` pair, each lone `\n`, and each lone `\r` into one real line break of the document, so that a replacement of the search cannot put a raw `\n` in a line.\
     The text of the disk (`fromDisk`), and an undo or a redo, pass as they are.
   - The line separator belongs to the document that the user edits.\
     A text sets it only when it replaces the content: the first text, a clean disk text that differs, and `revert()`.\
     A text that is only compared with the content, because its bytes equal the content, changes neither the document, nor the separator, nor the undo history, whatever separator it shows.
   - A text with no line break shows no separator, because it is no evidence.\
     A new document from such a text is an LF document, so a break that the user types gives `\n`.\
     A document that has a separator keeps it when such a text replaces its content, so a break that the user types still gives the separator of the document.
   - A text with no final line break keeps none.\
     The editor detects tabs or spaces and the width from the text, and uses 2 spaces when the text shows none.
8. A new `version` never discards unsaved edits.
   - While the content has no unsaved edits and no IME composition is open, the editor replaces only the span that differs, so the cursor and the scroll position stay where they can.\
     The replace is not in the undo history, and it clears the history, because the history of an old text does not belong to the new one.\
     A text that equals the content changes nothing, and the history stays.
   - Otherwise the editor keeps the content, takes the new `text` as the text of the disk, and calls `onConflictChange(true)` when the content differs from it.\
     The conflict ends, with `onConflictChange(false)`, when the content is equal to the text again, as it is after a save, or after `revert()` of the handle.
   - `onSave` always gets the content, and the owner decides whether to write it over the disk.
   - Two rules hold on each path that sets the document, the separator, the dirty state, or the conflict (mount, a new version, a composition, `revert()`, undo and redo, the layout switch, and a new `original`):
     what `onSave` gives is byte for byte the content that the user sees and typed, and a disk update never changes it;
     `dirty` and `conflict` follow only the saved content and the bytes of the disk text.\
     `tests/text-session.test.ts` checks both in a long random sequence.
   - `revert()` is one event of the undo history, apart from the typing before it, and it brings back the line breaks with the text on an undo.
   - A new `original` of the diff never touches the edits.
   - Each `version` is processed once, also when the platform or the layout changes in the same render.
   - The editor shows one file.\
     The owner gives another file a new editor (a `key`).
   - mod+S does nothing while an IME composition is open, because the composed text is not in the document yet.
9. A hidden panel is detached from the document and loses its scroll positions.\
   The editor ignores a width of 0, and puts the scroll positions back when it has a size again.
10. The key bindings follow the `platform` prop and not the user agent: `mod` is Command on macOS and Control elsewhere.
11. The line note of the current line is information on the screen only.\
    It is a marker in a CodeMirror layer above the text, and not a widget in the line, so it does not change the cursor, a selection, a click, the goal column, Home and End, typing at the end of the line, an IME composition, the line height, or the scroll width.\
    It starts 24 CSS pixels after the end of the line and stops with an ellipsis at the right edge of the text area or of the visible area, whichever comes first. With less than 48 pixels of room, it does not show.\
    It is 24 pixels high, centered on the line, with the `--muted-foreground` color.\
    A click on it, or the command **Show the line history**, opens the line history.\
    It has no tab stop, so Tab still indents, and its tooltip names the command, with its key when the user set one in Hotkeys.\
    An answer that comes during an IME composition does not show. The editor asks again when the composition ends.
12. The editor keeps its cursor and its selection each time it gets the focus, from a tab, **Go back**, a shortcut or another source, also when the page is busy.\
    A browser puts the caret at the start of an editable element that gets the focus while the selection of the page is in another place.
    So the focus event of the editor sets the selection of the page to the main selection of the editor, before CodeMirror reads the caret (`keepSelectionOnFocus` in `editor-kit.ts`).

Known gaps:

- A text with a `\r` in a line, from a mixed text, shows a control character at the end of that line.
- In the wide diff, F6 lands on the original side first.
- The editor has no auto-closing of brackets, no folding, and no autocomplete.

## Markdown preview and media viewer

The Markdown preview and the media viewer are components for tabs of the editor area.\
A later change connects them to the files of the Explorer.\
They get their data through props, and they make no request to the engine.\
The only loads that they allow are the URLs that the host gives (`resolveImage` and `src`), and the remote images that the user allowed.

1. The preview reads GitHub Flavored Markdown with `remark-gfm`: tables, task lists, strikethrough, autolinks, and footnotes.\
   `parseMarkdown` parses each change of the text once into one HTML tree.
   The preview renders that tree with `hast-util-to-jsx-runtime`, and the images of the document, the count of the remote images and the paths of the local images, come from the same tree.\
   The parse MUST drop each raw HTML node, and MUST NOT keep it (`allowDangerousHtml` or `rehype-raw`).\
   It first makes a Markdown image from each `img` of raw HTML (rule 13).\
   The preview of a file reads the draft of its editor after the draft has stayed the same for 300 ms, as the preview of VS Code does.\
   One worker for each window parses each text (`MarkdownParser`), and the preview keeps its last tree until the next one comes, which renders in a React transition, so a key never waits for a parse or a render.\
   After a document of 524288 UTF-16 code units or more, the parser ends the worker when the queue is empty.\
   When the worker cannot start or fails, each text parses on the main thread.\
   The worker has no DOM, so the build takes the decoder of character references that needs none (`decode-named-character-reference`, an alias in `vite.config.ts`).
2. A source or a target that has a scheme other than `http`, `https`, and (for a link) `mailto` is blocked, also when the scheme has a tab, capitals, a space, or percent escapes.\
   A remote image or link has one canonical URL (`//host` gets `https`), and the preview loads or opens exactly that URL.\
   A form with two readings, such as `https:name.png` or a URL with a password, is blocked, for a link as for an image.\
   A blocked link is plain text, and a blocked image is a placeholder.\
   One rule for links and images, `classifyAddress` under `classifyImageSource` and `classifyLinkTarget`, decides this, and Vitest and `e2e/markdown-preview.spec.ts` test it.
3. A remote image makes no request until the user allows it.\
   Until then its place shows the host name and that the image is not allowed yet (rule 12).\
   One icon button at the top allows the images of the document, and only when the document has a remote image.
4. A link never navigates by itself: it calls `onOpenLink`.\
   It has the role `link` and is in the tab order, but it has no `href`, so the browser has no destination to follow: a click with a modifier key, a middle click, and a drag and drop of the link or of an image cannot navigate or open a window.\
   The destination is the data `data-href` and the tooltip of the link, and a context menu (right click, Shift+F10, or the Menu key) has "Copy link address".\
   A decode is only a probe for the scheme and the host checks: the URL that loads keeps its path and its query as the document wrote them.\
   A footnote link scrolls the preview and moves the focus, and does not change the URL of the window.\
   Each preview prefixes its footnote ids, so that two previews do not share an id.
5. A task list shows a shape (a checked or an empty square) and a name, and has no input.
6. The preview is a focusable scroll region with the width of the panel and 1 rem of padding on each side and selectable text.\
   A table and a code block scroll inside themselves.\
   An image keeps its element only near the visible part of the preview (`Nearness`): it becomes near within one height of the scroll region above or below, and gives its element back beyond three heights, so that the browser can release its decoded pixels.\
   The place of a far image keeps the box of the image (`imageBox`), so the text does not move.
7. The image viewer (`src/shared/image-viewer/`) fits the view and never enlarges.\
   The media viewer has it in a tab, and a [diagram](#diagrams) opens it in a dialog.\
   Its buttons and the keys `+`, `-`, and `0` zoom, and its pixel size shows as data.\
   The wheel with Ctrl, or with Option on macOS, zooms one step for each wheel event around the point under the pointer, with the keys of the image preview of VS Code.\
   A touchpad pinch zooms the image around the pointer by the scale of the pinch, in the range of the steps (the pinch rule of the [terminal zoom](../architecture/terminals.md#zoom), rule 8).\
   Chromium sends a wheel event with Ctrl.\
   On macOS, WKWebView gives the scale since the start of the gesture.\
   For each change, multiply the image scale by the new gesture scale divided by the previous gesture scale.\
   Only the scroll area of the image takes these events.\
   It cancels the gesture so that a wheel event for the same pinch cannot zoom the image again.\
   The wheel without a zoom key scrolls.\
   A transparent image sits on a checkerboard of two surface colors (`checkerboard`).\
   A diagram has no checkerboard, because its colors are for the theme of the app.
8. A video and an audio file use the native controls, with no autoplay and `preload="metadata"`.\
   A tab that is not active pauses, remembers the position, and removes the source (`load()` frees the decoder).\
   The tab that is active again restores the source and the position, paused.
9. A file that does not decode shows the `ErrorMark`, not a broken image.\
   The kind and the source are the identity of the player and of its error state.\
   When the viewer had the focus, it moves to the error icon.
10. Only a link in a run of text that has prose has `data-inline-link`, so that the target size check leaves it out (SC 2.5.8, inline).\
    The text of other links and the space between links is not prose.\
    A link that stands alone, a row of links, and a linked image have a target of 24 by 24 CSS pixels or more, and a linked image shrinks to the width of the preview.
11. The name after the fence of a code block gives its language: a name or an alias of the language, such as `python` or `cs`, or else the extension of its files, such as `py` or `rs`.\
    The name `text` means no language, although CodeMirror has it as an extension of LaTeX.
12. The place of an image that does not show tells the reason as text, with the path, the host or the scheme as data.\
    A long path wraps inside its place, and nothing needs a pointer or hover.\
    The path is the path in the worktree where the app looked for the file, or the path as the document wrote it when the app looked nowhere.

    | Reason                                   | Cause                                                                                                         |
    | :--------------------------------------- | :------------------------------------------------------------------------------------------------------------ |
    | Not found                                | No file is at the path.                                                                                       |
    | Read not permitted                       | The system refuses the read, or a symbolic link at the path leads out of the worktree.                        |
    | Cannot be read                           | Each other failure of the read, such as a folder at the path or an engine that does not answer.               |
    | Outside the worktree                     | The path that the document wrote leaves its worktree.                                                         |
    | The document is outside the worktrees    | A file from [outside the worktrees](../architecture/files.md#files-outside-the-worktrees) has no local image. |
    | Unsupported image type                   | The media viewer has no image type for the name of the file.                                                  |
    | Cannot be decoded, or larger than 64 MiB | The element did not load the file. The page cannot tell the two causes apart.                                 |
    | Remote image not allowed yet             | The user did not allow the remote images of the document (rule 3).                                            |
    | Remote image did not load                | The host did not give an image.                                                                               |
    | Blocked address                          | The scheme or the form of the address is blocked (rule 2).                                                    |
    | Blocked address, only https images load  | The content security policy of the app stops an image from `http:`.                                           |

    An image shows by itself when its file appears or changes, and its place shows the reason when the file goes away ([Changes](../architecture/files.md#changes), rule 6).\
    After a failed load, the preview asks once for the state of the file, and then waits for a change or for the focus of the window.\
    On Android, a local image keeps its alternative text or its path ([Android](../architecture/android.md#markdown-preview)).

13. An `img` of raw HTML shows as a Markdown image (`rawImages`).\
    The parse reads only `src`, `alt`, `width` and `height` of an `img`, and `srcset` and `media` of a `source` in a `picture`.\
    No element, other attribute or text of the HTML goes on, so a link around the image makes no link, and `align` moves nothing.\
    The address goes through rules 2 and 3 as the address of a Markdown image, so an error in the reading can give a wrong image and never an element.
    - The reader (`HtmlTagReader`) finds the tags as a browser does.\
      It skips comments and the content of an element that a browser does not show as elements, such as `script`, `style`, `textarea` and `template`.\
      A tag, a comment or a quote that does not end drops the rest of its block.\
      Its work grows in step with the text.
    - A size is a whole number of 1 to 10,000 CSS pixels, with or without `px`, and for the width also 1 to 100 percent of the line.\
      Each other value does not count.\
      With one side, the other side follows the file.\
      With both sides, the image fits inside them and keeps its proportions.\
      An image never becomes wider than its line.
    - A `picture` gives one image for each color scheme of the page: the first `source` with `media` of `(prefers-color-scheme: dark)` or `(prefers-color-scheme: light)`, or else its `img`.\
      Of a `srcset`, only the first address counts, also when it has a density or a width.\
      The preview loads only the image of the color scheme that shows.\
      The addresses of both schemes count for the permission of the remote images.\
      It does not read a `source` with another `media` or with none, or the `srcset` of an `img`.

Known gaps:

- A fenced block without a known language or with more than 100,000 characters uses plain text.
- The WebKit build of Playwright on Linux does not always report VP9 support, so the video tests skip there when `canPlayType` says no.

### Formulas

The preview draws the TeX formulas of a document with KaTeX and shows them as MathML.

1. These forms are a formula, as on GitHub:

   | Form                                               | Shows                |
   | :------------------------------------------------- | :------------------- |
   | `$x$` in a line                                    | In the line          |
   | ``$`x`$`` in a line                                | In the line          |
   | `$$x$$` in a line with other text                  | On a line of its own |
   | `$$x$$` alone in a paragraph, on one or more lines | As a block           |
   | A fenced block with the language `math`            | As a block           |
   - A formula with one `$` starts and ends in the same line.\
     There is no space after the first `$` and none before the last one.\
     A letter, a digit or `_` before the first `$` or after the last one makes the text no formula.
   - A price, a shell variable, `\$` and code stay as the document wrote them.

2. A block worker draws the formulas, one at a time (`src/shared/markdown/blocks/`).\
   The library MUST NOT run in the window; oxlint refuses the import of `katex` in each other module.\
   The worker has no network ([Block worker](../architecture/limits.md#block-worker)).
3. The MathML text of the worker MUST NOT go into the page as markup.\
   `mathElements` parses it into a document that is not in the page, and makes React elements from its lists of elements, attributes and values.\
   One element outside the list refuses the whole formula, and an attribute or a value outside the list goes away.\
   A length has a limit of 20 em.\
   So a formula has no link, no image, no style and no id.
4. The browsers draw MathML Core only.\
   `mathElements` gives the rest itself: the letters of a style as characters of Unicode, the lines of `\cancel` and `\boxed`, the alignment of a table and the number of `\tag`.
5. The font is STIX Two Math, which loads with the first formula.\
   A formula has the color of the text and follows the theme.
6. A formula starts one height of the preview before it shows.\
   Until its answer comes, its place shows the source.\
   A document without a formula MUST load no worker, library or font.
7. The TeX source is the text alternative of a formula (`alttext`).\
   A formula as a block is a group with the name Formula and one focus stop, which also scrolls a wide formula with the keyboard.\
   **Show source** and **Copy source** show with the pointer over the block, with the focus in it and after a touch.\
   A source is at most 720 pixels high and scrolls inside itself, so that the page moves little when the picture takes its place.\
   The source has all that the drawn formula hides, such as a comment.
8. A formula that does not draw shows its source and the reason as text.\
   In a line, the reason is in the tooltip of an error icon, and on Android it is text after the source.\
   While the user types, a block keeps its last formula and the reason lies over its bottom edge, so that nothing moves.
9. After a formula that took too long, that failed, or that a window ended in, **Draw again** starts it again.

Known gaps:

- A number of `\tag` is next to its formula and not at the end of the line.
- Chromium draws the brace of `\overbrace` a little shorter than its formula.
- A macro counts only in its own formula.
- A formula that defines a macro expands fewer macros in all ([Block worker](../architecture/limits.md#block-worker)).\
  `\Set`, `\set` and `\Braket` define `|`, so their formulas have this lower limit too.
- A formula has no larger view.

### Diagrams

The preview draws a fenced block with the language `mermaid` or `dot` as a diagram.\
The name of the language can have upper-case letters.\
An empty block and a block with another diagram language stay as code.

1. These types show as a picture, with the names of the Mermaid documentation: flowchart, sequence, class, state, entity relationship, Gantt, pie, Git graph, mindmap, timeline, quadrant, XY chart, architecture, Sankey, user journey, C4, packet, kanban, requirement, radar, treemap, tree view, Ishikawa, JSON, ZenUML, Wardley and Cynefin.\
   Each other type, and a diagram inside a diagram, shows its source and the reason.\
   The list is a list of the types that draw (`src/shared/markdown/blocks/mermaid-diagram.ts`), so a type of a later version stays off until its memory and time are known ([Block worker](../architecture/limits.md#block-worker)).
2. The block worker of the [formulas](#formulas) draws the diagrams with the same guard, times and buttons.\
   The libraries MUST NOT run in the window.\
   The import rules of oxlint keep Mermaid, the DOT parser and Dagre in the worker.\
   Only the code of the type of a diagram loads.
3. The SVG text of the worker MUST NOT go into the page as markup.\
   `diagramPicture` writes a new SVG text from its lists of elements and attributes, and the page shows it only as an image, which runs no script and loads nothing.\
   One element outside the list refuses the whole picture, and an attribute outside the list goes away.\
   So a diagram has no link, no movement and no style sheet.
4. Settings in Mermaid front matter and style attributes in DOT MUST NOT change the theme, the look, the layout, the font or a limit.\
   The colors come from the theme of the page and the design tokens, and a change of the theme draws the diagrams again.
5. A diagram shrinks to the width of the document and to a height of 720 pixels, and is never larger than its own size.\
   **Open larger** shows it in the size of the window with the zoom of the [image viewer](#markdown-preview-and-media-viewer), and on Android with a pinch.
6. The text alternative for Mermaid is its `accTitle`, or else "Diagram".\
   For DOT it is the label of the graph, then its name, then "DOT graph".\
   **Show source** and **Copy source** give the source, with all that the picture hides, such as a comment.
7. While the user types, a diagram keeps its last picture, and the reason of a mistake lies over its bottom edge.
8. The diagrams of a document share a budget ([Block worker](../architecture/limits.md#block-worker)), as the formulas do.\
   When a diagram has no room, it and each diagram that did not draw yet show their source and the reason.\
   A drawn diagram MUST keep its picture, also far from the visible part of the preview.\
   A browser gives the memory of a picture back late, so a picture that goes and comes again with each scroll would add up.
9. A source with at least 100 line breaks keeps the height of its frame while it is far from the visible part.\
   The browser can defer the layout of the frame as a whole.\
   The source MUST keep its text, keyboard access and scroll position when the user returns.\
   Focusing the source MUST NOT change either scroll range.

Known gaps:

- A picture is an image, so its text cannot be selected or found.
- The labels of a Sankey diagram have a low contrast in the dark theme.
- A node cannot show an icon or an image.\
  A diagram with an image shows its source.

#### DOT graphs

The block worker reads one [DOT graph](https://graphviz.org/doc/info/lang.html) with `@ts-graphviz/ast`.\
It gives generated node IDs and sizes to `@dagrejs/dagre` and draws the shapes and lines itself.\
The app does not start Graphviz.

- Use `graph` or `digraph` with optional `strict`.\
  The graph can have isolated nodes, chains, groups of edge targets, repeated edges, cycles and loops.\
  In a strict graph a later edge for the same pair updates the earlier edge.
- `rankdir` selects `TB`, `BT`, `LR` or `RL`.\
  An edge can have `dir` set to `forward`, `back`, `both` or `none`.\
  Each node has an ellipse by default, or a box, a circle or a diamond.
- The graph, nodes and edges can have text labels.\
  A loop goes from the node to the place of its label and back to the same outline.\
  The layout includes this place even when the loop has no label.
- A subgraph, port, image, HTML label or unsupported shape shows the source and a reason.\
  The worker ignores links, colors, fonts and explicit coordinates.

## Android

Use the shared design tokens and the system light or dark theme.\
Keep touch controls at least 48 CSS pixels high and icon buttons at least 48 CSS pixels wide.\
Keep the editor and the terminal above the on-screen keyboard.\
Check both portrait and landscape layouts on Android.\
The screen tests check each Android screen in portrait and in landscape, at 640 × 320 or 844 × 390 CSS pixels: the page does not scroll, each control outside a scroll area is in the window, and the editor and the terminal keep three lines or more in view.\
The Back gesture MUST leave a terminal running.\
Show connection and permission errors inline so that they are available without hover.

## Stories and screens

1. Keep the stories in `apps/desktop/stories/` and their sample data in `apps/desktop/fixtures/`.\
   Do not put sample data in `src/`.\
   A fixture MAY draw system UI that the app does not render, such as the macOS window buttons, in the colors of that system.\
   Those colors are not design tokens of vvorkflow, so they stay in the fixture and outside `tokens.css`.
2. Give each screen a story under `Screens/`, and add its id to `apps/desktop/e2e/screens.spec.ts`.\
   Test the keyboard behavior of the shell in `apps/desktop/e2e/workbench.spec.ts`.
3. `pnpm --filter @vvorkflow/desktop screens` writes a screenshot of each screen to `apps/desktop/screens/`, in Chromium and in WebKit.\
   Chromium stands for WebView2 and Android.\
   WebKit stands for WKWebView and WebKitGTK.\
   Check a design change in both engines before a pull request.\
   The CI also runs these tests on Linux, for each pull request.
