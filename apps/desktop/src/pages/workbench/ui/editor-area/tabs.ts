import type {
  AddPanelPositionOptions,
  DockviewApi,
  DockviewGroupPanel,
  DockviewReadyEvent,
  IDockviewPanel,
} from 'dockview-react'
import type { IdeOpen, TerminalSession } from '@/shared/api'
import { groupRect } from './editor-group-sizes'
import type { Draft } from '../../model/workspace-drafts'
import { isMarkdown } from '@/shared/markdown'
import { hostOf } from '../../model/browser'
import type { CloseGuard } from '../../model/close-guard'
import {
  markdownToggle,
  paneKind,
  replaceTarget,
} from '../../model/preview-tab'
import {
  captureTabs,
  looseTabOf,
  tabOf,
  type EditorSnapshot,
  type WorkspaceTab,
  type WorkspaceTabs,
} from '../../model/workspace-tabs'
import type { Reveal } from '../editor/reveal'
import {
  adjacentTab,
  closingTabs,
  movedIndex,
  placedIndex,
  type CloseScope,
} from '../../model/tab-order'
import type { ClosedTab } from '../../model/closed-tabs'
import { rightNeighbor } from '../../model/side-group'
import type { GroupZone } from '../../model/explorer-drag'
import { untitledName, type SavedFile } from '../../model/untitled'
import { focusContent, focusTab } from './focus-tab'
import type { EditorTabParams } from './editor-tab'
import { relativeName } from '@/shared/lib'

/** A group, or a new group on a side of it. */
interface PanePlace {
  referenceGroup: DockviewGroupPanel
  direction: 'within' | 'left' | 'right' | 'above' | 'below'
}

/**
 * How `openFile` and `openReview` open a tab: as a normal tab, to the side,
 * at a place, or as the preview tab of the active group.
 */
export type OpenWay =
  | {
      preview?: false
      /**
       * Opens a normal tab to the side, as in VS Code: in the next group on
       * the right of the active group, or in a new group there
       * (`sidePosition`).
       */
      side?: boolean
      /** Opens a normal tab at a place, such as the place of a drop. */
      at?: PanePlace
    }
  | {
      /**
       * Opens the tab as the preview tab of the active group, in the
       * place of its preview tab (`replaceTarget`), which the guard closes.
       */
      preview: true
      guard: CloseGuard
      side?: false
      at?: undefined
    }

/** How `openFile` opens a file. */
export type OpenFileOptions = {
  /** The file, its diff with its text in `HEAD`, or its Markdown preview. */
  kind?: 'file' | 'diff' | 'preview'
  /** A place to select in the file, such as a match of the search. */
  reveal?: Reveal
  /**
   * The token of a file outside the worktrees, which has no worktree: its
   * tab opens by its full path, apart from the tabs of the worktrees.
   */
  loose?: string
} & OpenWay

/**
 * Opens a file in a tab of the editor area, or shows its tab when it is
 * open. An open that is not a preview makes an open preview tab a normal
 * tab, and a preview open never makes a normal tab a preview.
 * A user instruction has no worktree and stays out of workspace state.
 */
export function openFile(
  api: DockviewApi,
  worktree: string | undefined,
  path: string,
  options: OpenFileOptions = {},
) {
  const { kind = 'file', reveal, loose } = options
  openPane(
    api,
    filePanelId(kind, worktree, path, loose !== undefined),
    // Only a file tab can be a preview tab.
    kind === 'file' || !options.preview ? options : {},
    (place) => addFile(api, kind, worktree, path, { reveal, loose, ...place }),
    (open) => {
      if (open.params?.inPlace)
        setMarkdownView(open, path, { kind: 'file', inPlace: undefined })
      if (reveal) open.api.updateParameters({ reveal })
    },
  )
}

/**
 * Opens the pane `id` of a file or of its changes in the `way` of the open,
 * with `add`, or shows its open pane, which `update` changes for the open.
 * An open that is not a preview makes an open preview tab a normal tab, and
 * a preview open never makes a normal tab a preview.
 */
