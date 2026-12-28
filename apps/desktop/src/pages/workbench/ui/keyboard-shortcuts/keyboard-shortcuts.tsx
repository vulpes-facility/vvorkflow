import { Keyboard, Search } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import type { Platform } from '@/shared/lib'
import {
  Dialog,
  DialogContent,
  DialogTitle,
  Input,
  Shortcut,
} from '@/shared/ui'
import type { CommandEntry } from '../../model/menus'
import { shortcutGroups } from '../../model/shortcut-groups'
import { commandName } from '../../model/shortcuts'
import { counted } from '@/shared/lib'

interface Props {
  open: boolean
  /** The element that gets the focus back when the dialog closes. */
  origin?: HTMLElement
  onClose: () => void
  /**
   * The dialog closed and gave the focus back, so the owner can forget
   * `origin`. Base UI takes the element of `finalFocus` when the popup
   * unmounts, in the render of this call or before it, so a new `origin`
   * cannot change it.
   */
  onClosed?: () => void
  commands: CommandEntry[]
  platform: Platform
}

/** The same modal reference from Help and the command palette. */
export function KeyboardShortcuts({
  open,
  origin,
  onClose,
  onClosed,
  commands,
  platform,
}: Props) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <Dialog
      open={open}
      onOpenChange={(show) => {
        if (!show) onClose()
      }}
      onOpenChangeComplete={(show) => {
        if (!show) onClosed?.()
      }}
    >
      <DialogContent
        initialFocus={input}
        finalFocus={() => (origin?.isConnected ? origin : true)}
        className="h-144 grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0 sm:max-w-xl"
      >
        <Reference input={input} commands={commands} platform={platform} />
      </DialogContent>
    </Dialog>
  )
}

/** Mount a fresh filter each time the dialog opens. */
function Reference({
  input,
  commands,
  platform,
}: Pick<Props, 'commands' | 'platform'> & {
  input: React.Ref<HTMLInputElement>
}) {
  const [filter, setFilter] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const groups = shortcutGroups(platform, commands, filter)
  const count = groups.reduce((n, group) => n + group.items.length, 0)
  return (
    <>
      <div className="grid gap-3 border-b border-border px-4 pt-2 pb-3">
        <DialogTitle className="flex min-h-7 items-center gap-2 pr-8">
          <Keyboard className="size-icon text-muted-foreground" aria-hidden />
          {commandName('keyboard-shortcuts')}
        </DialogTitle>
        <div className="relative flex items-center">
          <Search
            className="pointer-events-none absolute left-2.5 size-icon-sm text-muted-foreground"
            aria-hidden
          />
          <Input
            ref={input}
            aria-label="Filter shortcuts"
            placeholder="Filter shortcuts"
            aria-controls={id}
            className="pr-20 pl-8"
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value)
              list.current?.scrollTo(0, 0)
            }}
          />
          <span
            role="status"
            className="pointer-events-none absolute right-2.5 text-xs text-muted-foreground tabular-nums"
          >
            {counted(count, 'result')}
          </span>
        </div>
      </div>
      <div
        ref={list}
        id={id}
        role="region"
        aria-label="Shortcuts and gestures"
        tabIndex={0}
        className="min-h-0 overflow-y-auto overscroll-contain outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {groups.map(({ label, items }) => (
          <section
            key={label}
            className="border-b border-border px-4 py-3 last:border-b-0"
          >
            <h3 className="mb-1 text-xs font-semibold text-muted-foreground">
              {label}
            </h3>
            <dl>
              {items.map(({ name, shortcut, spoken }) => (
                <div
                  key={name}
                  className="grid min-h-8 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-1"
                >
                  <dt>{name}</dt>
                  <dd>
                    <span className="sr-only">{spoken}</span>
                    <span aria-hidden className="flex">
                      <Shortcut keys={shortcut} platform={platform} />
                    </span>
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        {!count && (
          <p className="p-4 text-center text-muted-foreground">
            No matching shortcuts.
          </p>
        )}
      </div>
    </>
  )
}
