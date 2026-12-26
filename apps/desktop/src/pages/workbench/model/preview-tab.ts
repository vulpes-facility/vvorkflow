import type { WorkspaceTab } from './workspace-tabs'

/**
 * Preview tabs (docs/architecture/workbench.md, "Tabs"): a file that the
 * user opens by a single click in the Explorer, by a match of the Search or
 * by Quick Open, and the changes of a file that the user opens by a single
 * click in Source Control, open in the preview tab of its group, which the
 * next such tab takes the place of. A group has at most one preview tab.
 */

/** A tab of a group, as the rules of the preview tabs read it. */
export interface PreviewCandidate {
  id: string
  /** Whether the tab is the preview tab of its group. */
  preview?: boolean
  /** Whether the tab has unsaved edits. */
  dirty?: boolean
}

/**
 * The preview tab of a group that an open of the tab `target` in preview
 * takes the place of: a preview tab with no unsaved edits. None when the
 * group already has `target`, which then shows, or has no such preview tab.
 */
export function replaceTarget<T extends PreviewCandidate>(
  tabs: readonly T[],
  target: string,
): T | undefined {
  if (tabs.some(({ id }) => id === target)) return undefined
  const preview = tabs.find((tab) => tab.preview)
  return preview && !preview.dirty ? preview : undefined
}

type FileView = { kind: 'file' | 'preview' | 'diff'; inPlace?: boolean }

/** The panel of a Markdown file keeps its identity in either view. */
export function paneKind({ kind, inPlace }: FileView) {
  return kind === 'preview' && inPlace ? 'file' : kind
}

/**
 * The tabs of a kept group with at most one preview tab: the first preview
 * file tab with no draft or preview review stays a preview, and each other
 * one is a normal tab.
 */
export function normalizeGroupPreviews(
  tabs: readonly WorkspaceTab[],
): WorkspaceTab[] {
  let kept = false
  return tabs.map((tab) => {
    if (!('preview' in tab) || !tab.preview) return tab
    const can =
      tab.kind === 'review' || (paneKind(tab) === 'file' && !tab.editor?.draft)
    if (!kept && can) {
      kept = true
      return tab
    }
    const { preview: _, ...permanent } = tab
    return permanent
  })
}

/**
 * Toggle Markdown preview. A saved file keeps its editor in the panel.
 * An unsaved file needs a separate preview, which returns to its source.
 */
export function markdownToggle(tab: FileView, dirty: boolean) {
  if (tab.kind === 'diff') return
  if (tab.kind === 'preview')
    return tab.inPlace
      ? ({ kind: 'file', inPlace: undefined } as const)
      : 'return-to-file'
  return dirty ? 'open-preview' : ({ kind: 'preview', inPlace: true } as const)
}
