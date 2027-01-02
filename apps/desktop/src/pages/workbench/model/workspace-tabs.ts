import { z } from 'zod'
import { normalizeGroupPreviews, paneKind } from './preview-tab'
import { pinnedFirst } from './tab-order'
import { UNTITLED_NAME } from './untitled'

const editorState = z.object({
  anchor: z.number().int().nonnegative(),
  head: z.number().int().nonnegative(),
  top: z.number().nonnegative(),
  left: z.number().nonnegative(),
  history: z.string().optional(),
  draft: z.object({ text: z.string(), expected: z.string() }).optional(),
})
export type EditorSnapshot = z.infer<typeof editorState>

const viewerState = z.object({
  page: z.number().int().positive(),
  zoom: z.number().min(25).max(400),
  twoPages: z.boolean().optional(),
  top: z.number().nonnegative(),
  left: z.number().nonnegative(),
})
export type ViewerSnapshot = z.infer<typeof viewerState>
/** A pinned tab stays at the start of its group (`tab-order.ts`). */
const pinned = z.boolean().optional()

const tab = z.union([
  z.object({
    kind: z.enum(['file', 'diff', 'preview']),
    worktree: z.string(),
    path: z.string(),
    language: z.string().optional(),
    viewer: viewerState.optional(),
    editor: editorState.optional(),
    /** A separate edit must stay in Review drafts after the open file is saved. */
    reviewOnly: z.literal(true).optional(),
    /** A Markdown preview in the panel of its editor. */
    inPlace: z.boolean().optional(),
    /** The preview tab of its group: a file tab, with no draft. */
    preview: z.boolean().optional(),
    pinned,
  }),
  z.object({
    kind: z.literal('review'),
    worktree: z.string(),
    path: z.string(),
    comparison: z
      .string()
      .regex(
        /^(working|staged|(?:[0-9a-f]{40}|[0-9a-f]{64})(?:\.\.(?:[0-9a-f]{40}|[0-9a-f]{64}))?)$/,
      ),
    /** The preview tab of its group: a review is read-only. */
    preview: z.boolean().optional(),
    pinned,
  }),
  z.object({ kind: z.literal('terminal'), sessionId: z.string(), pinned }),
  /**
   * A new text file that has no path yet, as `Untitled-1`, with its text as
   * the draft of its editor (`untitled.ts`). A kept state has it in the
   * field `untitled` of its group ({@link untitledEntry}), never here.
   */
  z.object({
    kind: z.literal('untitled'),
    name: z.string().regex(UNTITLED_NAME),
    editor: editorState.optional(),
    pinned,
  }),
  z.object({
    kind: z.literal('browser'),
    browserId: z.string(),
    url: z.string().optional(),
    pinned,
  }),
])

/**
 * An untitled tab that a kept state has apart from the other tabs of its
 * group, with its place in the order of the group and whether it is the
 * active tab of the group. An app of an earlier version does not know the
 * untitled tabs: it skips this field, as each field that it does not know,
 * and keeps the other tabs and their drafts.
 */
const untitledEntry = z.object({
  index: z.number().int().nonnegative(),
  name: z.string().regex(UNTITLED_NAME),
  editor: editorState.optional(),
  pinned,
  active: z.literal(true).optional(),
})

const tabs = z.object({
  expanded: z.array(z.string()).optional(),
  search: z
    .object({
      query: z.string(),
      matchCase: z.boolean(),
      wholeWord: z.boolean(),
      regex: z.boolean(),
      include: z.string().optional(),
      exclude: z.string().optional(),
      folder: z.string().optional(),
      includeIgnored: z.boolean().optional(),
      root: z.string().optional(),
    })
    .optional(),
  detached: z.array(z.string()).optional(),
  unavailable: z.array(tab).optional(),
  activeGroup: z.number().int().nonnegative().optional(),
  groups: z.array(
    z.object({
      tabs: z.array(tab),
      position: z
        .object({
          reference: z.number().int().nonnegative(),
          direction: z.enum(['right', 'below']),
          width: z.number().positive().max(1),
          height: z.number().positive().max(1),
        })
        .optional(),
      /** The index of the active tab of the group in `tabs`. */
      active: z.number().int().nonnegative().optional(),
      untitled: z.array(untitledEntry).optional(),
    }),
  ),
})