function openPane(
  api: DockviewApi,
  id: string,
  way: OpenWay,
  add: (place: {
    position?: AddPanelPositionOptions
    preview?: true
  }) => IDockviewPanel,
  update?: (open: IDockviewPanel) => void,
) {
  // A maximized group hides the group on its right.
  if (way.side && api.hasMaximizedGroup()) api.exitMaximizedGroup()
  const side = way.side ? sidePosition(api) : way.at
  const open = side
    ? side.direction === 'within' && paneOf(side.referenceGroup.panels, id)
    : findPane(api, id)
  if (open) {
    update?.(open)
    if (!way.preview) keepTab(open)
    return showTab(open)
  }
  const group = api.activeGroup
  if (!way.preview || !group) return showTab(add({ position: side }))
  const replaced = replaceTarget(
    group.panels.map((panel) => ({
      panel,
      id: panel.id,
      preview: panel.params?.preview === true,
      dirty: way.guard.has(panel.id),
    })),
    id,
  )?.panel
  // The new tab goes in first, at the place of the tab that it replaces, so
  // that a group with only that tab stays.
  const added = add({
    preview: true,
    position: replaced
      ? {
          referenceGroup: group,
          direction: 'within',
          index: group.panels.indexOf(replaced),
        }
      : undefined,
  })
  way.guard.release(replaced, 'preview-replaced')
  showTab(added)
}

/**
 * Opens files as normal tabs: the first one in the way `first`, such as to
 * the side, and each other one in the group of the first one, with a new
 * pane there for a file that is open in another group, as in VS Code.
 */
export function openFilesTogether(
  api: DockviewApi,
  files: { worktree: string; path: string }[],
  first: OpenWay,
) {
  files.forEach(({ worktree, path }, index) => {
    const group = api.activeGroup
    openFile(
      api,
      worktree,
      path,
      index && group
        ? { at: { referenceGroup: group, direction: 'within' } }
        : first,
    )
  })
}

/**
 * Opens files that the user drops on the group of the element `at`, as
 * normal tabs: in that group, or in a new group on the side `zone` of it,
 * which takes the other files.
 */
export function openDropped(
  api: DockviewApi,
  files: { worktree: string; path: string }[],
  at: Element,
  zone: GroupZone,
) {
  const group = api.groups.find((each) => each.element.contains(at))
  if (!group) return
  const direction = (
    {
      center: 'within',
      left: 'left',
      right: 'right',
      top: 'above',
      bottom: 'below',
    } as const
  )[zone]
  openFilesTogether(api, files, { at: { referenceGroup: group, direction } })
}

/**
 * The place of Open to the side, as in VS Code: the next group on the right
 * of the active group (`rightNeighbor`), or a new group on its right.
 */
function sidePosition(api: DockviewApi) {
  const active = api.activeGroup
  if (!active) return undefined
  const box = (group: DockviewGroupPanel) => {
    const { left, right, top, bottom } = group.element.getBoundingClientRect()
    return { left, right, top, bottom }
  }
  const right = rightNeighbor(
    box(active),
    api.groups
      .filter((group) => group !== active && group.api.location.type === 'grid')
      .map((group) => ({ group, box: box(group) })),
  )
  return right
    ? { referenceGroup: right, direction: 'within' as const }
    : { referenceGroup: active, direction: 'right' as const }
}

/**
 * Keep open: makes the preview tab of `panel` a normal tab, which the next
 * preview does not replace. Dockview tells the change of the parameters as a
 * change of the layout, which the journal of the workspace keeps.
 */
export function keepTab(panel: IDockviewPanel) {
  if (panel.params?.preview) panel.api.updateParameters({ preview: undefined })
}

/**
 * Opens the file or the diff of an agent in a background tab, at its line
 * and column: the active tab and the keyboard focus stay
 * (`docs/architecture/workbench.md`, "IDE actions of agents"). An open tab
 * keeps its place, and shows the line when it shows next.
 */
export function openForAgent(api: DockviewApi, open: IdeOpen) {
  const { worktree, path, kind, line, column } = open
  const reveal: Reveal | undefined =
    line === undefined
      ? undefined
      : {
          line,
          column: Math.max((column ?? 1) - 1, 0),
          length: 0,
          at: Date.now(),
        }
  const panel = findFilePanel(api, kind, worktree, path)
  if (panel && reveal) {
    if (panel.params?.inPlace)
      setMarkdownView(panel, path, { kind: 'file', inPlace: undefined })
    panel.api.updateParameters({ reveal })
  }
  return panel ?? addFile(api, kind, worktree, path, { reveal, inactive: true })
}

/**
 * Shows a tab that an open asked for, new or open, and gives its content the
 * focus.
 */
export function showTab(panel: IDockviewPanel) {
  panel.api.setActive()
  focusTab(panel)
}

/**
 * Next tab (`1`) and Previous tab (`-1`): shows the tab `step` places from
 * the active tab of the group of `panel`, in the order of its tab strip
 * (`adjacentTab`). The content of the tab takes the keyboard focus in the
 * event of the key, as at a press on a tab (`focusContentOnPress`), so that
 * the next keys reach it. From the palette, the content takes the focus when
 * the palette closes.
 */
export function stepTab(panel: IDockviewPanel, step: 1 | -1) {
  const { group } = panel
  const next = adjacentTab(group.panels, group.activePanel, step)
  if (!next) return
  showTab(next)
  focusContent(next)
}

