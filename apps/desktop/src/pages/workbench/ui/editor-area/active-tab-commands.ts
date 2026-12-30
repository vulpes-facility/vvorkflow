import { gotoLine, openSearchPanel } from '@codemirror/search'
import type { EditorView } from '@codemirror/view'
import type { DockviewApi, IDockviewPanel } from 'dockview-react'
import type {
  ActiveTab,
  EditorAction,
  EditorGroups,
} from '../../model/command-table'
import type { CloseGuard } from '../../model/close-guard'
import type { Location, Navigation } from '../../model/navigation'
import { tabFile } from '../../model/tab-actions'
import type { TabContent } from '../../model/tab-content'
import { terminalFindEvent } from '../../model/terminal-find'
import type { WorkspaceJournal } from '../../model/workspace-journal'
import { showLineHistory } from '../editor/line-blame'
import { mainEditor } from '../editor/main-editor'
import { openReplacePanel } from '../editor/search-panel'
import { resetGroupSizes, toggleGroupSize } from './editor-group-sizes'
import { focusContent } from './focus-tab'
import {
  canSplit,
  closeTabs,
  focusGroupAt,
  keepTab,
  moveTab,
  openFile,
  showPreview,
  splitTab,
  stepGroup,
  stepTab,
  toggleMarkdown,
  togglePin,
} from './tabs'
import type { ActivePanel } from './use-editor-dock'

/** What the commands of the active tab read besides the tab. */
export interface ActiveTabInputs {
  /** What the active tab shows (`tabContent`). */
  content: TabContent
  /** The active tab has unsaved edits. */
  unsaved: boolean
  /** The tab only reads its file. */
  readOnly?: boolean
  /** The editor area has more than one group. */
  split: boolean
  guard: CloseGuard
  journal: WorkspaceJournal
  navigation: Navigation
  /** The paths of the open worktrees, where Go back and Go forward go. */
  worktrees: string[]
  /** Clears the terminal of the active tab, when the tab has a session. */
  clearTerminal?: () => void
}

/**
 * The active tab and the groups of the editor area as the command table
 * reads them: the facts of the tab, and its actions on dockview and on its
 * editor. None with no active tab.
 */
export function activeTabCommands(
  active: ActivePanel | undefined,
  {
    content,
    unsaved,
    readOnly,
    split,
    guard,
    journal,
    navigation,
    worktrees,
    clearTerminal,
  }: ActiveTabInputs,
): { tab?: ActiveTab; groups?: EditorGroups } {
  if (!active) return {}
  const { panel, dock } = active
  const { file, loose, markdown, code, instruction } = content
  const tab: ActiveTab = {
    kind: active.kind,
    code: code && (code.kind === 'diff' ? 'diff' : 'file'),
    readOnly,
    instruction,
    review: file?.kind === 'review',
    markdown: markdown && (markdown.kind === 'file' ? 'file' : 'preview'),
    preview: !!panel.params?.preview,
    unsaved,
    splittable: canSplit(panel),
    file: tabFile(active.params),
    // An editor command acts on the main editor of the active tab, as its
    // key in that editor does: in a diff, on the editable side.
    edit: (action) => {
      const view = mainEditor(panel.view.content.element)
      if (view) editInView(view, action, panel)
    },
    goBack: () =>
      navigateTo(
        dock,
        navigation.back(worktrees, file?.kind === 'file' ? file : undefined),
      ),
    goForward: () => navigateTo(dock, navigation.forward(worktrees)),
    togglePreview: () => toggleMarkdown(dock, panel, guard),
    splitPreview: () => {
      if (markdown)
        showPreview(dock, markdown.worktree, markdown.path, true, loose?.loose)
    },
    findInTerminal: () => findInTerminal(panel),
    clearTerminal,
    save: () => void guard.save(panel.id),
    close: () => guard.close([panel]),
    step: (by) => stepTab(panel, by),
    keep: () => keepTab(panel),
    togglePin: () => togglePin(panel),
    closeTabs: (which) => closeTabs(which, panel, guard),
    move: (by) => moveTab(panel, by),
    split: (side) => {
      splitTab(dock, panel, side, journal.editor(panel.id))
      // A moved tab gives its content the focus in the event of the key, as
      // Move tab does; a new pane has it already.
      focusContent(panel)
    },
  }
  const groups: EditorGroups = {
    split,
    focus: (number) => focusGroupAt(dock, number),
    step: (by) => stepGroup(dock, by),
    resetSizes: () => resetGroupSizes(dock),
    toggleSize: () => toggleGroupSize(dock, panel.group),
  }
  return { tab, groups }
}

/** Runs a command of the editor in `view`, the main editor of `panel`. */
function editInView(
  view: EditorView,
  action: EditorAction,
  panel: IDockviewPanel,
) {
  switch (action) {
    case 'go-to-line':
      return void gotoLine(view)
    case 'line-history':
      return void showLineHistory(view)
    case 'find':
      return void openSearchPanel(view)
    case 'replace':
      return void openReplacePanel(view)
    case 'toggle-word-wrap':
      return panel.api.updateParameters({ wordWrap: !view.lineWrapping })
  }
}

/** Opens the find of the terminal of a tab. */
function findInTerminal(panel: IDockviewPanel) {
  panel.view.content.element
    .querySelector('[data-terminal]')
    ?.dispatchEvent(new CustomEvent(terminalFindEvent))
}

/** Shows a place of Go back or Go forward in the editor of its file. */
function navigateTo(api: DockviewApi, place: Location | undefined) {
  if (place)
    openFile(api, place.worktree, place.path, {
      reveal: {
        line: place.line,
        column: place.column,
        length: 0,
        at: performance.now(),
      },
    })
}
