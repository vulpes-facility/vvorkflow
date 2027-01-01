import { documentKey, sameDraft } from './editor-documents'
import { paneKind } from './preview-tab'
import type {
  EditorSnapshot,
  WorkspaceTab,
  WorkspaceTabs,
} from './workspace-tabs'

type FileTab = Extract<WorkspaceTab, { kind: 'file' | 'diff' | 'preview' }>

export type Draft = FileTab & {
  editor: EditorSnapshot & { draft: NonNullable<EditorSnapshot['draft']> }
}

export function hasDraft(tab: WorkspaceTab): tab is Draft {
  return 'worktree' in tab && 'editor' in tab && !!tab.editor?.draft
}

function hasEditor(tab: WorkspaceTab): tab is FileTab {
  return (
    (tab.kind === 'file' || tab.kind === 'diff' || tab.kind === 'preview') &&
    paneKind(tab) !== 'preview'
  )
}

const keyOf = (tab: FileTab) => documentKey(tab.worktree, tab.path)

/** Separate from the live document, even after its next save or close. */
export function forReview(tab: Draft): Draft {
  return tab.reviewOnly ? tab : { ...tab, reviewOnly: true }
}

/**
 * Choose the edit of each document before opening any editor. A live dock
 * and a workspace read from a backup use the same rule. Keep separate edits
 * in Review drafts, each with its own base version and history.
 */
export function selectDrafts(
  tabs: readonly WorkspaceTab[],
  roots: ReadonlySet<string>,
) {
  const edits = new Map<string, Draft>()
  const unavailable: Draft[] = []
  for (const tab of tabs) {
    if (!hasDraft(tab)) continue
    if (tab.reviewOnly || !roots.has(tab.worktree)) {
      unavailable.push(tab)
      continue
    }
    const key = keyOf(tab)
    const first = edits.get(key)
    if (!first) edits.set(key, tab)
    else if (!sameDraft(first.editor.draft, tab.editor.draft))
      unavailable.push(forReview(tab))
    else if (!first.editor.history && tab.editor.history)
      // Only the owner of the shared history could save it.
      edits.set(key, {
        ...first,
        editor: { ...first.editor, history: tab.editor.history },
      })
  }
  return { edits, unavailable }
}

/** Start each pane with the same draft, even before the file read completes. */
export function restoreDrafts(
  groups: WorkspaceTabs['groups'],
  missing: WorkspaceTab[],
  roots: ReadonlySet<string>,
) {
  const open = new Set<string>()
  const active: Draft[] = []
  for (const group of groups) {
    for (const tab of group.tabs) {
      if (!hasEditor(tab)) continue
      open.add(keyOf(tab))
      if (hasDraft(tab)) active.push(tab)
    }
  }
  const { edits, unavailable } = selectDrafts([...active, ...missing], roots)
  const found = [...edits.values()].filter((tab) => !open.has(keyOf(tab)))

  const restored = groups.map((group) => ({
    ...group,
    tabs: group.tabs.map((tab) => {
      if (!hasEditor(tab)) return tab
      const source = edits.get(keyOf(tab))
      if (!source) return tab
      const { preview: _, ...permanent } = tab
      const { draft, history } = source.editor
      const editor = tab.editor
        ? { ...tab.editor, draft, history }
        : source.editor
      return { ...permanent, editor }
    }),
  }))
  if (found.length) restored.push({ tabs: found })
  return { groups: restored, unavailable }
}
