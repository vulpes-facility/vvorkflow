import { ArrowUp, Folder, FolderSymlink, RefreshCw } from 'lucide-react'
import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import type { BrowseFolder, FolderListing, PickedFolder } from '@/shared/api'
import { cn, errorText, type Platform } from '@/shared/lib'
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
  Input,
} from '@/shared/ui'
import { shortcutKey, typeAheadKey } from '../../model/shortcuts'
import type { FolderSource } from '../../model/workspace-list'

interface FolderPickerProps {
  engine: string
  source: FolderSource
  offline?: boolean
  platform: Platform
  onOpen: (path: string, picked: PickedFolder) => Promise<boolean>
  onClose: () => void
  onCreate?: () => void
  onError: (error: unknown) => void
}

type Row = FolderListing['folders'][number]

/** The engine supplies every path, including those of Up and of each row. */
export function FolderPicker({
  engine,
  source,
  offline,
  platform,
  onOpen,
  onClose,
  onCreate,
  onError,
}: FolderPickerProps) {
  const [listing, setListing] = useState<FolderListing>()
  const [path, setPath] = useState(source.initialPath ?? '')
  const [selected, setSelected] = useState<Row>()
  const [loading, setLoading] = useState(true)
  const [opening, setOpening] = useState(false)
  const [failure, setFailure] = useState<string>()
  const sequence = useRef(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const prefix = useRef({ text: '', time: 0 })
  const id = useId()
  const rows = offline ? [] : (listing?.folders ?? [])
  const index = selected ? rows.indexOf(selected) : -1
  const dirty = !selected && path !== listing?.path
  const warning = !offline && listing?.sharesOnOpen && !dirty
  const busy = loading || opening || !!offline

  function failed(error: unknown) {
    setListing(undefined)
    setSelected(undefined)
    setFailure(errorText(error))
    onError(error)
    input.current?.focus()
  }

  async function submit(folder: FolderListing) {
    if (!folder.canOpen || !folder.folderVersion) return
    setOpening(true)
    try {
      if (
        await onOpen(folder.key, {
          version: folder.folderVersion,
          approve: folder.sharesOnOpen,
        })
      )
        onClose()
    } catch (error) {
      failed(error)
    }
    setOpening(false)
  }

  // Only the last read of this opening can navigate or proceed to OK.
  async function read(request?: BrowseFolder, intent: 'go' | 'pick' = 'go') {
    const ticket = ++sequence.current
    setLoading(true)
    setFailure(undefined)
    const load = request ? () => source.browse(request) : source.start
    let next: FolderListing
    try {
      next = await load()
    } catch (error) {
      if (ticket !== sequence.current) return
      setLoading(false)
      failed(error)
      return
    }
    if (ticket !== sequence.current) return
    setLoading(false)
    // A link can lead to a different path or start a new share. Show
    // that target and its warning for confirmation before any open.
    if (
      intent === 'pick' &&
      next.path === path &&
      (!next.sharesOnOpen || warning) &&
      next.canOpen
    ) {
      await submit(next)
      return
    }
    setListing(next)
    setPath(next.path)
    setSelected(undefined)
    prefix.current.text = ''
    if (list.current) list.current.scrollTop = 0
  }

  const start = useEffectEvent(
    () => void read(path && path !== source.initialPath ? { path } : undefined),
  )
  const cancelRead = useEffectEvent(() => {
    sequence.current++
  })
  useEffect(() => {
    if (offline) return
    // A mount that React immediately discards needs no engine request.
    let active = true
    queueMicrotask(() => {
      if (active) start()
    })
    return () => {
      active = false
      cancelRead()
    }
  }, [source, offline])

  function close() {
    if (opening) return
    sequence.current++
    onClose()
  }

  function choose(row: Row) {
    if (busy) return
    setSelected(row)
    setPath(row.path)
    list.current?.focus()
    document
      .getElementById(id + rows.indexOf(row))
      ?.scrollIntoView({ block: 'nearest' })
  }

  function descend(row: Row) {
    if (!busy && listing) void read({ path: listing.path, child: row.name })
  }

  function navigate(event: ReactKeyboardEvent) {
    if (busy || !rows.length) return
    const text = typeAheadKey(event.nativeEvent, platform)
    if (text) {
      const last = prefix.current
      last.text =
        (event.timeStamp - last.time < 600 ? last.text : '') +
        text.toLowerCase()
      last.time = event.timeStamp
      const match = rows.find((row) =>
        row.name.toLowerCase().startsWith(last.text),
      )
      event.preventDefault()
      if (match) choose(match)
      return
    }
    const key = shortcutKey(event.nativeEvent, platform)
    if (!key || event.metaKey || event.ctrlKey || event.altKey) return
    let next = -1
    switch (key) {
      case 'Enter':
        if (selected && !event.repeat) descend(selected)
        break
      case 'Home':
        next = 0
        break
      case 'End':
        next = rows.length - 1
        break
      case 'ArrowDown':
        next = Math.min(rows.length - 1, index + 1)
        break
      case 'ArrowUp':
        next = Math.max(0, index - 1)
        break
      default:
        return
    }
    event.preventDefault()
    if (rows[next]) choose(rows[next])
  }

  function confirm() {
    if (busy || !listing) return
    if (selected)
      void read({ path: listing.path, child: selected.name }, 'pick')
    else if (!dirty) void submit(listing)
  }

  function status() {
    if (offline) return 'Connection lost.'
    if (opening) return 'Opening…'
    if (loading) return 'Loading…'
    if (failure) return failure
    if (dirty) return 'Press Enter to go to this path.'
    if (listing?.reason && !selected) return listing.reason
    if (listing?.truncated)
      return 'More folders are available. Type a path to go there.'
    if (!rows.length) return 'No subfolders.'
    return 'Enter or double-click to go into a folder.'
  }

  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        const event = details.event
        if (
          !open &&
          !(event instanceof KeyboardEvent && !shortcutKey(event, platform))
        )
          close()
      }}
    >
      <DialogContent
        showCloseButton={false}
        initialFocus={input}
        className="gap-3 sm:max-w-lg"
      >
        <DialogTitle>Open folder on {engine}</DialogTitle>
        <div className="flex min-w-0 items-center gap-2">
          <Button
            variant="outline"
            size="icon"
            aria-label="Up"
            title="Up"
            disabled={busy || !listing?.parent}
            onClick={() => void read({ path: listing?.parent })}
          >
            <ArrowUp />
          </Button>
          <Input
            ref={input}
            aria-label="Path"
            value={path}
            title={path}
            aria-describedby={id + '-status'}
            readOnly={opening || offline}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => {
              sequence.current++
              setLoading(false)
              setFailure(undefined)
              setSelected(undefined)
              setPath(event.target.value)
            }}
            onKeyDown={(event) => {
              const key = shortcutKey(event.nativeEvent, platform)
              if (key === 'Enter' && !event.repeat && !busy && path) {
                event.preventDefault()
                if (selected) descend(selected)
                else void read({ path })
              } else if (key === 'ArrowDown' && rows.length && !busy) {
                event.preventDefault()
                choose(rows[0])
              }
            }}
          />
          <Button
            variant="outline"
            size="icon"
            aria-label="Retry"
            title="Retry"
            disabled={busy}
            onClick={() => void read({ path: path || undefined })}
          >
            <RefreshCw />
          </Button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void read({})}
          >
            Projects root
          </Button>
          {onCreate && (
            <Button
              variant="ghost"
              size="sm"
              aria-label={`New workspace on ${engine}`}
              disabled={opening || offline}
              onClick={onCreate}
            >
              New workspace…
            </Button>
          )}
        </div>
        <div
          ref={list}
          role="listbox"
          tabIndex={0}
          aria-label="Subfolders"
          aria-busy={busy}
          aria-activedescendant={index < 0 ? undefined : id + index}
          className="h-56 overflow-auto rounded-md border border-border bg-background p-1 outline-none focus-visible:ring-1 focus-visible:ring-ring"
          onKeyDown={navigate}
        >
          {rows.map((row, i) => {
            const Icon = row.link ? FolderSymlink : Folder
            return (
              // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/interactive-supports-focus -- The list keeps the focus and takes the keys (aria-activedescendant).
              <div
                role="option"
                id={id + i}
                key={row.name}
                aria-selected={row === selected}
                className={cn(
                  'flex h-row cursor-default items-center gap-2 rounded-sm px-2 select-none',
                  row === selected
                    ? 'bg-accent text-accent-foreground'
                    : 'hover:bg-hover',
                )}
                onClick={() => choose(row)}
                onDoubleClick={() => descend(row)}
              >
                <Icon aria-hidden className="size-4 shrink-0" />
                <span className="truncate" title={row.path}>
                  {row.name}
                </span>
              </div>
            )
          })}
        </div>
        <div
          id={id + '-status'}
          aria-live="polite"
          aria-atomic="true"
          className="h-20 overflow-auto text-muted-foreground sm:h-16"
        >
          <p className={failure ? 'text-destructive' : undefined}>{status()}</p>
          {warning && (
            <p className="text-foreground">
              Each paired device with Read files can see this folder and its
              files.
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={opening} onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={busy || dirty || (!selected && !listing?.canOpen)}
            onClick={confirm}
          >
            OK
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
