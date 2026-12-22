import { displayPath, childPath } from '../../model/display-path'
import { Check, ChevronDown } from 'lucide-react'
import { keepPreviousData, useQueries } from '@tanstack/react-query'
import { bestFiles } from '../../model/quick-open'
import type { ExplorerSource } from '../../model/explorer'
import { localKey } from '../../model/command-input'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { cn, type Platform } from '@/shared/lib'
import {
  Button,
  Dialog,
  focusOrigin,
  DialogContent,
  DialogTitle,
  Shortcut,
} from '@/shared/ui'
import {
  matchChoices,
  matchCommands,
  type Choice,
  type Command,
} from '../../model/commands'

interface FilePicker {
  source: string
  worktrees: string[]
  list: NonNullable<ExplorerSource['searchFiles']>
  open: (worktree: string, path: string) => void
}

interface Choices {
  label: string
  value: string
  options: Choice[]
  choose: (id: string) => void
}

export type PaletteSource =
  | { commands: Command[]; platform: Platform }
  | { files: FilePicker }
  | { choices: Choices }

interface CommandPaletteProps {
  source?: PaletteSource
  onClose: () => void
}

/** The standard trigger for a single choice in a view or a form. */
export function ChoiceButton({
  id,
  describedBy,
  className,
  ...choices
}: Choices & {
  id?: string
  describedBy?: string
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const name =
    choices.options.find((option) => option.id === choices.value)?.name ??
    choices.value
  return (
    <>
      <Button
        id={id}
        type="button"
        variant="outline"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={choices.label + ' ' + name}
        aria-describedby={describedBy}
        className={cn(
          'min-w-0 justify-between bg-editor text-ui font-normal',
          className,
        )}
        onClick={() => setOpen(true)}
      >
        <span className="truncate" title={name}>
          {name}
        </span>
        <ChevronDown aria-hidden />
      </Button>
      <CommandPalette
        source={open ? { choices } : undefined}
        onClose={() => setOpen(false)}
      />
    </>
  )
}

/**
 * The command palette (`docs/architecture.md`, "Tools", "Command palette"):
 * a combobox that filters the commands of the window, with the focus in the
 * combobox and the active command as its active descendant. Enter runs the
 * active command after the palette closes.
 */
export function CommandPalette({ source, onClose }: CommandPaletteProps) {
  // The element that had the focus before the palette took it.
  const before = useRef<HTMLElement | null>(null)
  const remember = useCallback((element: HTMLElement) => {
    before.current = element
  }, [])
  return (
    <Dialog
      open={!!source}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="top-[12%] translate-y-0 gap-0 p-0 sm:max-w-lg"
        onFocus={(event) => {
          // Base UI can refocus the popup one frame after the previous
          // combobox unmounts. The new combobox owns the keyboard.
          if (event.target === event.currentTarget)
            event.currentTarget
              .querySelector<HTMLInputElement>('[role="combobox"]')
              ?.focus()
        }}
        finalFocus={() => {
          // As Base UI does for `true`, a focus that a command moved out of
          // the palette stays there.
          const target = before.current
          before.current = null
          const active = document.activeElement
          if (
            active instanceof HTMLElement &&
            active !== document.body &&
            active.isConnected &&
            !active.closest('[data-slot="dialog-content"][data-closed]')
          )
            return false
          return target?.isConnected ? target : true
        }}
      >
        {source && (
          <Palette
            key={
              'choices' in source
                ? source.choices.label
                : 'files' in source
                  ? 'files'
                  : 'commands'
            }
            source={source}
            onFocus={remember}
            onRun={(command) => {
              onClose()
              // Dispatch a window command after React closes this dialog.
              // The command can open the palette again with a list of choices.
              if ('commands' in source) setTimeout(command.run, 0)
              else command.run()
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

/** The pause in the typing, in milliseconds, before Quick Open asks the engine. */
const QUICK_OPEN_PAUSE = 50

function Palette({
  source,
  onFocus,
  onRun,
}: {
  source: PaletteSource
  onFocus: (before: HTMLElement) => void
  onRun: (command: Command) => void
}) {
  const [text, setText] = useState('')
  const files = 'files' in source ? source.files : undefined
  const choices = 'choices' in source ? source.choices : undefined
  const [active, setActive] = useState(() =>
    choices
      ? Math.max(
          0,
          choices.options.findIndex((option) => option.id === choices.value),
        )
      : 0,
  )
  const list = useId()
  const optionId = (index: number) => `${list}-${index}`
  // The engine ranks the files for each text, which waits for a pause in
  // the typing, so that fast typing does not list the worktree for each key.
  // The list of the text before stays until the new one comes.
  const [asked, setAsked] = useState(text)
  useEffect(() => {
    if (!files) return
    const timer = setTimeout(() => setAsked(text), QUICK_OPEN_PAUSE)
    return () => clearTimeout(timer)
  }, [files, text])
  const lists = useQueries({
    queries: (files?.worktrees ?? []).map((worktree) => ({
      queryKey: ['quick-open', files?.source, worktree, asked],
      queryFn: async () => ({
        worktree,
        ...(await files!.list(worktree, asked)),
      }),
      gcTime: 0,
      retry: false,
      refetchOnWindowFocus: false,
      placeholderData: keepPreviousData,
    })),
  })
  const notice = lists.some((item) => item.isPending)
    ? 'Finding files…'
    : (lists.find((item) => item.error)?.error?.message ?? '')
  const shown: (Command & { detail?: string })[] =
    'files' in source
      ? bestFiles(lists.flatMap((item) => (item.data ? [item.data] : []))).map(
          ({ worktree, path }) => ({
            id: worktree + '\0' + path,
            name: path.split('/').at(-1)!,
            detail: displayPath(
              childPath(
                source.files.worktrees.length > 1 ? worktree : '',
                path.split('/').slice(0, -1).join('/'),
              ),
            ),
            run: () => source.files.open(worktree, path),
          }),
        )
      : 'choices' in source
        ? matchChoices(source.choices.options, text).map(({ id, name }) => ({
            id,
            name,
            run: () => source.choices.choose(id),
          }))
        : matchCommands(source.commands, text)
  const title = choices?.label ?? (files ? 'Quick Open' : 'Commands')
  const current = Math.min(active, shown.length - 1)
  const input = useRef<HTMLInputElement>(null)
  // The files of the text before can still show: Enter then waits for the
  // files of the text, and runs the first of them.
  const stale =
    !!files &&
    (asked !== text ||
      lists.some((item) => item.isPending || item.isPlaceholderData))
  const chosen = useRef(false)
  useEffect(() => {
    const command = shown[current]
    if (!chosen.current || stale || !command) return
    chosen.current = false
    // As after the key press, the palette closes and the file opens in one
    // update, so that the dialog gives the focus back before the editor
    // takes it.
    setTimeout(() => flushSync(() => onRun(command)))
  })

  // Base UI focuses a popup only at its next frame, which a busy window draws
  // late. The combobox takes the focus when it mounts, so that the keys typed
  // right after the shortcut reach it: for the update of a key press, React
  // runs this effect before the next event. Base UI then takes the combobox
  // as the element to give the focus back to, so the palette keeps the
  // element before for `finalFocus`.
  useEffect(() => {
    const active = focusOrigin()
    // A command can reopen this palette for a choice before the closing
    // dialog has returned focus. Keep the original control across that step.
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      !active.closest('[data-slot="dialog-content"]')
    )
      onFocus(active)
    input.current?.focus()
  }, [onFocus])

  useEffect(() => {
    if (current >= 0)
      document.getElementById(optionId(current))?.scrollIntoView({
        block: 'nearest',
      })
  })

  return (
    <>
      <DialogTitle className="sr-only">{title}</DialogTitle>
      <input
        ref={input}
        role="combobox"
        aria-label={choices?.label ?? (files ? 'File name or path' : 'Command')}
        aria-expanded
        aria-controls={list}
        aria-autocomplete="list"
        aria-activedescendant={current >= 0 ? optionId(current) : undefined}
        placeholder={
          choices
            ? choices.label + '…'
            : files
              ? 'Find a file by name or path'
              : 'Type a command'
        }
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          setActive(0)
          chosen.current = false
        }}
        onKeyDown={(event) => {
          // Portals still bubble to the enclosing form or Search view.
          if (event.key === 'Enter') event.stopPropagation()
          if (!localKey(event.nativeEvent)) return
          const count = shown.length
          if (event.key === 'ArrowDown' && count > 0) {
            setActive((current + 1) % count)
          } else if (event.key === 'ArrowUp' && count > 0) {
            setActive((current - 1 + count) % count)
          } else if (event.key === 'Enter' && stale) {
            chosen.current = true
          } else if (event.key === 'Enter' && shown[current]) {
            onRun(shown[current])
          } else {
            return
          }
          event.preventDefault()
        }}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        className="h-10 rounded-t-lg border-b border-hairline bg-transparent px-3 text-ui outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      />
      <ul
        role="listbox"
        id={list}
        aria-label={title}
        className="max-h-80 overflow-y-auto p-1"
      >
        {shown.map((command, index) => (
          <li
            key={command.id}
            id={optionId(index)}
            role="option"
            title={command.detail}
            aria-selected={index === current}
            aria-current={choices?.value === command.id || undefined}
            onPointerMove={() => setActive(index)}
            onClick={() => onRun(command)}
            className={cn(
              'flex min-h-7 cursor-default items-center gap-2 rounded-sm px-2',
              index === current && 'bg-accent text-accent-foreground',
            )}
          >
            <span className="min-w-0 flex-1 truncate">{command.name}</span>
            {command.detail && (
              <span dir="rtl" className="max-w-3/5 truncate text-xs opacity-80">
                <bdi>{command.detail}</bdi>
              </span>
            )}
            {choices?.value === command.id && (
              <Check className="size-4" aria-hidden />
            )}
            {command.shortcut && 'platform' in source && (
              <Shortcut keys={command.shortcut} platform={source.platform} />
            )}
          </li>
        ))}
      </ul>
      {notice && (
        <p role="status" className="px-3 pb-3 text-xs">
          {notice}
        </p>
      )}
      {!notice && shown.length === 0 && (
        <p role="status" className="px-3 pb-3 text-xs text-muted-foreground">
          {choices
            ? 'No matching options.'
            : files
              ? 'No matching files.'
              : 'No command has this name.'}
        </p>
      )}
    </>
  )
}