/**
 * Move tab left (`-1`) and Move tab right (`1`): moves `panel` one place in
 * the tab strip of its group, and not past an end (`movedIndex`). The tab
 * stays active, and its content keeps the keyboard focus. The new order goes
 * to the state of the workspace as the order after a drag does.
 */
export function moveTab(panel: IDockviewPanel, step: 1 | -1) {
  const { group } = panel
  const index = movedIndex(group.panels, panel, step, isPinned)
  if (index === undefined) return
  panel.api.moveTo({ group, position: 'center', index })
  focusContent(panel)
}

/** Whether a panel is pinned at the start of its group. */
export const isPinned = (panel: IDockviewPanel) => panel.params?.pinned === true

/**
 * Moves a panel to its side of the pinned tabs of its group
 * (`placedIndex`), after an open, a drop or a pin, so that the pinned tabs
 * stay the start of the tab strip. A drop in another group keeps the state
 * of the tab.
 */
export function placeTab(panel: IDockviewPanel) {
  const { group } = panel
  const index = placedIndex(group.panels, panel, isPinned)
  if (index !== group.panels.indexOf(panel))
    panel.api.moveTo({ group, position: 'center', index })
}

/**
 * Pins a tab at the end of the pinned tabs of its group, or unpins it to the
 * start of the other tabs. A pinned tab is no preview tab.
 */
export function togglePin(panel: IDockviewPanel) {
  panel.api.updateParameters({
    pinned: isPinned(panel) ? undefined : true,
    preview: undefined,
  })
  placeTab(panel)
}

/**
 * Closes the tabs of the group of `panel` that a batch close takes
 * (`closingTabs`), with one question for their edits and terminals.
 */
export function closeTabs(
  scope: CloseScope,
  panel: IDockviewPanel,
  guard: CloseGuard,
) {
  const panels = closingTabs(scope, panel.group.panels, panel, {
    pinned: isPinned,
    saved: (other) => !guard.has(other.id) && other.params?.kind !== 'terminal',
  })
  if (panels.length) guard.close(panels)
}

/**
 * The groups of the editor area from the top, and from the left in a row:
 * the order of the groups in the state of a workspace.
 */
export function orderedGroups(api: DockviewApi): DockviewGroupPanel[] {
  return [...api.groups].sort((a, b) => {
    const left = groupRect(api, a)
    const right = groupRect(api, b)
    return left.top - right.top || left.left - right.left
  })
}

/** The side of its group where Split editor puts the new group. */
export type SplitSide = 'right' | 'down' | 'left' | 'up'

/** Each side of a group, as `addPanel` and as `moveTo` of dockview name it. */
const sides = {
  right: { add: 'right', move: 'right' },
  down: { add: 'below', move: 'bottom' },
  left: { add: 'left', move: 'left' },
  up: { add: 'above', move: 'top' },
} as const

/** Whether a tab of a file, its diff, its preview or its review. */
const isFileTab = (panel: IDockviewPanel) => {
  const kind = (panel.params as EditorTabParams | undefined)?.kind
  return (
    kind === 'file' ||
    kind === 'diff' ||
    kind === 'preview' ||
    kind === 'review'
  )
}

/**
 * Whether Split editor can act on `panel`: a tab of a file gets a new pane,
 * and another tab moves only away from other tabs of its group.
 */
export const canSplit = (panel: IDockviewPanel) =>
  isFileTab(panel) || panel.group.panels.length > 1

/**
 * Split editor: opens the file, the diff, the preview or the review of
 * `panel` in a new pane, in a new group on `side` of the group of `panel`,
 * also for the only tab of a group. The new pane starts at the place of
 * `editor`, the editor of `panel`, and shows the same text with its unsaved
 * edits. It is not pinned and no preview tab, and its content gets the focus.\
 * A terminal, a browser page, Welcome or Settings, which have one tab each,
 * moves to the new group when its group has other tabs, and the focus stays
 * where it is, as after Move to next group.
 */
export function splitTab(
  api: DockviewApi,
  panel: IDockviewPanel,
  side: SplitSide,
  editor?: EditorSnapshot,
) {
  if (!canSplit(panel)) return
  const params = (panel.params ?? {}) as EditorTabParams
  const { kind, worktree, path, comparison, language, viewer, wordWrap } =
    params
  const position: AddPanelPositionOptions = {
    referenceGroup: panel.group,
    direction: sides[side].add,
  }
  if ((kind === 'file' || kind === 'diff' || kind === 'preview') && path)
    return showTab(
      addFile(api, kind, worktree, path, {
        position,
        inPlace: params.inPlace,
        language,
        viewer,
        wordWrap,
        loose: params.loose,
        // The new pane takes the text from the open pane, not from a backup.
        editor: editor && {
          anchor: editor.anchor,
          head: editor.head,
          top: editor.top,
          left: editor.left,
        },
      }),
    )
  if (kind === 'review' && worktree && path && comparison)
    return showTab(addReview(api, worktree, path, comparison, { position }))
  panel.api.moveTo({ group: panel.group, position: sides[side].move })
}

