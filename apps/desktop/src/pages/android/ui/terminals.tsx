import { useQuery } from '@tanstack/react-query'
import {
  ALargeSmall,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Eraser,
  Plus,
  RefreshCw,
  SquareTerminal,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  createSession,
  killSession,
  listSessions,
  readProjectSettings,
  terminalProfileFromSettings,
  type SessionInfo,
  type TerminalSession,
  type Workspace,
} from '@/shared/api'
import { displayPath } from '@/shared/lib'
import {
  Button,
  TerminalSurface,
  type TerminalInput,
  type TerminalSurfaceProps,
} from '@/shared/ui'
import type { Checkout } from '../api/workspace'
import { useTerminalZoom } from '../model/terminal-zoom'
import { Failure, IconAction, Note, Row, TopBar } from './controls'
import { pinchZoom } from './terminal-pinch'

declare global {
  interface Window {
    /** Touch slop in CSS pixels, from MainActivity on WebViews with document start scripts. */
    __VV_TOUCH_SLOP__?: number
  }
}

export function Terminals({
  workspace,
  trees,
  selected,
  queryKey,
  open,
  back,
  disabled,
  lock,
}: {
  workspace: Workspace
  trees: Checkout[]
  selected?: Checkout
  queryKey: string[]
  open: (info: SessionInfo) => void
  back: () => void
  disabled: boolean
  lock: (busy: boolean) => void
}) {
  const sessions = useQuery({
    queryKey,
    queryFn: async () =>
      (await listSessions()).filter(
        (session) => session.workspace === workspace.key,
      ),
    gcTime: 0,
  })
  // The chosen folder, while the workspace still has it; else the first one.
  const [chosen, setRoot] = useState(selected?.worktree)
  const root = trees.some((tree) => tree.worktree === chosen)
    ? chosen
    : trees[0]?.worktree
  const [error, setError] = useState<unknown>()
  const project = useQuery({
    queryKey: ['pc', 'files', root, 'settings'],
    queryFn: () => (root ? readProjectSettings(root) : null),
    enabled: !!root && !disabled,
    gcTime: 0,
  })
  async function create() {
    if (disabled || !root) return
    setError(undefined)
    lock(true)
    const folder = root
    await Promise.resolve()
      .then(() =>
        terminalProfileFromSettings(
          project.data?.settings.terminalProfile,
          workspace.settings.terminalProfile,
        ),
      )
      .then((profile) => createSession(80, 24, folder, profile, workspace.key))
      .then(open)
      .catch((e: unknown) => setError(e))
      .finally(() => lock(false))
  }
  return (
    <>
      <TopBar back={back} title="Terminals" detail={workspace.name}>
        <IconAction
          label="Refresh terminals"
          icon={RefreshCw}
          action={() => void sessions.refetch()}
          disabled={disabled}
        />
      </TopBar>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {sessions.isPending && <Note>Loading terminals…</Note>}
        {sessions.error && (
          <Failure
            error={sessions.error}
            retry={() => void sessions.refetch()}
          />
        )}
        {sessions.data?.length === 0 && (
          <Note>No running terminals in this workspace.</Note>
        )}
        {sessions.data?.map((info) => (
          <Row
            key={info.id}
            icon={SquareTerminal}
            title={info.title || 'Terminal'}
            detail={displayPath(info.folder)}
            disabled={disabled}
            action={() => open(info)}
          />
        ))}
        {error != null && <Failure error={error} />}
      </div>
      <div className="grid gap-3 p-4">
        {trees.length > 1 && (
          <label className="grid gap-1 text-sm text-muted-foreground">
            Terminal folder
            <select
              value={root}
              className="h-12 w-full rounded-md border border-input bg-background px-2 text-lg text-foreground"
              onChange={(e) => setRoot(e.target.value)}
            >
              {trees.map((tree) => (
                <option key={tree.worktree} value={tree.worktree}>
                  {displayPath(tree.worktree)}
                </option>
              ))}
            </select>
          </label>
        )}
        {root ? (
          <Button
            className="h-12 gap-2 text-lg"
            disabled={disabled || !sessions.isSuccess || project.isPending}
            onClick={() => void create()}
          >
            <Plus className="size-5" />
            New terminal
          </Button>
        ) : (
          <Note>Open a project on this PC before starting a terminal.</Note>
        )}
      </div>
    </>
  )
}

// Back leaves the textarea focused. WebView can show the keyboard again
// on any touch release, even without a focus call. Suppress it only after
// the IME closes. The next request to type restores the normal input mode.
const bindKeyboard: NonNullable<TerminalSurfaceProps['bindInput']> = (
  terminal,
  signal,
  send,
) => {
  const input = terminal.textarea
  window.addEventListener(
    'vvorkflow-ime-hidden',
    () => {
      if (input && document.activeElement === input) input.inputMode = 'none'
    },
    { signal },
  )
  return send
}

