import { useEffect, useEffectEvent, useId, useState } from 'react'
import {
  absoluteName,
  absoluteParent,
  cn,
  counted,
  displayPath,
  errorText,
} from '@/shared/lib'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/shared/ui'
import { folderOf, placeOf, type TreeNode } from '../../model/explorer'
import type { Notice } from '../../model/notices'
import type { RemoteTransfers } from '../../model/remote-transfers'
import { hasModal } from '../../model/command-input'
import { shellOf } from '../../model/paste-paths'
import {
  dropHint,
  pastePathsEvent,
  planDrop,
  remoteDropMessage,
  systemDragEvent,
  type DropContext,
  type DropPlan,
  type DropZone,
  type FileDrag,
  type FileDropSource,
} from '../../model/os-drop'

/** The copy that waits for the answer to its question. */
type CopyPlan = Extract<DropPlan, { kind: 'copy' }>

interface FileDropProps {
  source: FileDropSource
  transfers?: RemoteTransfers
  context: DropContext
  /**
   * Opens files of the open worktrees, in the group of the editor area that
   * holds `at`, the element under the drop.
   */
  onOpenFiles: (
    files: { worktree: string; path: string }[],
    at: Element,
  ) => void
  /** Opens a folder in the window, as Open folder does. */
  onOpenFolder?: (folder: string) => void
  /** Adds a folder to the workspace, or opens it with no workspace. */
  onAddFolder?: (folder: string) => Promise<void>
  /** Reads the Explorer again after a copy into a worktree. */
  onCopied: (worktree: string) => void
  /** Shows the result of a drop in the status bar, or nothing. */
  onNotice: (notice: Notice | undefined) => void
}

/** The zone under a point of the page, and the element of its highlight. */
function zoneAt(
  x: number,
  y: number,
): { zone: DropZone; element: Element; target: Element } | undefined {
  const target = document.elementFromPoint(x, y)
  const element = target?.closest<HTMLElement>('[data-drop-zone]')
  if (!target || !element) return
  const kind = element.dataset.dropZone
  if (kind === 'terminal')
    return {
      zone: { kind, shell: shellOf(element.dataset.shell) },
      element,
      target,
    }
  if (kind === 'editor') return { zone: { kind }, element, target }
  if (kind !== 'explorer') return
  const row = target.closest<HTMLElement>('[role="treeitem"][data-node-id]')
  const place =
    row &&
    placeOf({
      id: row.dataset.nodeId ?? '',
      hidden: row.dataset.hiddenWorktree === 'true',
      kind: row.dataset.nodeKind as TreeNode['kind'],
    })
  return row && place
    ? {
        zone: {
          kind: 'explorer',
          folder: { worktree: place.worktree, path: folderOf(place) },
        },
        element: row,
        target,
      }
    : { zone: { kind: 'explorer' }, element, target }
}

/** The name of the last part of a path of this computer. */
const nameOf = (path: string) => absoluteName(displayPath(path))

/**
 * The drops of files and folders from the system on the window
 * (`docs/architecture/workbench.md`, "Drops from the system"): a highlight
 * on the zone under the pointer, which never moves the layout, the action of
 * the drop, and the question before a copy into a worktree.
 */
