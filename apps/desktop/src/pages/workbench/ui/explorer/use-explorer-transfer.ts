import { useEffect, useRef, useState } from 'react'
import { errorText, relativeName } from '@/shared/lib'
import {
  entryNodeId,
  folderOf,
  joinPath,
  type ExplorerSource,
  type RowPlace,
} from '../../model/explorer'
import {
  applyExplorerBatch,
  canTransferAll,
  suggestName,
  type ExplorerBatch,
  type ExplorerTransfer,
  type ExplorerTransferPort,
} from '../../model/explorer-transfer'
import { otherWorktreeMessage } from '../../model/explorer-drag'
import type { RowActions } from './explorer-tree'

interface TransferDialog extends ExplorerTransfer {
  suggestion: string
  conflict: boolean
}

/** A cut keeps only the sources that still exist after a partial operation. */
function remaining(items: RowPlace[], removed: RowPlace[]) {
  const removedIds = new Set(
    removed.map(({ worktree, path }) => entryNodeId(worktree, path)),
  )
  return items.filter(({ worktree, path }) => {
    // The clipboard may contain a descendant of a renamed or trashed folder.
    for (
      let relative = path;
      relative;
      relative = folderOf({ kind: 'file', worktree, path: relative })
    ) {
      if (removedIds.has(entryNodeId(worktree, relative))) return false
    }
    return true
  })
}

export function useExplorerTransfer(
  source: ExplorerSource,
  onMove: ExplorerSource['renameEntry'],
  refresh: (destination?: RowPlace) => Promise<void>,
) {
  const port: ExplorerTransferPort = {
    move: source.renameEntry && (onMove ?? source.renameEntry),
    copy: source.copyEntry,
    trash: source.deleteEntry,
  }
  const [clipboard, setClipboard] =
    useState<Pick<ExplorerTransfer, 'kind' | 'items'>>()
  const [naming, setNaming] = useState<TransferDialog>()
  const [trash, setTrash] = useState<RowPlace[]>()
  const [failure, setFailure] = useState<string>()
  const [busy, setBusy] = useState(false)
  const running = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => running.current?.abort(), [source.id])

  function clearSources(removed: RowPlace[]) {
    setClipboard((current) => {
      if (!current) return
      const items = remaining(current.items, removed)
      return items.length ? { ...current, items } : undefined
    })
  }

  /** A fresh listing helps with repeated copies and duplicate basenames in a batch. */
  async function suggest(batch: ExplorerTransfer) {
    const { place, items } = batch
    const existing = await source.listDirectory(place.worktree, folderOf(place))
    return suggestName(items[0]!, new Set(existing.map(({ name }) => name)))
  }

  async function run(
    batch: ExplorerBatch,
    name?: string,
    signal?: AbortSignal,
  ) {
    if (running.current || !batch.items.length) return
    const controller = new AbortController()
    running.current = controller
    setBusy(true)
    const cancelled = () => controller.signal.aborted || !!signal?.aborted
    let wrote = false
    await applyExplorerBatch(port, batch, cancelled, name)
      .then(async ({ completed, failure }) => {
        if (completed) {
          wrote = true
          if (batch.kind !== 'copy')
            clearSources(batch.items.slice(0, completed))
          if (batch.kind === 'trash') await refresh()
          else {
            const last = batch.items[completed - 1]!
            const written =
              completed === 1 && name !== undefined
                ? name
                : relativeName(last.path)
            await refresh({
              ...last,
              path: joinPath(folderOf(batch.place), written),
            })
          }
        }
        if (!failure || cancelled()) return
        const { item, error } = failure
        const items = batch.items.slice(completed)
        if (batch.kind === 'trash') {
          setTrash(items)
          throw new Error(`${item.path}: ${errorText(error)}`)
        }
        // Keep the name field and its error intact on an unsuccessful retry.
        if (name !== undefined && !completed) throw error
        if (
          typeof error === 'object' &&
          error &&
          'code' in error &&
          error.code === 'conflict'
        ) {
          const next = { ...batch, items }
          const suggestion = await suggest(next)
          if (!cancelled()) setNaming({ ...next, suggestion, conflict: true })
        } else setFailure(`${item.path}: ${errorText(error)}`)
      })
      .catch((error: unknown) => {
        if (cancelled()) return
        // Only a refusal of the item in the dialog can be retried there.
        if (batch.kind === 'trash' || (name !== undefined && !wrote))
          throw error
        setFailure(errorText(error))
      })
      .finally(() => {
        running.current = undefined
        setBusy(false)
      })
  }

  /**
   * One rule for a paste, a move and a drop: the transfer runs with no
   * question, and only a name that is in use asks for a new name, with a
   * free name as the suggestion. A copy into the folder of its item asks so.
   */
  function start(batch: ExplorerTransfer) {
    if (!batch.items.length || running.current) return
    if (!canTransferAll(batch)) {
      if (batch.items.some(({ worktree }) => batch.place.worktree !== worktree))
        setFailure(otherWorktreeMessage)
      return
    }
    void run(batch)
  }

  const actions: RowActions = {
    copy: port.copy && ((items) => setClipboard({ kind: 'copy', items })),
    cut: port.move && ((items) => setClipboard({ kind: 'move', items })),
    cutIds:
      clipboard?.kind === 'move'
        ? new Set(
            clipboard.items.map(({ worktree, path }) =>
              entryNodeId(worktree, path),
            ),
          )
        : undefined,
    cancel: clipboard && (() => setClipboard(undefined)),
    canPaste:
      clipboard &&
      ((place) => !busy && canTransferAll({ ...clipboard, place })),
    paste: clipboard && ((place) => start({ ...clipboard, place })),
    transfer:
      (port.move || port.copy) &&
      ((kind, items, place) => {
        if (port[kind]) start({ kind, items, place })
      }),
    trash: !busy && port.trash ? setTrash : undefined,
  }
  return {
    actions,
    clearSources,
    naming,
    trash,
    failure,
    dismiss: () => setFailure(undefined),
    closeName: () =>
      setNaming((current) => (current === naming ? undefined : current)),
    submit: (name: string, signal: AbortSignal) =>
      naming && run(naming, name, signal),
    skip: naming?.conflict
      ? () => {
          setNaming(undefined)
          start({ ...naming, items: naming.items.slice(1) })
        }
      : undefined,
    confirmTrash: () => run({ kind: 'trash', items: trash ?? [] }),
    closeTrash: () => setTrash(undefined),
  }
}
