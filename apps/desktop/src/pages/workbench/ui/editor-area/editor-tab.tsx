import { isMarkdown } from '@/shared/markdown'
import type {
  DockviewApi,
  DockviewPanelApi,
  IDockviewPanelHeaderProps,
} from 'dockview-react'
import {
  Circle,
  Eye,
  GitCompare,
  Globe,
  Info,
  Pin,
  PinOff,
  Settings,
  SquareTerminal,
  TriangleAlert,
  X,
} from 'lucide-react'
import {
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { FileTypeIcon } from '@/shared/file-icon'
import { cn } from '@/shared/lib'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  LogoMark,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/shared/ui'
import { CloseGuardContext, type CloseGuard } from '../../model/close-guard'
import { childPath, displayPath } from '../../model/display-path'
import { firstNotice, PanelNoticesContext } from '../../model/notices'
import type { EditorSnapshot, ViewerSnapshot } from '../../model/workspace-tabs'
import { isTextFile } from '../../model/documents'
import { TabActions, tabFile } from '../../model/tab-actions'
import { closingTabs } from '../../model/tab-order'
import { revealName } from '../../model/explorer'
import { commandName } from '../../model/shortcuts'
import { PageProps } from '../page-props'
import type { Reveal } from '../editor/reveal'
import { focusContentOnPress } from './focus-tab'
import { toggleGroupSize } from './editor-group-sizes'
import {
  canSplit,
  closeTabs,
  isPinned,
  keepTab,
  splitTab,
  togglePin,
} from './tabs'
import { JournalContext } from '../../model/workspace-journal'

/** The parameters of an editor panel that its tab reads. */
export interface EditorTabParams {
  /** The kind of the panel, which selects the icon of the tab. */
  kind?:
    | 'welcome'
    | 'terminal'
    | 'file'
    | 'diff'
    | 'review'
    | 'preview'
    | 'settings'
    | 'browser'
    | 'untitled'
  /** The name of an untitled tab, as `Untitled-1`. */
  name?: string
  /** The id of a browser panel, which names its page. */
  browserId?: string
  /** The address of the page of a browser panel. */
  url?: string
  /** The terminal session of a terminal panel. */
  sessionId?: string
  /**
   * The worktree of a project file. A local user instruction and a file
   * outside the worktrees have none.
   */
  worktree?: string
  /**
   * The relative project path, a label from the user instruction inventory,
   * or the full path of a file outside the worktrees.
   */
  path?: string
  /**
   * The token of a file outside the worktrees, which the tab keeps
   * (`docs/architecture/files.md`, "Files outside the worktrees"). The
   * workspace does not keep such a tab.
   */
  loose?: string
  comparison?: string
  language?: string
  viewer?: ViewerSnapshot
  editor?: EditorSnapshot
  /** The Markdown preview occupies the panel of its editor. */
  inPlace?: boolean
  /** A match to select in a file panel, such as a match of the search. */
  reveal?: Reveal
  /**
   * Whether the file tab is the preview tab of its group, which the next
   * preview open replaces (`openFile`).
   */
  preview?: boolean
  /** Whether the tab is pinned at the start of its group (`togglePin`). */
  pinned?: boolean
  /**
   * The word wrap of the editor of the tab (Toggle word wrap), in the place
   * of the setting; none follows the setting. The workspace does not keep it.
   */
  wordWrap?: boolean
}

/**
 * The tooltip of a tab keeps its side when it fits and else takes the other
 * one; it moves only along the tab strip, never over the tab.
 */
const tabTooltipCollision = {
  side: 'flip',
  align: 'shift',
  fallbackAxisSide: 'none',
} as const

const fileKinds = new Set<EditorTabParams['kind']>([
  'file',
  'diff',
  'preview',
  'review',
])

/**
 * The two parts of the title of a tab: the name, which an ellipsis ends in a
 * narrow tab, and the suffix of a file tab, such as ` (changes)`, which stays.
 */
function titleParts(title: string, params: EditorTabParams): [string, string] {
  const name = fileKinds.has(params.kind)
    ? params.path?.split(/[/\\]/).at(-1)
    : undefined
  return name && title.startsWith(name)
    ? [name, title.slice(name.length)]
    : [title, '']
}

/**
 * The line of the tooltip under the title: the path of a file, or the
 * address of a page. A terminal, the Settings and the Welcome tab have none.
 */
function tabDetail(params: EditorTabParams): string | undefined {
  if (params.kind === 'browser') return params.url
  if (!fileKinds.has(params.kind) || !params.path) return undefined
  return displayPath(
    params.worktree === undefined
      ? params.path
      : childPath(params.worktree, params.path),
  )
}

/**
 * The tabs that a closing tab menu gives the focus back to. That focus does
 * not open the tooltip of the tab, which the menu closed.
 */
const menuFocus = new WeakSet<Element>()

/**
 * A tab of the editor area: the icon, the title, and a close icon for the
 * pointer. A tab is as wide as its title up to `--vv-tab-max-w`, and its
 * tooltip shows the whole title and the path or the address on a hover and on
 * a keyboard focus.
 */
export function EditorTab({
  api,
  containerApi,
  params,
}: IDockviewPanelHeaderProps<EditorTabParams>) {
  const trigger = useRef<HTMLDivElement>(null)
  const guard = useContext(CloseGuardContext)
  const unsaved = useSyncExternalStore(guard.subscribe, () => guard.has(api.id))
  // A notice of the panel, such as a change on the disk, waits on its tab
  // until the tab shows it in the status bar again.
  const notices = useContext(PanelNoticesContext)
  const panelNotices = useSyncExternalStore(notices.subscribe, () =>
    notices.get(api.id),
  )
  const notice = firstNotice(panelNotices)
  const NoticeIcon = notice?.tone === 'info' ? Info : TriangleAlert
  const marked = unsaved || !!notice
  const close = () => {
    const panel = containerApi.getPanel(api.id)
    if (panel) guard.close([panel])
  }
  // Dockview names the tab with its title, so the state is its description.
  const description = [
    params.inPlace && 'Markdown preview',
    unsaved && 'Unsaved changes',
    notice?.message,
  ]
    .filter(Boolean)
    .join('. ')
  useEffect(() => {
    const tab = trigger.current?.closest('[role="tab"]')
    if (description) tab?.setAttribute('aria-description', description)
    else tab?.removeAttribute('aria-description')
  }, [description])
  useEffect(() => {
    const tab = trigger.current?.closest<HTMLElement>('[role="tab"]')
    if (!tab) return
    const bindings = new AbortController()
    focusContentOnPress(
      tab,
      () => containerApi.getPanel(api.id),
      bindings.signal,
    )
    return () => bindings.abort()
  }, [api, containerApi])
  const [title, setTitle] = useState(api.title ?? '')
  useEffect(() => {
    const subscription = api.onDidTitleChange((event) => setTitle(event.title))
    return () => subscription.dispose()
  }, [api])
  // A preview tab, which the next preview replaces, has an italic title, and
  // its name says so, as the name of a pinned tab does: dockview names the
  // tab with its title, after a change of the title too, so the name follows
  // the title here.
  const preview = params.preview === true
  const pinned = params.pinned === true
  useEffect(() => {
    const tab = trigger.current?.closest('[role="tab"]')
    if (tab && title)
      tab.setAttribute(
        'aria-label',
        preview ? `${title}, preview` : pinned ? `${title}, pinned` : title,
      )
  }, [title, preview, pinned])
  const unpin = () => {
    const panel = containerApi.getPanel(api.id)
    if (panel && isPinned(panel)) togglePin(panel)
  }
  const mark = notice ? (
    <NoticeIcon
      className={cn(
        'size-icon-sm',
        !pinned && 'group-hover/close:hidden',
        notice.tone !== 'info' && 'text-destructive',
      )}
      strokeWidth={1.75}
    />
  ) : (
    unsaved && (
      <Circle
        className={cn(
          'size-2.5 fill-current',
          !pinned && 'group-hover/close:hidden',
        )}
        strokeWidth={0}
      />
    )
  )
  // The tooltip opens on a hover after the delay of the provider, and at once
  // on a keyboard focus of the tab. The menu and a drag close it, and the
  // focus that the menu gives back is no new keyboard focus.
  const [hint, setHint] = useState(false)
  const [menu, setMenu] = useState(false)
  const hintTrigger = useId()
  useEffect(() => {
    const tab = trigger.current?.closest<HTMLElement>('[role="tab"]')
    if (!tab) return
    const bindings = new AbortController()
    const options = { signal: bindings.signal }
    tab.addEventListener(
      'focus',
      () => {
        if (!menuFocus.delete(tab) && tab.matches(':focus-visible'))
          setHint(true)
      },
      options,
    )
    tab.addEventListener(
      'blur',
      () => {
        menuFocus.delete(tab)
        setHint(false)
      },
      options,
    )
    // A drag of the tab, of pointer events (`EditorArea`).
    const drag = containerApi.onWillDragPanel(({ panel }) => {
      if (panel.id === api.id) setHint(false)
    })
    return () => {
      bindings.abort()
      drag.dispose()
    }
  }, [api, containerApi])
  // The selected tab of a group shows in its row. Dockview scrolls to it when
  // it selects it, before the tab has its width, so scroll again when the tab
  // changes its width. A width change of the row scrolls to it too
  // (`keepActiveTabsInView`); until then, a scroll of the user or of a focus
  // stays. A focus scrolls a tab into view.
  useEffect(() => {
    const tab = trigger.current?.closest<HTMLElement>('[role="tab"]')
    const row = tab?.parentElement
    if (!tab || !row) return
    const reveal = () => {
      if (tab.getAttribute('aria-selected') !== 'true') return
      const box = tab.getBoundingClientRect()
      const view = row.getBoundingClientRect()
      if (box.left < view.left)
        row.scrollLeft += Math.floor(box.left - view.left)
      else if (box.right > view.right)
        row.scrollLeft += Math.ceil(box.right - view.right)
    }
    const sizes = new ResizeObserver(reveal)
    sizes.observe(tab)
    const selection = new MutationObserver(reveal)
    selection.observe(tab, { attributeFilter: ['aria-selected'] })
    return () => {
      sizes.disconnect()
      selection.disconnect()
    }
  }, [])
  const [name, suffix] = titleParts(title, params)
  // The address of a page changes with its parameters, so read them now.
  const detail = tabDetail(containerApi.getPanel(api.id)?.params ?? params)

  return (
    <ContextMenu
      onOpenChange={(open) => {
        setMenu(open)
        if (open) setHint(false)
      }}
    >
      <ContextMenuTrigger
        ref={trigger}
        className="group flex h-full min-w-0 items-center gap-2 pr-1.5 text-ui"
        onAuxClick={(event) => {
          // The middle button closes the tab, as in browsers, and leaves a
          // pinned tab open.
          if (event.button === 1 && !pinned) close()
        }}
        onDoubleClick={(event) => {
          if (
            event.button !== 0 ||
            (event.target instanceof Element &&
              event.target.closest('[data-pointer-target]'))
          )
            return
          const panel = containerApi.getPanel(api.id)
          if (!panel) return
          if (panel.params?.preview) keepTab(panel)
          else toggleGroupSize(containerApi, panel.group)
        }}
      >
        <Tooltip
          open={hint && !menu}
          onOpenChange={setHint}
          triggerId={hintTrigger}
        >
          {/*
          The close icon is outside the trigger, so that its own tooltip
          does not meet the tooltip of the tab.
        */}
          <TooltipTrigger
            id={hintTrigger}
            render={
              <span className="flex h-full min-w-0 items-center gap-2 pl-3" />
            }
          >
            {params.kind === 'welcome' && (
              <LogoMark className="size-icon-sm shrink-0 text-foreground" />
            )}
            {params.kind === 'untitled' && (
              <FileTypeIcon
                name={`${params.name ?? ''}.txt`}
                strokeWidth={1.75}
                className="size-icon-sm"
              />
            )}
            {params.kind === 'file' && (
              <FileTypeIcon
                name={params.path?.split(/[/\\]/).at(-1) ?? ''}
                strokeWidth={1.75}
                className="size-icon-sm"
              />
            )}
            {(params.kind === 'diff' || params.kind === 'review') && (
              <GitCompare
                aria-hidden
                strokeWidth={1.75}
                className="size-icon-sm shrink-0 text-subtle-foreground"
              />
            )}
            {params.kind === 'preview' && (
              <Eye
                aria-hidden
                strokeWidth={1.75}
                className="size-icon-sm shrink-0 text-subtle-foreground"
              />
            )}
            {params.kind === 'browser' && (
              <Globe
                aria-hidden
                strokeWidth={1.75}
                className="size-icon-sm shrink-0 text-subtle-foreground"
              />
            )}
            {params.kind === 'settings' && (
              <Settings
                aria-hidden
                strokeWidth={1.75}
                className="size-icon-sm shrink-0 text-subtle-foreground"
              />
            )}
            {params.kind === 'terminal' && (
              <SquareTerminal
                aria-hidden
                strokeWidth={1.75}
                className="size-icon-sm shrink-0 text-subtle-foreground"
              />
            )}
            {/*
            The name ends with an ellipsis first. The suffix keeps its width,
            but leaves `--vv-tab-name-min-w` for the start of the name. The
            tab keeps the whole title as its name for assistive technology.
          */}
            <span className={cn('flex min-w-0', preview && 'italic')}>
              <span className="truncate">{name}</span>
              {suffix && (
                <span className="max-w-[calc(100%-var(--vv-tab-name-min-w))] shrink-0 overflow-hidden text-ellipsis whitespace-pre">
                  {suffix}
                </span>
              )}
            </span>
          </TooltipTrigger>
          {/*
            One line above the tab, toward the title bar: the title, then the
            path. It never covers the tab, nor the page of a browser tab, which
            a webview keeps over the web UI. When the line does not fit above
            the tab, it opens under the tab.
          */}
          <TooltipContent
            side="top"
            align="start"
            collisionAvoidance={tabTooltipCollision}
            className="max-w-(--available-width) items-baseline gap-2 wrap-anywhere"
          >
            <span>{title}</span>
            {preview && <span className="text-muted-foreground">Preview</span>}
            {pinned && <span className="text-muted-foreground">Pinned</span>}
            {detail && <span className="text-muted-foreground">{detail}</span>}
          </TooltipContent>
        </Tooltip>
        {/*
        The tab itself is the focusable control (role="tab"), so the close
        icon and the pin are pointer targets only. Keyboard users close the
        active tab with the close shortcut of the workbench, and unpin it with
        its menu.
      */}
        {pinned ? (
          <>
            {/* A pinned tab keeps its mark next to the pin. */}
            {mark && (
              <span
                aria-hidden
                className="flex size-6 shrink-0 items-center justify-center text-muted-foreground"
              >
                {mark}
              </span>
            )}
            <span
              aria-hidden
              data-pointer-target
              title={`Unpin ${title}`}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation()
                unpin()
              }}
              className="group/pin flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"
            >
              <Pin
                className="size-icon-sm group-hover/pin:hidden"
                strokeWidth={1.75}
              />
              <PinOff
                className="hidden size-icon-sm group-hover/pin:block"
                strokeWidth={1.75}
              />
            </span>
          </>
        ) : (
          <span
            aria-hidden
            data-pointer-target
            title={`Close ${title}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation()
              close()
            }}
            className={cn(
              'group/close flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground',
              'hover:bg-hover hover:text-foreground',
              // An unsaved tab, or a tab with a notice, always shows its mark,
              // and the close icon on hover.
              marked
                ? 'opacity-100'
                : 'opacity-0 group-hover:opacity-100 [.dv-active-tab_&]:opacity-100',
            )}
          >
            {mark}
            <X
              className={cn(
                'size-icon-sm',
                marked && 'hidden group-hover/close:block',
              )}
              strokeWidth={1.75}
            />
          </span>
        )}
      </ContextMenuTrigger>
      <ContextMenuContent
        // The focus goes back to the tab, or to the tab that is active after
        // the action, because a closed or moved tab is gone. When no tab is
        // left, it goes to the activity bar.
        finalFocus={() => {
          const tab = trigger.current?.closest<HTMLElement>('[role="tab"]')
          const target = tab?.isConnected
            ? tab
            : (document.querySelector<HTMLElement>(
                '.dv-active-group [role="tab"][aria-selected="true"]',
              ) ??
              document.querySelector<HTMLElement>(
                '[data-region="activity-bar"] [role="tab"][tabindex="0"]',
              ))
          if (target) menuFocus.add(target)
          return target
        }}
      >
        <TabMenuItems
          api={api}
          editor={containerApi}
          params={params}
          guard={guard}
        />
      </ContextMenuContent>
    </ContextMenu>
  )
}

/**
 * The actions of a tab, which are also the way to move a tab without a drag
 * (WCAG 2.2 SC 2.5.7). It reads the groups when the menu opens, and it shows
 * only the actions that apply.
 */
function TabMenuItems({
  api,
  editor,
  params,
  guard,
}: {
  api: DockviewPanelApi
  editor: DockviewApi
  params: EditorTabParams
  /** Closes panels, after the question for unsaved edits. */
  guard: CloseGuard
}) {
  const { openChanges, openPreview, copyPath, revealInExplorer, revealInOs } =
    useContext(TabActions)
  const platform = useContext(PageProps)?.platform ?? 'linux'
  const journal = useContext(JournalContext)
  const { worktree, path } = params
  const file = tabFile(params)
  const markdown = path !== undefined && isMarkdown(path)
  const groups = editor.groups
  const index = groups.indexOf(api.group)
  const panel = editor.getPanel(api.id)
  const split = !!panel && canSplit(panel)
  const next = groups[index + 1]
  const previous = groups[index - 1]
  // A batch close shows when it closes another tab than this one, which
  // Close closes.
  const closing = (scope: 'others' | 'right' | 'saved' | 'all') =>
    !!panel &&
    closingTabs(scope, api.group.panels, panel, {
      pinned: isPinned,
      saved: (other) =>
        !guard.has(other.id) && other.params?.kind !== 'terminal',
    }).some((other) => other !== panel)
  const closeScope = (scope: 'others' | 'right' | 'saved' | 'all') =>
    closing(scope) && (
      <ContextMenuItem
        onClick={() => {
          if (panel) closeTabs(scope, panel, guard)
        }}
      >
        {
          {
            others: 'Close others',
            right: 'Close to the right',
            saved: 'Close saved',
            all: 'Close all',
          }[scope]
        }
      </ContextMenuItem>
    )
  const paths =
    file &&
    (copyPath ||
      (file.worktree !== undefined && (revealInExplorer || revealInOs)))
  return (
    <>
      <ContextMenuItem
        onClick={() => {
          if (panel) togglePin(panel)
        }}
      >
        {params.pinned ? 'Unpin tab' : 'Pin tab'}
      </ContextMenuItem>
      {params.preview && (
        <ContextMenuItem
          onClick={() => {
            if (panel) keepTab(panel)
          }}
        >
          Keep open
        </ContextMenuItem>
      )}
      <ContextMenuSeparator />
      <ContextMenuItem
        onClick={() => {
          if (panel) guard.close([panel])
        }}
      >
        Close
      </ContextMenuItem>
      {closeScope('others')}
      {closeScope('right')}
      {closeScope('saved')}
      {closeScope('all')}
      {(split || next || previous) && <ContextMenuSeparator />}
      {split && (
        <ContextMenuItem
          onClick={() => {
            if (panel)
              splitTab(editor, panel, 'right', journal?.editor(panel.id))
          }}
        >
          Split right
        </ContextMenuItem>
      )}
      {next && (
        <ContextMenuItem
          onClick={() => api.moveTo({ group: next, position: 'center' })}
        >
          Move to next group
        </ContextMenuItem>
      )}
      {previous && (
        <ContextMenuItem
          onClick={() => api.moveTo({ group: previous, position: 'center' })}
        >
          Move to previous group
        </ContextMenuItem>
      )}
      {file && paths && (
        <>
          <ContextMenuSeparator />
          {copyPath && (
            <ContextMenuItem
              onClick={() => copyPath(file.worktree, file.path, false)}
            >
              {commandName('copy-path')}
            </ContextMenuItem>
          )}
          {copyPath && file.worktree !== undefined && (
            <ContextMenuItem
              onClick={() => copyPath(file.worktree, file.path, true)}
            >
              {commandName('copy-relative-path')}
            </ContextMenuItem>
          )}
          {revealInExplorer && file.worktree !== undefined && (
            <ContextMenuItem
              onClick={() => revealInExplorer(file.worktree!, file.path)}
            >
              {commandName('reveal-in-explorer')}
            </ContextMenuItem>
          )}
          {revealInOs && file.worktree !== undefined && (
            <ContextMenuItem
              onClick={() => revealInOs(file.worktree!, file.path)}
            >
              {revealName(platform)}
            </ContextMenuItem>
          )}
        </>
      )}
      {openChanges &&
        params.kind === 'file' &&
        worktree !== undefined &&
        path &&
        isTextFile(path) && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={() => openChanges(worktree, path)}>
              Open changes
            </ContextMenuItem>
          </>
        )}
      {openPreview &&
        params.kind === 'file' &&
        markdown &&
        worktree !== undefined &&
        path && (
          <>
            <ContextMenuItem onClick={() => openPreview(worktree, path)}>
              Open preview
            </ContextMenuItem>
            <ContextMenuItem onClick={() => openPreview(worktree, path, true)}>
              {commandName('markdown-split')}
            </ContextMenuItem>
          </>
        )}
    </>
  )
}
