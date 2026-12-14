import { localKey } from '../../model/command-input'
import { useEffect, useId, useRef, useState } from 'react'
import { cn, type Platform } from '@/shared/lib'
import { Dialog, DialogContent, DialogTitle, Shortcut } from '@/shared/ui'
import { matchCommands, type Command } from '../../model/commands'

interface CommandPaletteProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  commands: Command[]
  platform: Platform
}

/**
 * The command palette (`docs/architecture.md`, "Tools", "Command palette"):
 * a combobox that filters the commands of the window, with the focus in the
 * combobox and the active command as its active descendant. Enter runs the
 * active command after the palette closes.
 */
export function CommandPalette({
  open,
  onOpenChange,
  commands,
  platform,
}: CommandPaletteProps) {
  // The element that had the focus before the palette took it.
  const [before, setBefore] = useState<HTMLElement | null>(null)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="top-[12%] translate-y-0 gap-0 p-0 sm:max-w-lg"
        finalFocus={() => {
          // As Base UI does for `true`, a focus that a command moved out of
          // the palette stays there.
          const active = document.activeElement
          if (
            active instanceof HTMLElement &&
            active !== document.body &&
            active.isConnected &&
            !active.closest('[data-slot="dialog-content"][data-closed]')
          )
            return false
          return before?.isConnected ? before : true
        }}
      >
        {open && (
          <Palette
            commands={commands}
            platform={platform}
            onFocus={setBefore}
            onRun={(command) => {
              onOpenChange(false)
              // The command runs after the palette gave the focus back, so
              // that a dialog of the command keeps its own focus.
              setTimeout(command.run, 0)
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function Palette({
  commands,
  platform,
  onFocus,
  onRun,
}: {
  commands: Command[]
  platform: Platform
  /** Called with the element that had the focus before the combobox took it. */
  onFocus: (before: HTMLElement | null) => void
  onRun: (command: Command) => void
}) {
  const [text, setText] = useState('')
  const [active, setActive] = useState(0)
  const list = useId()
  const optionId = (index: number) => `${list}-${index}`
  const shown = matchCommands(commands, text)
  const current = Math.min(active, shown.length - 1)
  const input = useRef<HTMLInputElement>(null)

  // Base UI focuses a popup only at its next frame, which a busy window draws
  // late. The combobox takes the focus when it mounts, so that the keys typed
  // right after the shortcut reach it: for the update of a key press, React
  // runs this effect before the next event. Base UI then takes the combobox
  // as the element to give the focus back to, so the palette keeps the
  // element before for `finalFocus`.
  useEffect(() => {
    const active = document.activeElement
    onFocus(active instanceof HTMLElement ? active : null)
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
      <DialogTitle className="sr-only">Commands</DialogTitle>
      <input
        ref={input}
        role="combobox"
        aria-label="Command"
        aria-expanded
        aria-controls={list}
        aria-autocomplete="list"
        aria-activedescendant={current >= 0 ? optionId(current) : undefined}
        placeholder="Type a command"
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          setActive(0)
        }}
        onKeyDown={(event) => {
          if (!localKey(event.nativeEvent)) return
          const count = shown.length
          if (event.key === 'ArrowDown' && count > 0) {
            setActive((current + 1) % count)
          } else if (event.key === 'ArrowUp' && count > 0) {
            setActive((current - 1 + count) % count)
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
        aria-label="Commands"
        className="max-h-80 overflow-y-auto p-1"
      >
        {shown.map((command, index) => (
          <li
            key={command.id}
            id={optionId(index)}
            role="option"
            aria-selected={index === current}
            onPointerMove={() => setActive(index)}
            onClick={() => onRun(command)}
            className={cn(
              'flex min-h-7 cursor-default items-center gap-2 rounded-sm px-2',
              index === current && 'bg-accent text-accent-foreground',
            )}
          >
            <span className="min-w-0 flex-1 truncate">{command.name}</span>
            {command.shortcut && (
              <Shortcut keys={command.shortcut} platform={platform} />
            )}
          </li>
        ))}
      </ul>
      {shown.length === 0 && (
        <p role="status" className="px-3 pb-3 text-xs text-muted-foreground">
          No command has this name.
        </p>
      )}
    </>
  )
}