/** A tab of a workspace, which can come back in a later start. */
export type WorkspaceTab = z.infer<typeof tab>

/**
 * The state of the tabs of a workspace (`docs/architecture.md`,
 * "Workspaces", "Tabs"): the tabs of each group, in their order, and the
 * active tab of each group. The engine keeps it as it is.
 */
export type WorkspaceTabs = z.infer<typeof tabs>

/**
 * The current workspace of the window, for its tabs (`docs/architecture.md`,
 * "Workspaces").
 */
export interface WorkspaceView {
  /** A local resume can recover work without opening the missing folder. */
  missingFolder?: boolean
  /** The key of the workspace in the engine. */
  key: string
  /** The state of its tabs that the engine kept, or none. */
  state?: unknown
  /**
   * True when the workspace continues the last one, as a workspace of one
   * project that gets a workspace file: the tabs stay.
   */
  continues?: boolean
  /** Keeps the state of the tabs of a workspace. */
  save: (key: string, state: WorkspaceTabs) => void | Promise<void>
}

/** The parameters of a panel of the editor area that tell its tab. */
export interface TabParams {
  kind?: string
  comparison?: string
  worktree?: string
  path?: string
  /** The token of a file outside the worktrees, whose tab no state keeps. */
  loose?: string
  language?: string
  viewer?: ViewerSnapshot
  editor?: EditorSnapshot
  inPlace?: boolean
  /** Whether the file tab is the preview tab of its group. */
  preview?: boolean
  /** Whether the tab is pinned at the start of its group. */
  pinned?: boolean
  sessionId?: string
  browserId?: string
  url?: string
  /** The name of an untitled tab, as `Untitled-1`. */
  name?: string
}

/** A group of the editor area, with its panels in their order. */
export interface TabGroup {
  panels: { params?: TabParams }[]
  activePanel?: { params?: TabParams }
}

/**
 * @returns The state, or none when it is not a state that this app wrote,
 *   such as a state of another version. Each group keeps at most one preview
 *   tab (`normalizeGroupPreviews`), and its pinned tabs first, none of them a
 *   preview (`pinnedFirst`).
 */
export function parseTabs(state: unknown): WorkspaceTabs | undefined {
  const parsed = tabs.safeParse(state)
  if (!parsed.success) return undefined
  return {
    ...parsed.data,
    groups: parsed.data.groups.map((stored) => {
      const group = joinUntitled(stored)
      const kept = normalizeGroupPreviews(
        group.tabs.map((tab) => {
          if (!tab.pinned || !('preview' in tab)) return tab
          const { preview: _, ...permanent } = tab
          return permanent
        }),
      )
      const ordered = pinnedFirst(kept, (tab) => tab.pinned === true)
      const active =
        group.active === undefined
          ? undefined
          : ordered.indexOf(kept[group.active]!)
      return {
        ...group,
        tabs: ordered,
        ...(active !== undefined && active >= 0 ? { active } : {}),
      }
    }),
  }
}

type StoredGroup = WorkspaceTabs['groups'][number]

/**
 * @returns The group with its untitled tabs ({@link untitledEntry}) in its
 *   tabs, at their places, and the index of its active tab among them.
 */
function joinUntitled({ untitled = [], ...group }: StoredGroup): StoredGroup {
  const joined = [...group.tabs]
  let shown = group.active === undefined ? undefined : joined[group.active]
  for (const { index, active, ...entry } of [...untitled].sort(
    (a, b) => a.index - b.index,
  )) {
    const tab: WorkspaceTab = { kind: 'untitled', ...entry }
    joined.splice(Math.min(index, joined.length), 0, tab)
    if (active) shown = tab
  }
  const { active: _, ...rest } = group
  const active = shown === undefined ? -1 : joined.indexOf(shown)
  return { ...rest, tabs: joined, ...(active >= 0 ? { active } : {}) }
}

/**
 * @returns The group as a state keeps it: its untitled tabs apart from
 *   `tabs`, so that an app of an earlier version keeps the other tabs.
 */
