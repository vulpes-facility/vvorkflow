/**
 * The key of the document of a file: the editors of one key show one text,
 * as the panes of a split file and the diff of the file do.
 */
export const documentKey = (worktree: string, path: string) =>
  `${worktree}\0${path}`

/** What a new editor of a document takes from an open editor of it. */
export interface DocumentSnapshot {
  /**
   * The content, while it differs from the text of the disk, and the version
   * of the disk text that it started from.
   */
  draft?: { text: string; expected: string }
  /** The text of a save that has not come back from the disk. */
  handed?: string
}

/**
 * An editor of a document, as the hub of its documents sees it. `Edit` is an
 * edit of the editor, which the other editors of the document apply.
 */
export interface DocumentEditor<Edit> {
  /** Applies an edit that another editor of the document made. */
  receive(edit: Edit): void
  /** What a new editor of the document takes from this one. */
  snapshot(): DocumentSnapshot
  /** Takes the text of a save that another editor of the document gave. */
  noteHanded(text: string): void
  /** Whether an input method composition is open in the editor. */
  composing(): boolean
}

/**
 * The editors of each open document (`docs/architecture/workbench.md`,
 * "Tabs"): each edit of one editor goes to the other editors of its document,
 * so that the panes of a file show one text, and each pane keeps its own
 * cursor, scroll position, search, and undo history. The hub knows only the
 * editors that join it, and no tab or pane.
 */
export class EditorDocumentHub<Edit> {
  private readonly documents = new Map<string, Set<DocumentEditor<Edit>>>()

  /**
   * Adds an editor to the editors of its document.
   *
   * @returns The removal of the editor.
   */
  join(key: string, editor: DocumentEditor<Edit>): () => void {
    const editors = this.documents.get(key) ?? new Set()
    editors.add(editor)
    this.documents.set(key, editors)
    return () => {
      editors.delete(editor)
      if (!editors.size && this.documents.get(key) === editors)
        this.documents.delete(key)
    }
  }

  /** The editors of a document, other than `editor`. */
  private others(key: string, editor?: DocumentEditor<Edit>) {
    return [...(this.documents.get(key) ?? [])].filter(
      (other) => other !== editor,
    )
  }

  /** The other editors of the document of `from`, while it is one of them. */
  private peers(key: string, from: DocumentEditor<Edit>) {
    return this.documents.get(key)?.has(from) ? this.others(key, from) : []
  }

  /** Gives an edit of `from` to the other editors of its document. */
  relay(key: string, from: DocumentEditor<Edit>, edit: Edit) {
    for (const other of this.peers(key, from)) other.receive(edit)
  }

  /**
   * What a new editor of a document takes from an open editor of it.
   *
   * @returns Undefined when no other editor of the document is open.
   */
  snapshot(key: string, except?: DocumentEditor<Edit>) {
    return this.others(key, except)[0]?.snapshot()
  }

  /**
   * Tells the other editors of a document the text of a save of `from`, so
   * that the answer of the disk is no change of another program for them.
   */
  noteSave(key: string, from: DocumentEditor<Edit>, text: string) {
    for (const other of this.peers(key, from)) other.noteHanded(text)
  }

  /** Whether an editor of a document, other than `editor`, composes text. */
  composing(key: string, editor?: DocumentEditor<Edit>) {
    return this.others(key, editor).some((other) => other.composing())
  }
}
