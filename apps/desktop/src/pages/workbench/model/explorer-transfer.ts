import {
  canTransfer,
  folderOf,
  joinPath,
  type ExplorerSource,
  type RowPlace,
} from './explorer'

/** A move also updates the open tabs, navigation and closed tabs in the workbench. */
export interface ExplorerTransferPort {
  move?: ExplorerSource['renameEntry']
  copy?: ExplorerSource['copyEntry']
  trash?: ExplorerSource['deleteEntry']
}

export interface ExplorerTransfer {
  kind: 'copy' | 'move'
  items: RowPlace[]
  place: RowPlace
}

export type ExplorerBatch =
  ExplorerTransfer | { kind: 'trash'; items: RowPlace[] }

export const nameOf = (path: string) => path.split('/').at(-1) ?? path

export function canTransferAll({ items, place, kind }: ExplorerTransfer) {
  return (
    items.length > 0 &&
    items.every((item) => canTransfer(item, place, kind === 'move'))
  )
}

/** The engine still checks the name atomically. A directory read is only a hint. */
export function suggestName(item: RowPlace, taken: ReadonlySet<string>) {
  const name = nameOf(item.path)
  const dot = item.kind === 'file' ? name.lastIndexOf('.') : -1
  const stem = dot > 0 ? name.slice(0, dot) : name
  const extension = dot > 0 ? name.slice(dot) : ''
  let count = 1
  let next = stem + ' copy' + extension
  while (taken.has(next)) {
    count++
    next = stem + ' copy ' + count + extension
  }
  return next
}

interface BatchResult {
  completed: number
  failure?: { item: RowPlace; error: unknown }
}

/**
 * Check the whole destination before the first write. Stop on a refusal.
 * The caller can skip the failed item or retry it with a new name without
 * repeating any successful operation. Cancellation stops before the next item.
 */
export async function applyExplorerBatch(
  port: ExplorerTransferPort,
  batch: ExplorerBatch,
  cancelled: () => boolean,
  firstName?: string,
): Promise<BatchResult> {
  if (batch.kind !== 'trash' && !canTransferAll(batch))
    throw new Error(
      'Choose a different folder in the same worktree for all items.',
    )
  let completed = 0
  for (const item of batch.items) {
    if (cancelled()) break
    try {
      const { worktree, path } = item
      if (batch.kind === 'trash') {
        if (!port.trash || !path || item.kind === 'worktree')
          throw new Error(
            'Choose a file or folder that you can move to the trash.',
          )
        await port.trash(worktree, path)
      } else {
        const run = port[batch.kind]
        if (!run) throw new Error('This operation is not available.')
        const name =
          !completed && firstName !== undefined ? firstName : nameOf(path)
        await run(worktree, path, joinPath(folderOf(batch.place), name))
      }
      completed++
    } catch (error) {
      return { completed, failure: { item, error } }
    }
  }
  return { completed }
}