function splitUntitled(kept: WorkspaceTab[], active: number): StoredGroup {
  const tabs: WorkspaceTab[] = []
  const untitled: NonNullable<StoredGroup['untitled']> = []
  kept.forEach((tab, index) => {
    if (tab.kind !== 'untitled') return void tabs.push(tab)
    const { kind: _, ...entry } = tab
    untitled.push({
      index,
      ...entry,
      ...(index === active && { active: true }),
    })
  })
  const shown = kept[active]
  const index = shown && shown.kind !== 'untitled' ? tabs.indexOf(shown) : -1
  return {
    tabs,
    ...(untitled.length ? { untitled } : {}),
    ...(index >= 0 ? { active: index } : {}),
  }
}

/**
 * @returns The tab of a panel of a workspace, or none for the Welcome tab
 *   and the Settings tab, which belong to no workspace.
 */
export function tabOf(params: TabParams | undefined): WorkspaceTab | undefined {
  const { kind, worktree, path, sessionId, browserId, url } = params ?? {}
  const pin = params?.pinned ? { pinned: true } : {}
  if (
    (kind === 'file' || kind === 'diff' || kind === 'preview') &&
    worktree !== undefined &&
    path !== undefined
  )
    return {
      kind,
      worktree,
      path,
      ...(kind === 'preview' && params?.inPlace && { inPlace: true }),
      ...(params?.viewer && { viewer: params.viewer }),
      ...(params?.language && { language: params.language }),
      ...(params?.editor && { editor: params.editor }),
      // A preview tab with a draft has edits, so it is a normal tab.
      ...(paneKind({ kind, inPlace: params?.inPlace }) === 'file' &&
        params?.preview &&
        !params.pinned &&
        !params.editor?.draft && { preview: true }),
      ...pin,
    }
  if (kind === 'review' && worktree && path && params?.comparison)
    return {
      kind,
      worktree,
      path,
      comparison: params.comparison,
      ...(params.preview && !params.pinned && { preview: true }),
      ...pin,
    }
  if (kind === 'terminal' && sessionId !== undefined)
    return { kind, sessionId, ...pin }
  if (
    kind === 'untitled' &&
    params?.name !== undefined &&
    UNTITLED_NAME.test(params.name)
  )
    return {
      kind,
      name: params.name,
      ...(params.editor && { editor: params.editor }),
      ...pin,
    }
  if (kind === 'browser' && browserId !== undefined)
    return url === undefined
      ? { kind, browserId, ...pin }
      : { kind, browserId, url, ...pin }
  return undefined
}

/**
 * A tab of a file outside the worktrees, by the token that it keeps
 * (`docs/architecture/files.md`, "Files outside the worktrees"). No state of
 * a workspace keeps it, so {@link tabOf} gives none for it.
 */
export interface LooseTab {
  kind: 'file' | 'preview'
  /** The full path of the file. */
  path: string
  loose: string
  worktree?: undefined
  language?: string
  inPlace?: boolean
}

/** @returns The tab of a file outside the worktrees of a panel, or none. */
export function looseTabOf(
  params: TabParams | undefined,
): LooseTab | undefined {
  const { kind, worktree, path, loose, language, inPlace } = params ?? {}
  if (
    (kind !== 'file' && kind !== 'preview') ||
    worktree !== undefined ||
    path === undefined ||
    loose === undefined
  )
    return undefined
  return {
    kind,
    path,
    loose,
    ...(language && { language }),
    ...(inPlace && { inPlace }),
  }
}

/**
 * @returns The state of the tabs of the groups, without the tabs that
 *   belong to no workspace, and without a group that has only such tabs.
 */
export function captureTabs(groups: readonly TabGroup[]): WorkspaceTabs {
  return {
    groups: groups.flatMap((group) => {
      const kept = group.panels.flatMap((panel) => {
        const found = tabOf(panel.params)
        return found ? [{ panel, tab: found }] : []
      })
      if (kept.length === 0) return []
      const active = kept.findIndex(({ panel }) => panel === group.activePanel)
      return [
        splitUntitled(
          kept.map(({ tab }) => tab),
          active,
        ),
      ]
    }),
  }
}

/** @returns The ids of the terminal sessions whose tabs a state keeps. */
export function terminalsOf(state: unknown): string[] {
  return (parseTabs(state)?.groups ?? []).flatMap((group) =>
    group.tabs.flatMap((kept) =>
      kept.kind === 'terminal' ? [kept.sessionId] : [],
    ),
  )
}