/**
 * Focus editor group: shows the active tab of `group`, and gives its content
 * the keyboard focus in the event of the key, as Next tab does.
 */
function focusGroup(group: DockviewGroupPanel | undefined) {
  const panel = group?.activePanel
  if (!panel) return
  showTab(panel)
  focusContent(panel)
}

/**
 * Focus editor group 1 to 9: the group `number` in the order of the groups
 * from the top, and from the left in a row (`orderedGroups`). A group that
 * is not there changes nothing.
 */
export function focusGroupAt(api: DockviewApi, number: number) {
  focusGroup(orderedGroups(api)[number - 1])
}

/**
 * Focus next editor group (`1`) and Focus previous editor group (`-1`):
 * after the last group, the next group is the first one, as Next tab does.
 */
export function stepGroup(api: DockviewApi, step: 1 | -1) {
  focusGroup(adjacentTab(orderedGroups(api), api.activeGroup, step))
}

/**
 * Opens a closed tab again, in its group and at its place on its side of the
 * pinned tabs, or in the active group when its group is gone. A browser tab
 * gets a new page. A tab that is open shows.
 */
export function reopenTab(api: DockviewApi, closed: ClosedTab) {
  const kept =
    closed.tab.kind === 'browser'
      ? { ...closed.tab, browserId: `b-${crypto.randomUUID().slice(0, 8)}` }
      : closed.tab
  const group = orderedGroups(api)[closed.group] ?? api.activeGroup
  const open = group
    ? paneOf(group.panels, keptPanelId(kept))
    : api.getPanel(keptPanelId(kept))
  if (open) return showTab(open)
  const position: AddPanelPositionOptions | undefined = group && {
    referenceGroup: group,
    direction: 'within',
    index: Math.min(closed.index, group.panels.length),
  }
  const panel = addTab(api, kept, [], new Set(), position, group)
  if (!panel) return
  placeTab(panel)
  showTab(panel)
}

/**
 * The id of the panel of a kept tab: for a file, its diff, its preview or
 * its review, the id of its first pane.
 */
function keptPanelId(kept: WorkspaceTab): string {
  switch (kept.kind) {
    case 'review':
      return filePanelId('review:' + kept.comparison, kept.worktree, kept.path)
    case 'terminal':
      return terminalPanelId(kept.sessionId)
    case 'browser':
      return `browser\0${kept.browserId}`
    case 'untitled':
      return untitledPanelId(kept.name)
    default:
      return filePanelId(paneKind(kept), kept.worktree, kept.path)
  }
}

export function openReview(
  api: DockviewApi,
  worktree: string,
  path: string,
  comparison: string,
  way: OpenWay = {},
) {
  openPane(
    api,
    filePanelId('review:' + comparison, worktree, path),
    way,
    (place) => addReview(api, worktree, path, comparison, place),
  )
}

function addReview(
  api: DockviewApi,
  worktree: string,
  path: string,
  comparison: string,
  {
    position,
    pinned,
    preview,
  }: {
    position?: AddPanelPositionOptions
    pinned?: boolean
    preview?: boolean
  } = {},
) {
  const label =
    comparison === 'working'
      ? 'Working Tree'
      : comparison === 'staged'
        ? 'Index'
        : comparison
            .split('..')
            .map((id) => id.slice(0, 8))
            .join(' → ')
  const params: EditorTabParams = {
    kind: 'review',
    worktree,
    path,
    comparison,
    ...(pinned && { pinned }),
    ...(preview && !pinned && { preview }),
  }
  return api.addPanel({
    id: paneId(api, filePanelId('review:' + comparison, worktree, path)),
    component: 'review',
    title: relativeName(path) + ' (' + label + ')',
    params,
    position,
  })
}

/**
 * The id of the first pane of a file, its diff, its preview or its review.
 * Each other pane of it in another group has this id, a NUL and a short
 * random part (`paneId`).
 */
function filePanelId(
  kind: string,
  worktree: string | undefined,
  path: string,
  /** A file outside the worktrees, which no tab of a worktree names. */
  loose = false,
): string {
  return `${kind}\0${loose ? 'loose:' : ''}${worktree ?? ''}\0${path}`
}

/** Whether `panel` is a pane of the file whose first pane has the id `id`. */
const isPaneOf = (panel: IDockviewPanel, id: string) =>
  panel.id === id || panel.id.startsWith(id + '\0')

