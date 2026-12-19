import type {
  DockviewApi,
  DockviewPanelApi,
  IDockviewPanel,
  IDockviewPanelHeaderProps,
} from 'dockview-react'
import {
  Circle,
  Eye,
  File,
  GitCompare,
  Globe,
  Info,
  Settings,
  SquareTerminal,
  TriangleAlert,
  X,
} from 'lucide-react'
import {
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { cn } from '@/shared/lib'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  LogoMark,
} from '@/shared/ui'
import { CloseGuardContext } from '../../model/close-guard'
import { firstNotice, PanelNoticesContext } from '../../model/notices'
import type { EditorSnapshot, ViewerSnapshot } from '../../model/workspace-tabs'
import { isDocument } from '../../model/documents'
import { isMarkdown, TabActions } from '../../model/tab-actions'
import type { Reveal } from '../editor/reveal'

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
  /** The id of a browser panel, which names its page. */
  browserId?: string
  /** The address of the page of a browser panel. */
  url?: string
  /** The terminal session of a terminal panel. */
  sessionId?: string
  /** The worktree of a project file. A local user instruction has none. */
  worktree?: string
  /** The relative project path or a label from the user instruction inventory. */
  path?: string
  comparison?: string
  language?: string
  viewer?: ViewerSnapshot
  editor?: EditorSnapshot
  /** A match to select in a file panel, such as a match of the search. */
  reveal?: Reveal
}

/** A tab of the editor area: the icon, the title, and a close icon for the pointer. */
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
  const description = [unsaved && 'Unsaved changes', notice?.message]
    .filter(Boolean)
    .join('. ')
  useEffect(() => {
    const tab = trigger.current?.closest('[role="tab"]')
    if (description) tab?.setAttribute('aria-description', description)
    else tab?.removeAttribute('aria-description')
  }, [description])
  const [title, setTitle] = useState(api.title ?? '')
  useEffect(() => {
    const subscription = api.onDidTitleChange((event) => setTitle(event.title))
    return () => subscription.dispose()
  }, [api])

  return (
    <ContextMenu>
      <ContextMenuTrigger
        ref={trigger}
        className="group flex h-full min-w-0 items-center gap-2 pr-1.5 pl-3 text-ui"
        onAuxClick={(event) => {
          // The middle button closes the tab, as in browsers.
          if (event.button === 1) close()
        }}
      >
        {params.kind === 'welcome' && (
          <LogoMark className="size-icon-sm shrink-0 text-foreground" />
        )}
        {params.kind === 'file' && (
          <File
            aria-hidden
            strokeWidth={1.75}
            className="size-icon-sm shrink-0 text-subtle-foreground"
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
        <span className="truncate" title={params.path}>
          {title}
        </span>
        {/*
        The tab itself is the focusable control (role="tab"), so the close
        icon is a pointer target only. Keyboard users close the active tab
        with the close shortcut of the workbench.
      */}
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
          {notice ? (
            <NoticeIcon
              className={cn(
                'size-icon-sm group-hover/close:hidden',
                notice.tone !== 'info' && 'text-destructive',
              )}
              strokeWidth={1.75}
            />
          ) : (
            unsaved && (
              <Circle
                className="size-2.5 fill-current group-hover/close:hidden"
                strokeWidth={0}
              />
            )
          )}
          <X
            className={cn(
              'size-icon-sm',
              marked && 'hidden group-hover/close:block',
            )}
            strokeWidth={1.75}
          />
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent
        // The focus goes back to the tab, or to the tab that is active after
        // the action, because a closed or moved tab is gone. When no tab is
        // left, it goes to the activity bar.
        finalFocus={() => {
          const tab = trigger.current?.closest<HTMLElement>('[role="tab"]')
          if (tab?.isConnected) return tab
          return (
            document.querySelector<HTMLElement>(
              '.dv-active-group [role="tab"][aria-selected="true"]',
            ) ??
            document.querySelector<HTMLElement>(
              '[data-region="activity-bar"] [role="tab"][tabindex="0"]',
            )
          )
        }}
      >
        <TabMenuItems
          api={api}
          editor={containerApi}
          params={params}
          close={guard.close.bind(guard)}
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
  close,
}: {
  api: DockviewPanelApi
  editor: DockviewApi
  params: EditorTabParams
  /** Closes panels, after the question for unsaved edits. */
  close: (panels: IDockviewPanel[]) => void
}) {
  const { openChanges, openPreview } = useContext(TabActions)
  const { worktree, path } = params
  const markdown = path !== undefined && isMarkdown(path)
  const groups = editor.groups
  const index = groups.indexOf(api.group)
  const others = api.group.panels.filter((panel) => panel.api !== api)
  const next = groups[index + 1]
  const previous = groups[index - 1]
  return (
    <>
      <ContextMenuItem
        onClick={() => {
          const panel = editor.getPanel(api.id)
          if (panel) close([panel])
        }}
      >
        Close
      </ContextMenuItem>
      {others.length > 0 && (
        <ContextMenuItem onClick={() => close(others)}>
          Close others
        </ContextMenuItem>
      )}
      {(others.length > 0 || next || previous) && <ContextMenuSeparator />}
      {others.length > 0 && (
        <ContextMenuItem
          onClick={() => api.moveTo({ group: api.group, position: 'right' })}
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
      {openChanges &&
        !isDocument(path ?? '') &&
        params.kind === 'file' &&
        worktree !== undefined &&
        path && (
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
              Preview to the side
            </ContextMenuItem>
          </>
        )}
    </>
  )
}
