import {
  Folder,
  FolderGit2,
  FolderOpen,
  GitBranchPlus,
  Layers,
  Plus,
  SquareTerminal,
  type LucideIcon,
} from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import type { Platform } from '@/shared/lib'
import { ErrorMark, LogoMark, Shortcut } from '@/shared/ui'
import { commandName, shortcutOf } from '../../model/shortcuts'

/** A folder in the projects root of the engine. */
export interface WelcomeProject {
  /** The path of the folder in the engine. */
  id: string
  name: string
  /** True for a git repository, which has its own icon. */
  git: boolean
}

/** A workspace that opened before. */
export interface WelcomeWorkspace {
  /** The key of the workspace in the engine. */
  id: string
  name: string
  /** The path of its workspace file, or of its one project. */
  detail: string
  /** True for a workspace file, which has its own icon. */
  file: boolean
}

/** A terminal session of no workspace. */
export interface WelcomeTerminal {
  id: string
  title: string
}

/** The id of the error icon of the Projects section, among the project ids. */
const ERROR_MARK = '\0error'

interface StartAction {
  label: string
  icon: LucideIcon
  shortcut?: string
  onSelect: () => void
}

interface WelcomeProps {
  hotkeys?: Record<string, string>
  platform: Platform
  projects: WelcomeProject[]
  /** The message of an engine that did not start. It shows in place of the projects. */
  engineError?: string
  onNewProject?: () => void
  onOpenFolder?: () => void
  /** Asks for a workspace file, and opens it. */
  onOpenWorkspace?: () => void
  /** The recent workspaces, in the Recent section. */
  workspaces?: WelcomeWorkspace[]
  onOpenRecentWorkspace?: (workspace: WelcomeWorkspace) => void
  /** The terminal sessions of no workspace, in the Terminals section. */
  terminals?: WelcomeTerminal[]
  /** Shows a session of the Terminals section in the current workspace. */
  onShowTerminal?: (terminal: WelcomeTerminal) => void
  /** Starts the shell of the user in a new terminal tab. */
  onNewTerminal?: () => void
  onAddWorktree?: () => void
  onOpenProject?: (project: WelcomeProject) => void
  /** The shortcut of the command palette, such as `mod+shift+p`, for the hint at the bottom. */
  commandPaletteShortcut?: string
}

/**
 * The landing tab of the editor area: the start actions, the terminal
 * sessions of no workspace, the recent workspaces, and the projects of the
 * projects root. It shows only the actions that have a handler, and no
 * section with no item. When an update removes the
 * focused project, the focus moves to the project in its place, or to the tab
 * when no project is left; when it removes the focused error icon, the focus
 * moves to the first project, or to the tab (WCAG 2.2 SC 2.4.3).
 */