/** The pane of `panels` of the file whose first pane has the id `id`. */
const paneOf = (panels: readonly IDockviewPanel[], id: string) =>
  panels.find((panel) => isPaneOf(panel, id))

/**
 * The id of a new pane of the file whose first pane has the id `id`: that
 * id, or a new id of a split pane while the first pane is open.
 */
function paneId(api: DockviewApi, id: string): string {
  return api.getPanel(id) ? `${id}\0${crypto.randomUUID().slice(0, 8)}` : id
}

/**
 * The open pane of a file, its diff, its preview or its review: the one in
 * the active group, or else the first one. An open of a file shows it.
 */
function findFilePanel(
  api: DockviewApi,
  kind: string,
  worktree: string | undefined,
  path: string,
  loose = false,
): IDockviewPanel | undefined {
  return findPane(api, filePanelId(kind, worktree, path, loose))
}

/** The open pane `id`: the one in the active group, or else the first one. */
const findPane = (api: DockviewApi, id: string) =>
  (api.activeGroup && paneOf(api.activeGroup.panels, id)) ??
  paneOf(api.panels, id)

function fileTitle(
  kind: 'file' | 'diff' | 'preview',
  path: string,
  { worktree, loose }: Pick<EditorTabParams, 'worktree' | 'loose'>,
) {
  const name = path.split(worktree === undefined ? /[/\\]/ : '/').at(-1) ?? path
  // A user instruction has no worktree and no token, and is read-only.
  const readOnly = worktree === undefined && loose === undefined
  if (kind === 'diff') return `${name} (changes)`
  if (kind === 'preview') return `${name} (preview)`
  return readOnly ? `${name} (read-only)` : name
}

/** The title follows the visible view, even when the panel keeps its id. */
function setMarkdownView(
  panel: IDockviewPanel,
  path: string,
  view: { kind: 'file' | 'preview'; inPlace: true | undefined },
) {
  panel.api.updateParameters(view)
  panel.api.setTitle(
    fileTitle(view.kind, path, (panel.params ?? {}) as EditorTabParams),
  )
}

/**
 * Apply the tab model to the active Markdown panel without moving it. A
 * file outside the worktrees toggles as a file of a worktree does; a user
 * instruction does not toggle.
 */
export function toggleMarkdown(
  api: DockviewApi,
  panel: IDockviewPanel,
  guard: CloseGuard,
) {
  const params = (panel.params ?? {}) as EditorTabParams
  const { kind, worktree, path, loose, inPlace } = params
  if ((kind !== 'file' && kind !== 'preview') || !path) return
  if (worktree === undefined && loose === undefined) return
  const action = markdownToggle({ kind, inPlace }, guard.has(panel.id))
  if (!action) return
  if (action === 'open-preview')
    return showPreview(api, worktree, path, false, loose)
  if (action === 'return-to-file') {
    openFile(api, worktree, path, { loose })
    guard.release(panel, 'preview-hidden')
    return
  }
  setMarkdownView(panel, path, action)
  focusTab(panel)
}

export function showPreview(
  api: DockviewApi,
  worktree: string | undefined,
  path: string,
  split = false,
  /** The token of a file outside the worktrees. */
  loose?: string,
) {
  const outside = loose !== undefined
  const source = findFilePanel(api, 'file', worktree, path, outside)
  // An in-place preview has a file id, including in another editor group.
  const id = filePanelId('file', worktree, path, outside)
  const inPlace = source?.params?.inPlace
    ? source
    : api.panels.find((panel) => panel.params?.inPlace && isPaneOf(panel, id))
  if (inPlace) return showTab(inPlace)
  const preview = findFilePanel(api, 'preview', worktree, path, outside)
  if (preview && split && source && source.group === preview.group)
    preview.api.moveTo({ group: source.group, position: 'right' })
  showTab(
    preview ??
      addFile(api, 'preview', worktree, path, {
        loose,
        position: source
          ? { referencePanel: source, direction: split ? 'right' : 'within' }
          : undefined,
      }),
  )
}

/** How a file tab opens, and what it restores. */
interface FileTabOptions extends Pick<
  EditorTabParams,
  | 'inPlace'
  | 'reveal'
  | 'editor'
  | 'language'
  | 'viewer'
  | 'preview'
  | 'pinned'
  | 'wordWrap'
  | 'loose'
> {
  position?: AddPanelPositionOptions
  /** Opens the tab behind the active tab of its group. */
  inactive?: boolean
}