const keys = [
  { label: 'Esc', value: '\x1b' },
  { label: 'Tab', value: '\t' },
  { label: 'Ctrl+C', value: '\x03' },
  { label: 'Arrow left', value: '\x1b[D', icon: ArrowLeft },
  { label: 'Arrow up', value: '\x1b[A', icon: ArrowUp },
  { label: 'Arrow down', value: '\x1b[B', icon: ArrowDown },
  { label: 'Arrow right', value: '\x1b[C', icon: ArrowRight },
  { label: 'Enter', value: '\r' },
]
/**
 * A button of the bar under the terminal. A press keeps the focus in the
 * terminal, so that the soft keyboard stays open.
 */
function BarButton({
  label,
  disabled,
  onPress,
  children,
}: {
  label: string
  disabled?: boolean
  onPress: () => void
  children: ReactNode
}) {
  return (
    <Button
      variant="ghost"
      className="h-12 min-w-12 flex-1 rounded-none px-2 font-mono"
      aria-label={label}
      disabled={disabled}
      onPointerDown={(e) => e.preventDefault()}
      onClick={onPress}
    >
      {children}
    </Button>
  )
}
export function Shell({
  session,
  info,
  back,
  offline,
  confirmLink,
}: {
  session: TerminalSession
  info: SessionInfo
  back: () => void
  offline: boolean
  /** Asks before a web address of the output opens outside the app. */
  confirmLink: (url: string) => void
}) {
  const [confirm, setConfirm] = useState(false)
  const [ending, setEnding] = useState(false)
  // The title that the program of the session sets, as a terminal tab shows it.
  const [title, setTitle] = useState(info.title)
  // The keys of the toolbar go through the input of the terminal, after the
  // IME commits its syllable (docs/architecture/android.md, "Terminals and
  // recovery").
  const [input, setInput] = useState<TerminalInput>()
  const [error, setError] = useState<unknown>()
  // One font size for each terminal of this device; Text size puts its
  // controls in the place of the keys, in a bar of the same height.
  const { fontSize, zoom } = useTerminalZoom()
  const [sizing, setSizing] = useState(false)
  const pinchArea = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = pinchArea.current
    if (!element) return
    const pinch = new AbortController()
    pinchZoom(element, zoom, pinch.signal)
    return () => pinch.abort()
  }, [zoom])
  async function end() {
    if (ending || offline || !confirm) return
    setEnding(true)
    try {
      await killSession(session.id)
      back()
    } catch (e) {
      setError(e)
      setEnding(false)
    }
  }
  return (
    <>
      <TopBar
        title={title || 'Terminal'}
        detail={displayPath(info.folder)}
        back={back}
      >
        <IconAction
          label="Text size"
          icon={ALargeSmall}
          action={() => setSizing(!sizing)}
          pressed={sizing}
          keepFocus
        />
        {/* The hub keeps the rule of the desktop: only an engine that does
            not know the request clears the view alone. */}
        <IconAction
          label="Clear terminal"
          icon={Eraser}
          action={() => session.clear?.()}
          disabled={offline || confirm || !session.clear}
        />
        <IconAction
          label="End terminal"
          icon={Trash2}
          action={() => setConfirm(true)}
          disabled={offline || confirm}
        />
      </TopBar>
      {confirm && (
        <div className="grid gap-2 p-4">
          <h2 className="text-lg font-semibold">
            End this terminal on the PC?
          </h2>
          <p className="text-sm text-muted-foreground">
            Running commands will stop. Use Back to leave them running.
          </p>
          {error != null && <Failure error={error} />}
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              className="h-12"
              disabled={ending}
              onClick={() => setConfirm(false)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              className="h-12"
              disabled={offline || ending}
              onClick={() => void end()}
            >
              End terminal
            </Button>
          </div>
        </div>
      )}
      <div
        ref={pinchArea}
        className="min-h-0 flex-1 overflow-hidden bg-terminal"
      >
        <TerminalSurface
          session={session}
          fontSize={fontSize}
          readOnly={confirm}
          pauseInput={offline}
          screenReaderMode
          description="Press Back to leave this terminal running on the PC."
          onTitleChange={setTitle}
          onInput={setInput}
          bindInput={bindKeyboard}
          onOpenLink={confirmLink}
          tapSlop={window.__VV_TOUCH_SLOP__ ?? 8}
        />
      </div>
      <div
        role="group"
        aria-label={sizing ? 'Text size' : 'Terminal keys'}
        className="flex shrink-0 overflow-x-auto border-t border-hairline bg-chrome"
      >
        {sizing ? (
          <>
            <BarButton label="Zoom out" onPress={() => zoom(-1)}>
              <ZoomOut className="size-5" />
            </BarButton>
            <BarButton
              label={`Reset zoom, ${fontSize}px`}
              onPress={() => zoom(0)}
            >
              <span aria-live="polite">{fontSize}px</span>
            </BarButton>
            <BarButton label="Zoom in" onPress={() => zoom(1)}>
              <ZoomIn className="size-5" />
            </BarButton>
          </>
        ) : (
          keys.map(({ label, icon: Icon, value }) => (
            <BarButton
              key={label}
              label={label}
              disabled={offline || confirm || !input}
              onPress={() => input?.send(value)}
            >
              {Icon ? <Icon className="size-5" /> : label}
            </BarButton>
          ))
        )}
      </div>
    </>
  )
}