export function FileDrop({
  source,
  transfers,
  context,
  onOpenFiles,
  onOpenFolder,
  onAddFolder,
  onCopied,
  onNotice,
}: FileDropProps) {
  const [hover, setHover] = useState<{
    rect: DOMRect
    label: string
    row: boolean
  }>()
  const [asked, setAsked] = useState<CopyPlan>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const alert = useId()

  const notify = (message: string, action?: Notice['action']) =>
    onNotice({
      source: 'Files',
      message,
      level: 'action',
      action,
      dismiss: () => onNotice(undefined),
    })

  async function act(
    plan: DropPlan | undefined,
    found: { element: Element; target: Element },
  ) {
    switch (plan?.kind) {
      case undefined:
        return
      case 'refuse':
        return notify(plan.message)
      case 'paste':
        found.element.dispatchEvent(
          new CustomEvent(pastePathsEvent, { detail: plan.text }),
        )
        return
      case 'copy':
        setError(undefined)
        return setAsked(plan)
      case 'add-folders':
        for (const folder of plan.folders) await onAddFolder?.(folder)
        return
      case 'open-folder':
        return onOpenFolder?.(plan.folder)
      case 'open-files': {
        if (plan.files.length) onOpenFiles(plan.files, found.target)
        const [outside] = plan.outside
        if (outside === undefined) return
        const folder = absoluteParent(outside)
        notify(
          plan.outside.length === 1
            ? `${nameOf(outside)} is not in a folder of this workspace.`
            : `${counted(plan.outside.length, 'file')} are not in a folder of this workspace.`,
          onAddFolder && {
            label: 'Add folder',
            run: () => {
              onNotice(undefined)
              void onAddFolder(folder)
            },
          },
        )
      }
    }
  }

  const onDrag = useEffectEvent((drag: FileDrag) => {
    window.dispatchEvent(new Event(systemDragEvent))
    // A modal dialog, such as the question before a copy, takes no drop.
    if (drag.type === 'leave' || hasModal()) return setHover(undefined)
    const found = zoneAt(drag.x, drag.y)
    if (drag.type !== 'drop' && drag.type !== 'transfer') {
      const label = found && dropHint(found.zone, context)
      return setHover(
        found && label
          ? {
              rect: found.element.getBoundingClientRect(),
              label,
              row: found.element.matches('[role="treeitem"]'),
            }
          : undefined,
      )
    }
    setHover(undefined)
    if (drag.type === 'transfer') {
      if (!transfers || context.local) return
      if (found?.zone.kind !== 'explorer' || !found.zone.folder)
        return notify(remoteDropMessage)
      if (transfers.uploadReason) return notify(transfers.uploadReason)
      return transfers.run({
        kind: 'drop',
        token: drag.token,
        destination: found.zone.folder,
      })
    }
    if (!found || !drag.paths.length) return
    if (!context.local) return notify(remoteDropMessage)
    const forCopy = found.zone.kind === 'explorer' && !!found.zone.folder
    source.inspect(drag.paths, forCopy).then(
      (list) => act(planDrop(found.zone, list, context), found),
      (thrown: unknown) => notify(errorText(thrown)),
    )
  })
  const remote = transfers !== undefined
  useEffect(() => source.watch(onDrag, remote), [source, remote])

  const close = () => {
    setError(undefined)
    setAsked(undefined)
  }
  const finish = (copy: boolean) => {
    if (!asked || pending) return
    const { sources, worktree, folder } = asked
    setPending(true)
    source
      .finishCopy(sources, copy ? { worktree, path: folder } : null)
      .then(
        () => {
          if (copy) onCopied(worktree)
          close()
        },
        (thrown: unknown) => {
          if (copy) setError(errorText(thrown))
          else {
            close()
            notify(errorText(thrown))
          }
        },
      )
      .finally(() => setPending(false))
  }
  const names = asked?.sources.map(nameOf) ?? []
  return (
    <>
      {hover && (
        <div
          aria-hidden
          className={cn(
            'pointer-events-none fixed z-50',
            hover.row
              ? 'ring-2 ring-indicator ring-inset'
              : 'border-2 border-indicator bg-selection/20',
          )}
          style={{
            left: hover.rect.left,
            top: hover.rect.top,
            width: hover.rect.width,
            height: hover.rect.height,
          }}
        >
          <span
            className={cn(
              'absolute rounded-full bg-primary px-3 py-1 text-xs whitespace-nowrap text-primary-foreground shadow-md',
              hover.row
                ? 'top-full left-2 mt-1'
                : 'top-3 left-1/2 -translate-x-1/2',
            )}
          >
            {hover.label}
          </span>
        </div>
      )}
      <Dialog
        open={asked !== undefined}
        onOpenChange={(next) => {
          if (!next) finish(false)
        }}
      >
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>
              Copy {counted(names.length, 'item')} into {asked?.name}?
            </DialogTitle>
            <DialogDescription>
              {names.join(', ')}. The copy never replaces a file or folder of
              the same name.
            </DialogDescription>
          </DialogHeader>
          {error && (
            <p id={alert} role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={() => finish(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={pending}
              aria-describedby={error ? alert : undefined}
              onClick={() => finish(true)}
            >
              Copy
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