function addFile(
  api: DockviewApi,
  kind: 'file' | 'diff' | 'preview',
  worktree: string | undefined,
  path: string,
  {
    position,
    inactive,
    inPlace,
    reveal,
    editor,
    language,
    viewer,
    preview,
    pinned,
    wordWrap,
    loose,
  }: FileTabOptions = {},
): IDockviewPanel {
  const component = paneKind({ kind, inPlace })
  const params: EditorTabParams = {
    kind,
    worktree,
    path,
    reveal,
    editor,
    language,
    viewer,
    ...(loose !== undefined && { loose }),
    ...(inPlace && { inPlace }),
    ...(preview && !pinned && { preview }),
    ...(pinned && { pinned }),
    ...(wordWrap !== undefined && { wordWrap }),
  }
  return api.addPanel({
    id: paneId(
      api,
      filePanelId(component, worktree, path, loose !== undefined),
    ),
    component,
    title: fileTitle(kind, path, params),
    params,
    position,
    inactive,
  })
}

/**
 * A live panel can still be reading the file or composing text. Do not add
 * a duplicate panel to replace its text. Keep that draft in Review drafts.
 */
export function openDraft(api: DockviewApi, tab: Draft) {
  const { worktree, path, kind, editor, pinned, language, inPlace } = tab
  if (
    findFilePanel(api, 'file', worktree, path) ||
    findFilePanel(api, 'diff', worktree, path)
  )
    return false
  // workspaceState reads these parameters until the editor registers,
  // including a switch or close while the file is still loading.
  addFile(api, kind, worktree, path, { editor, pinned, language, inPlace })
  return true
}

/** The id of the panel of an untitled tab, by its name. */
function untitledPanelId(name: string): string {
  return `untitled\0${name}`
}

/** The names of the untitled tabs of the window. */
function untitledNames(api: DockviewApi): string[] {
  return api.panels.flatMap((panel) => {
    const params = panel.params as EditorTabParams | undefined
    return params?.kind === 'untitled' && params.name ? [params.name] : []
  })
}

function addUntitled(
  api: DockviewApi,
  name: string,
  {
    position,
    editor,
    pinned,
  }: {
    position?: AddPanelPositionOptions
    editor?: EditorSnapshot
    pinned?: boolean
  } = {},
): IDockviewPanel {
  const params: EditorTabParams = {
    kind: 'untitled',
    name,
    ...(editor && { editor }),
    ...(pinned && { pinned }),
  }
  return api.addPanel({
    id: untitledPanelId(name),
    component: 'untitled',
    title: name,
    params,
    position,
  })
}

/**
 * New text file (`docs/architecture/workbench.md`, "Untitled files"): opens
 * an empty untitled tab with the lowest free name, as `Untitled-1`, at the
 * end of `group`, or of the active group, and gives its editor the focus.
 */
export function openUntitled(api: DockviewApi, group?: DockviewGroupPanel) {
  const target = group ?? api.activeGroup
  const panel = addUntitled(api, untitledName(untitledNames(api)), {
    position: target && { referenceGroup: target, direction: 'within' },
  })
  placeTab(panel)
  showTab(panel)
}

/**
 * Shows the saved file of an untitled tab in a file tab, at the place of the
 * untitled tab, which the guard then closes, with the cursor and the scroll
 * position of its editor. A tab of the file that is open shows instead.
 */
export function replaceUntitled(
  api: DockviewApi,
  panel: IDockviewPanel,
  saved: SavedFile,
  guard: CloseGuard,
  editor?: EditorSnapshot,
) {
  const loose = 'loose' in saved ? saved.loose : undefined
  const worktree = 'worktree' in saved ? saved.worktree : undefined
  const open = findFilePanel(
    api,
    'file',
    worktree,
    saved.path,
    loose !== undefined,
  )
  const group = panel.group
  const added =
    open ??
    addFile(api, 'file', worktree, saved.path, {
      loose,
      pinned: panel.params?.pinned === true,
      editor: editor && {
        anchor: editor.anchor,
        head: editor.head,
        top: editor.top,
        left: editor.left,
      },
      position: {
        referenceGroup: group,
        direction: 'within',
        index: group.panels.indexOf(panel),
      },
    })
  guard.release(panel, 'untitled-saved')
  showTab(added)
}

export function terminalPanelId(session: string): string {
  return `terminal:${session}`
}

function addTerminal(
  api: DockviewApi,
  session: TerminalSession,
  position?: AddPanelPositionOptions,
  inactive?: boolean,
  pinned?: boolean,
): IDockviewPanel {
  const params: EditorTabParams = {
    kind: 'terminal',
    sessionId: session.id,
    ...(pinned && { pinned }),
  }
  return api.addPanel({
    id: terminalPanelId(session.id),
    component: 'terminal',
    title: session.title,
    params,
    position,
    inactive,
  })
}