export function Welcome({
  hotkeys,
  platform,
  projects,
  engineError,
  onNewProject,
  onOpenFolder,
  onOpenWorkspace,
  workspaces = [],
  onOpenRecentWorkspace,
  terminals = [],
  onShowTerminal,
  onNewTerminal,
  onAddWorktree,
  onOpenProject,
  commandPaletteShortcut,
}: WelcomeProps) {
  const actions: StartAction[] = [
    onNewProject && {
      label: commandName('new-project'),
      icon: Plus,
      shortcut: shortcutOf('new-project', platform, hotkeys),
      onSelect: onNewProject,
    },
    onOpenFolder && {
      label: commandName('open-folder'),
      icon: FolderOpen,
      shortcut: shortcutOf('open-folder', platform, hotkeys),
      onSelect: onOpenFolder,
    },
    onOpenWorkspace && {
      label: commandName('open-workspace'),
      icon: Layers,
      onSelect: onOpenWorkspace,
    },
    onNewTerminal && {
      label: commandName('new-terminal'),
      icon: SquareTerminal,
      shortcut: shortcutOf('new-terminal', platform, hotkeys),
      onSelect: onNewTerminal,
    },
    onAddWorktree && {
      label: 'Add worktree…',
      icon: GitBranchPlus,
      onSelect: onAddWorktree,
    },
  ].filter((action): action is StartAction => Boolean(action))

  const region = useRef<HTMLDivElement>(null)
  // The id of the focused project or error icon, and the ids that the last
  // update showed.
  const focusedProject = useRef<string | null>(null)
  const shown = useRef<string[]>([])
  useLayoutEffect(() => {
    const before = shown.current
    shown.current = engineError ? [] : projects.map((project) => project.id)
    const id = focusedProject.current
    // Only a focus that the update took away moves.
    if (id === null || document.activeElement !== document.body) return
    focusedProject.current = null
    const rows =
      region.current?.querySelectorAll<HTMLElement>('[data-project]') ?? []
    const index = id === ERROR_MARK ? 0 : before.indexOf(id)
    const row = rows[Math.min(index, rows.length - 1)]
    ;(row ?? region.current)?.focus()
  }, [projects, engineError])

  // A focus that moves to another element, or a click on the page, leaves the
  // Projects section. A control that goes away, or a window that loses the
  // focus, does not.
  function leave(event: React.FocusEvent<HTMLElement>) {
    const control = event.currentTarget
    if (event.relatedTarget) focusedProject.current = null
    else
      requestAnimationFrame(() => {
        if (control.isConnected && document.hasFocus())
          focusedProject.current = null
      })
  }

  return (
    // The scroll area takes the focus, so that the keyboard can scroll it.
    <div
      ref={region}
      role="region"
      aria-label="Welcome"
      tabIndex={0}
      className="@container h-full overflow-auto bg-editor outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {/* The layout follows the width of the editor area, which the side bar changes. */}
      <div className="mx-auto flex min-h-full max-w-3xl flex-col justify-center gap-10 px-6 py-10 @xl:gap-12 @xl:px-12 @xl:py-16">
        <header className="flex items-center gap-4">
          <LogoMark className="size-11 text-foreground" />
          <h1 className="text-2xl font-semibold tracking-display text-foreground">
            vvorkflow
          </h1>
        </header>

        <div className="grid grid-cols-1 gap-8 @2xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @2xl:gap-10">
          {(actions.length > 0 || terminals.length > 0) && (
            <div className="flex flex-col gap-8">
              {actions.length > 0 && (
                <section
                  aria-labelledby="welcome-start"
                  className="flex flex-col gap-2"
                >
                  <h2
                    id="welcome-start"
                    className="px-2 text-xs font-medium text-muted-foreground"
                  >
                    Start
                  </h2>
                  <ul className="flex flex-col">
                    {actions.map((action) => (
                      <li key={action.label}>
                        <button
                          type="button"
                          onClick={(event) => {
                            // WebKit does not focus a button on a pointer
                            // click. Give the dialog a focus to return to.
                            event.currentTarget.focus({ preventScroll: true })
                            action.onSelect()
                          }}
                          className="group flex min-h-8 w-full items-center gap-2.5 rounded-md px-2 py-1 text-left text-ui text-foreground outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-ring"
                        >
                          <action.icon
                            className="size-icon text-link"
                            strokeWidth={1.75}
                            aria-hidden
                          />
                          <span className="min-w-0 flex-1">{action.label}</span>
                          {action.shortcut && (
                            <Shortcut
                              keys={action.shortcut}
                              platform={platform}
                            />
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {terminals.length > 0 && (
                <ListSection id="welcome-terminals" title="Terminals">
                  {terminals.map((terminal) => (
                    <li key={terminal.id}>
                      <ItemRow
                        icon={SquareTerminal}
                        name={terminal.title}
                        onSelect={
                          onShowTerminal && (() => onShowTerminal(terminal))
                        }
                      />
                    </li>
                  ))}
                </ListSection>
              )}
            </div>
          )}

          {(workspaces.length > 0 || projects.length > 0 || engineError) && (
            <div
              className={
                actions.length > 0 || terminals.length > 0
                  ? 'flex flex-col gap-8'
                  : 'flex flex-col gap-8 @2xl:col-span-2'
              }
            >
              {workspaces.length > 0 && (
                <ListSection id="welcome-recent" title="Recent">
                  {workspaces.map((workspace) => (
                    <li key={workspace.id}>
                      <ItemRow
                        icon={workspace.file ? Layers : Folder}
                        name={workspace.name}
                        detail={workspace.detail}
                        onSelect={
                          onOpenRecentWorkspace &&
                          (() => onOpenRecentWorkspace(workspace))
                        }
                      />
                    </li>
                  ))}
                </ListSection>
              )}
              {(projects.length > 0 || engineError) && (
                <section
                  aria-labelledby="welcome-projects"
                  className="flex flex-col gap-2"
                >
                  <div className="flex items-center gap-1 px-2">
                    <h2
                      id="welcome-projects"
                      className="text-xs font-medium text-muted-foreground"
                    >
                      Projects
                    </h2>
                    {engineError && (
                      <ErrorMark
                        label="Engine error"
                        message={engineError}
                        onFocus={() => (focusedProject.current = ERROR_MARK)}
                        onBlur={leave}
                      />
                    )}
                  </div>
                  {engineError ? null : (
                    <ul className="flex flex-col">
                      {projects.map((project) => (
                        <li key={project.id}>
                          <ProjectRow
                            project={project}
                            onOpen={onOpenProject}
                            onFocus={() =>
                              (focusedProject.current = project.id)
                            }
                            onBlur={leave}
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}
            </div>
          )}
        </div>

        {commandPaletteShortcut && (
          <p className="flex items-center gap-2 px-2 text-xs text-muted-foreground">
            Show all commands
            <Shortcut keys={commandPaletteShortcut} platform={platform} />
          </p>
        )}
      </div>
    </div>
  )
}

function ProjectRow({
  project,
  onOpen,
  onFocus,
  onBlur,
}: {
  project: WelcomeProject
  onOpen?: (project: WelcomeProject) => void
  onFocus: () => void
  onBlur: (event: React.FocusEvent<HTMLElement>) => void
}) {
  const Icon = project.git ? FolderGit2 : Folder
  const content = (
    <>
      <Icon
        className="size-icon shrink-0 text-subtle-foreground"
        strokeWidth={1.75}
        aria-hidden
      />
      <span className="min-w-0 flex-1 truncate text-ui text-foreground">
        {project.name}
      </span>
      {project.git && <span className="sr-only">, git repository</span>}
    </>
  )
  const className =
    'flex min-h-8 w-full items-center gap-2.5 rounded-md px-2 py-1 text-left'
  if (!onOpen) return <div className={className}>{content}</div>
  return (
    <button
      type="button"
      data-project
      onClick={() => onOpen(project)}
      onFocus={onFocus}
      onBlur={onBlur}
      className={`${className} outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-ring`}
    >
      {content}
    </button>
  )
}

/** A titled section with a list of rows. */
function ListSection({
  id,
  title,
  children,
}: {
  id: string
  title: string
  children: React.ReactNode
}) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h2 id={id} className="px-2 text-xs font-medium text-muted-foreground">
        {title}
      </h2>
      <ul className="flex flex-col">{children}</ul>
    </section>
  )
}

/** A row with an icon, a name, and a muted detail, which runs its action. */
function ItemRow({
  icon: Icon,
  name,
  detail,
  onSelect,
}: {
  icon: LucideIcon
  name: string
  detail?: string
  onSelect?: () => void
}) {
  const content = (
    <>
      <Icon
        className="size-icon shrink-0 text-subtle-foreground"
        strokeWidth={1.75}
        aria-hidden
      />
      <span className="min-w-0 truncate text-ui text-foreground">{name}</span>
      {detail && (
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {detail}
        </span>
      )}
    </>
  )
  const className =
    'flex min-h-8 w-full items-center gap-2.5 rounded-md px-2 py-1 text-left'
  if (!onSelect) return <div className={className}>{content}</div>
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`${className} outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-ring`}
    >
      {content}
    </button>
  )
}
