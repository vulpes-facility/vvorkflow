import { isMarkdown } from '@/shared/markdown'
import { isTextFile } from './documents'
import { looseTabOf, tabOf, type TabParams } from './workspace-tabs'

/**
 * What a tab shows, from its parameters, which decides the commands of the
 * editor, the language mode, and the active worktree of the side bar views.
 */
export function tabContent(params: TabParams | undefined) {
  const file = tabOf(params)
  // A tab of a file outside the worktrees, which no workspace keeps, takes
  // the commands of the editor as a file of a worktree does.
  const loose = looseTabOf(params)
  const shown =
    file && (file.kind === 'file' || file.kind === 'preview') ? file : loose
  return {
    /** The tab of a file of a worktree, or of another page of the window. */
    file,
    /** The tab of a file outside the worktrees. */
    loose,
    /** The Markdown file that the tab shows, as its text or its preview. */
    markdown: shown && isMarkdown(shown.path) ? shown : undefined,
    /** The text file or the diff that a code editor shows. */
    code:
      file &&
      (file.kind === 'diff' || (file.kind === 'file' && isTextFile(file.path)))
        ? file
        : loose?.kind === 'file' && isTextFile(loose.path)
          ? loose
          : undefined,
    /**
     * An instruction file of an agent: a file tab with no file of a worktree
     * and no file outside them.
     */
    instruction: params?.kind === 'file' && !file && !loose,
  }
}

/** What the active tab shows. */
export type TabContent = ReturnType<typeof tabContent>