/**
 * Opens a tab for each session with none; the last one is the active tab.
 * The tab of a session that an agent launched opens and stays in the
 * background, unless the user asked to show it (`shown`).
 */
export function openTerminals(
  api: DockviewApi,
  sessions: TerminalSession[],
  { shown = false } = {},
) {
  for (const session of sessions) {
    const behind = Boolean(session.fromAgent) && !shown
    const open = api.getPanel(terminalPanelId(session.id))
    if (!open) addTerminal(api, session, undefined, behind)
    else if (!behind) open.api.setActive()
  }
}

/**
 * Closes the tabs of a workspace after the window has backed up its edits,
 * and the tabs of the files outside the worktrees, whose edits the user
 * saved or dropped first (`CloseGuard.confirmAll`). The Welcome tab and the
 * Settings tab stay.
 */
export function closeWorkspaceTabs(api: DockviewApi, guard: CloseGuard) {
  for (const panel of [...api.panels]) {
    if (!tabOf(panel.params) && !looseTabOf(panel.params)) continue
    guard.release(panel, 'workspace-saved')
  }
}

export function workspaceState(
  api: DockviewApi,
  read: (id: string) => EditorTabParams['editor'],
  lastTabs: WeakMap<DockviewGroupPanel, string>,
): WorkspaceTabs {
  const groups = orderedGroups(api).filter((group) =>
    group.panels.some((panel) => tabOf(panel.params)),
  )
  const rects = groups.map((group) => groupRect(api, group))
  const state = captureTabs(
    groups.map((group) => {
      const panels = group.panels.map((panel) => {
        const editor = read(panel.id)
        return { params: editor ? { ...panel.params, editor } : panel.params }
      })
      const index = tabOf(group.activePanel?.params)
        ? group.panels.indexOf(group.activePanel!)
        : group.panels.findIndex((panel) => panel.id === lastTabs.get(group))
      return { panels, activePanel: panels[index] }
    }),
  )
  groups.forEach((group, i) => {
    if (api.activeGroup === group) state.activeGroup = i
    const rect = rects[i]!
    if (!i || !rect.width || !rect.height || !api.width || !api.height) return
    let reference = i - 1
    let direction: 'right' | 'below' = 'right'
    for (let j = i - 1; j >= 0; j--) {
      const before = rects[j]!
      if (before.top < rect.top && before.left === rect.left) {
        reference = j
        direction = 'below'
        break
      }
      if (before.left < rect.left && before.top === rect.top) {
        reference = j
        break
      }
    }
    state.groups[i]!.position = {
      reference,
      direction,
      width: Math.min(1, rect.width / api.width),
      height: Math.min(1, rect.height / api.height),
    }
  })
  return state
}

/**
 * Restores each group with its position and active tab. A terminal tab comes back only
 * for a session of `sessions`, which goes into `shown`. A file can have a pane
 * in each group, and one in a group.
 */
export function restoreTabs(
  api: DockviewApi,
  state: WorkspaceTabs | undefined,
  sessions: TerminalSession[],
  shown: Set<string>,
) {
  const restored: (DockviewGroupPanel | undefined)[] = []
  let previous: DockviewGroupPanel | undefined
  const actives: IDockviewPanel[] = []
  for (const group of state?.groups ?? []) {
    let target: DockviewGroupPanel | undefined
    let active: IDockviewPanel | undefined
    group.tabs.forEach((kept, index) => {
      const position: AddPanelPositionOptions | undefined = target
        ? { referenceGroup: target, direction: 'within' }
        : previous
          ? {
              referenceGroup:
                restored[group.position?.reference ?? -1] ?? previous,
              direction: group.position?.direction ?? 'right',
            }
          : undefined
      const panel = addTab(api, kept, sessions, shown, position, target)
      if (!panel) return
      target = panel.group
      if (index === group.active) active = panel
    })
    restored.push(target)
    if (target) previous = target
    if (active) actives.push(active)
  }
  restored.forEach((group, i) => {
    const position = state?.groups[i]?.position
    if (group && position)
      group.api.setSize({
        width: Math.round(position.width * api.width),
        height: Math.round(position.height * api.height),
      })
  })
  for (const panel of actives.reverse()) panel.api.setActive()
  if (state?.activeGroup !== undefined)
    restored[state.activeGroup]?.activePanel?.api.setActive()
}

/**
 * Adds the panel of a kept tab. A file, its diff, its preview or its review
 * that has a pane in `group`, the group of the new panel, gets no other pane
 * there.
 */
function addTab(
  api: DockviewApi,
  kept: WorkspaceTab,
  sessions: TerminalSession[],
  shown: Set<string>,
  position: AddPanelPositionOptions | undefined,
  group: DockviewGroupPanel | undefined,
): IDockviewPanel | undefined {
  if (kept.kind === 'untitled')
    return api.getPanel(untitledPanelId(kept.name))
      ? undefined
      : addUntitled(api, kept.name, {
          position,
          editor: kept.editor,
          pinned: kept.pinned,
        })
  const file = kept.kind !== 'terminal' && kept.kind !== 'browser'
  if (file && group && paneOf(group.panels, keptPanelId(kept))) return
  if (kept.kind === 'review')
    return addReview(api, kept.worktree, kept.path, kept.comparison, {
      position,
      pinned: kept.pinned,
      preview: kept.preview,
    })
  if (kept.kind === 'terminal') {
    const session = sessions.find(({ id }) => id === kept.sessionId)
    if (!session || api.getPanel(terminalPanelId(session.id))) return
    shown.add(session.id)
    return addTerminal(api, session, position, false, kept.pinned)
  }
  if (kept.kind === 'browser') {
    const id = `browser\0${kept.browserId}`
    if (api.getPanel(id)) return
    const params: EditorTabParams = {
      kind: 'browser',
      browserId: kept.browserId,
      url: kept.url,
      ...(kept.pinned && { pinned: kept.pinned }),
    }
    return api.addPanel({
      id,
      component: 'browser',
      title: kept.url ? hostOf(kept.url) : 'Browser',
      params,
      position,
    })
  }
  return addFile(api, kept.kind, kept.worktree, kept.path, {
    position,
    inPlace: kept.inPlace,
    editor: kept.editor,
    language: kept.language,
    viewer: kept.viewer,
    preview: kept.preview,
    pinned: kept.pinned,
  })
}

/** One Pager per window, even when the editor has several groups. */
export function openPager(api: DockviewApi) {
  const params: EditorTabParams = { kind: 'pager' }
  showTab(
    api.getPanel('pager') ??
      api.addPanel({
        id: 'pager',
        component: 'pager',
        title: 'Pager',
        params,
      }),
  )
}

/** Opens the Settings tab, or shows the one that is open. */
export function openSettings(api: DockviewApi) {
  const params: EditorTabParams = { kind: 'settings' }
  showTab(
    api.getPanel('settings') ??
      api.addPanel({
        id: 'settings',
        component: 'settings',
        title: 'Settings',
        params,
      }),
  )
}

/** Opens a new browser tab, with a new id for its page. */
export function openBrowser(api: DockviewApi) {
  const browserId = `b-${crypto.randomUUID().slice(0, 8)}`
  const params: EditorTabParams = { kind: 'browser', browserId }
  showTab(
    api.addPanel({
      id: `browser\0${browserId}`,
      component: 'browser',
      title: 'Browser',
      params,
    }),
  )
}

export function openWelcome(event: DockviewReadyEvent) {
  const params: EditorTabParams = { kind: 'welcome' }
  event.api.addPanel({
    id: 'welcome',
    component: 'welcome',
    title: 'Welcome',
    params,
  })
}

/**
 * Apply a move to clean live tabs only. Historical comparisons keep their
 * original paths. Each pane of a file gets the new path in its group.
 */
export async function moveEntry(
  api: DockviewApi,
  guard: CloseGuard,
  tree: string,
  from: string,
  to: string,
  rename: (tree: string, from: string, to: string) => Promise<void>,
) {
  const active = api.activePanel
  const affected = api.panels.flatMap((panel) => {
    const tab = tabOf(panel.params)
    if (
      !tab ||
      !(tab.kind === 'file' || tab.kind === 'diff' || tab.kind === 'preview') ||
      tab.worktree !== tree ||
      !(tab.path === from || tab.path.startsWith(from + '/'))
    )
      return []
    if (guard.has(panel.id))
      throw new Error('Save your edits before moving this item.')
    return [
      {
        panel,
        kind: paneKind(tab),
        path: to + tab.path.slice(from.length),
      },
    ]
  })
  await rename(tree, from, to)
  for (const { panel, kind, path } of affected) {
    if (api.getPanel(panel.id) !== panel || guard.has(panel.id)) continue
    const inPlace = panel.params?.inPlace && isMarkdown(path)
    const replacement =
      paneOf(panel.group.panels, filePanelId(kind, tree, path)) ??
      addFile(api, inPlace ? 'preview' : kind, tree, path, {
        inPlace,
        position: { referencePanel: panel.id },
        language: panel.params?.language,
        preview: panel.params?.preview,
        pinned: panel.params?.pinned,
        wordWrap: panel.params?.wordWrap,
      })
    guard.release(panel, 'entry-moved')
    if (panel === active) replacement.api.setActive()
  }
  if (active && api.getPanel(active.id) === active) active.api.setActive()
}
