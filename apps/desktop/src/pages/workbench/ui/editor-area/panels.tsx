import { isMarkdown } from '@/shared/markdown'
import type { IDockviewPanelProps } from 'dockview-react'
import { useContext, useEffect, useState } from 'react'
import { JournalContext } from '../../model/workspace-journal'
import { CloseGuardContext } from '../../model/close-guard'
import { ChangesContext } from '../../model/changes'
import { looseFile, worktreeFile } from '../../model/files'
import { shortcutOf } from '../../model/shortcuts'
import { terminalFileLinks } from '../../model/terminal-files'
import { languageOf } from '../../model/languages'
import { isDocument } from '../../model/documents'
import { DocumentFile } from '../file/document-file'
import { mediaKind } from '../../model/media'
import { InstructionFile } from '../agents/user-instructions'
import { TabWordWrap } from '../editor/use-editor-settings'
import { BrowserView } from '../browser/browser-view'
import { FileView } from '../file/file-view'
import { MarkdownFile } from '../file/markdown-file'
import { MediaFile } from '../file/media-file'
import { PageActions, PageProps } from '../page-props'
import { Review } from '../source-control/review'
import { useRefreshPager } from '../settings/use-plugin-notices'
import { SettingsView } from '../settings/settings-view'
import { TerminalView } from '../terminal/terminal-view'
import { UntitledView } from '../file/untitled-view'
import { Welcome } from '../welcome/welcome'
import type { EditorTabParams } from './editor-tab'
import { focusContent } from './focus-tab'
import { openFile } from './tabs'
import { absoluteName } from '@/shared/lib'

export function WelcomePanel() {
  const props = useContext(PageProps)
  const actions = useContext(PageActions)
  const journal = useContext(JournalContext)
  if (!props) throw new Error('WelcomePanel renders only inside WorkbenchPage')
  return (
    <Welcome
      platform={props.platform}
      projects={props.projects}
      engineError={props.engineError}
      onNewProject={actions.onNewProject}
      onOpenFolder={actions.onOpenFolder}
      onOpenWorkspace={actions.onOpenWorkspace}
      workspaces={props.recentWorkspaces}
      onOpenRecentWorkspace={actions.onOpenRecentWorkspace}
      terminals={props.otherTerminals}
      onShowTerminal={
        props.onShowTerminal &&
        ((terminal) => {
          const session = props.otherTerminals?.find(
            ({ id }) => id === terminal.id,
          )
          if (session) {
            journal?.adopt(session.id)
            props.onShowTerminal?.(session)
          }
        })
      }
      onNewTerminal={actions.onNewTerminal}
      onAddWorktree={props.onAddWorktree}
      onOpenProject={actions.onOpenProject}
      hotkeys={props.hotkeys}
      commandPaletteShortcut={shortcutOf(
        'command-palette',
        props.platform,
        props.hotkeys,
      )}
    />
  )
}

/**
 * The time after which a hidden terminal tab drops its terminal; when the tab
 * shows again, the screen comes again from the session (docs/architecture.md,
 * "Memory limits").
 */
const TERMINAL_DROP_TIME = 5 * 60 * 1000

export function TerminalPanel({
  api,
  containerApi,
  params,
}: IDockviewPanelProps<EditorTabParams>) {
  const props = useContext(PageProps)
  const guard = useContext(CloseGuardContext)
  const [kept, setKept] = useState(true)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const drop = () => {
      timer = setTimeout(() => setKept(false), TERMINAL_DROP_TIME)
    }
    if (!api.isVisible) drop()
    const visibility = api.onDidVisibilityChange(({ isVisible }) => {
      clearTimeout(timer)
      if (isVisible) setKept(true)
      else drop()
    })
    return () => {
      clearTimeout(timer)
      visibility.dispose()
    }
  }, [api])
  if (!props) throw new Error('TerminalPanel renders only inside WorkbenchPage')
  const { terminalFiles } = props
  const session = props.terminals?.find(
    (candidate) => candidate.id === params.sessionId,
  )
  return session && kept ? (
    <TerminalView
      session={session}
      platform={props.platform}
      // The tab shows the title that the program sets.
      onTitleChange={(title) => api.setTitle(title)}
      onEnd={() => {
        const panel = containerApi.getPanel(api.id)
        if (panel?.api === api) guard.release(panel, 'session-ended')
      }}
      fontFamily={props.appearance?.terminalFontFamily ?? undefined}
      fontSize={props.appearance?.terminalFontSize ?? undefined}
      onZoom={(zoom) => props.onTerminalZoom?.(api.id, zoom)}
      lineHeight={props.appearance?.terminalLineHeight ?? undefined}
      scrollback={props.appearance?.terminalScrollback ?? undefined}
      cursorStyle={props.appearance?.terminalCursorStyle}
      screenReaderMode={props.terminalScreenReader}
      onOpenLink={props.onOpenLink}
      fileLinks={
        terminalFiles &&
        ((tracksMouse) => terminalFileLinks({ ...terminalFiles, tracksMouse }))
      }
    />
  ) : null
}

/** A file, a diff or a review in a tab, with the word wrap of the tab. */
export function FilePanel(panel: IDockviewPanelProps<EditorTabParams>) {
  return (
    <TabWordWrap value={panel.params.wordWrap}>
      <FileContent {...panel} />
    </TabWordWrap>
  )
}

function FileContent({
  api,
  containerApi,
  params,
}: IDockviewPanelProps<EditorTabParams>) {
  const props = useContext(PageProps)
  const guard = useContext(CloseGuardContext)
  const changes = useContext(ChangesContext)
  if (!props) throw new Error('FilePanel renders only inside WorkbenchPage')
  if (!params.path) return null
  const { path, loose } = params
  // A file outside the worktrees reads and saves only through the token of
  // its tab (docs/architecture/files.md, "Files outside the worktrees").
  if (loose !== undefined && !props.looseFiles) return null
  if (params.worktree === undefined && loose === undefined)
    return props.agentHome && params.kind === 'file' ? (
      <InstructionFile
        path={path}
        read={props.agentHome.read}
        platform={props.platform}
      />
    ) : null
  if (loose === undefined && !props.files) return null
  const { worktree } = params
  if (params.kind === 'review' && params.comparison && worktree !== undefined)
    return props.git ? (
      <Review
        dirty={() =>
          containerApi.panels.some(
            (p) =>
              p.params?.worktree === worktree &&
              p.params.path === path &&
              guard.has(p.id),
          )
        }
        source={props.git}
        tree={worktree}
        path={path}
        comparison={params.comparison}
        platform={props.platform}
        language={languageOf(path, props.associations)}
        panel={api}
      />
    ) : null
  const files = props.files
  const file =
    loose !== undefined
      ? looseFile(props.looseFiles!, loose, absoluteName(path))
      : worktreeFile(files!, worktree!, path, changes)
  const preview = params.kind === 'preview' && (
    <MarkdownFile
      inPlace={params.inPlace}
      panel={api}
      initial={params.viewer}
      file={file}
      path={path}
      near={
        worktree === undefined || !files
          ? undefined
          : (other) => worktreeFile(files, worktree, other, changes)
      }
      onOpenFile={
        worktree === undefined
          ? undefined
          : (other) => openFile(containerApi, worktree, other)
      }
      onOpenLink={props.onOpenLink}
    />
  )
  if (preview && !params.inPlace) return preview
  if (
    params.kind === 'file' &&
    !params.editor?.draft &&
    isDocument(path) &&
    worktree !== undefined &&
    files
  )
    return (
      <DocumentFile
        onPreview={(trigger) => {
          const panel = containerApi.getPanel(api.id)
          if (panel) focusContent(panel, trigger)
        }}
        source={files}
        worktree={worktree}
        path={path}
        panel={api}
        initial={params.viewer}
      />
    )
  const kind = mediaKind(path)
  const { mediaUrl } = file
  if (kind && mediaUrl && params.kind === 'file')
    return (
      <MediaFile
        file={{ ...file, mediaUrl }}
        path={path}
        kind={kind}
        panel={api}
        mac={props.platform === 'macos'}
      />
    )
  const editor = (
    <FileView
      git={
        worktree !== undefined &&
        props.repositories?.some(
          (repo) =>
            repo.git && repo.worktrees.some((tree) => tree.path === worktree),
        )
          ? props.git
          : undefined
      }
      language={languageOf(path, props.associations, params.language)}
      file={file}
      worktree={worktree}
      path={path}
      unkept={loose !== undefined}
      platform={props.platform}
      panel={api}
      guard={guard}
      initial={params.editor}
      reveal={params.reveal}
      diff={params.kind === 'diff'}
    />
  )
  // Keep the same CodeMirror view, including its selection and undo history.
  if (!isMarkdown(path) || params.kind === 'diff') return editor
  return (
    <>
      <div hidden={!!preview} className="h-full">
        {editor}
      </div>
      {preview}
    </>
  )
}

/** An untitled tab, with the word wrap of the tab. */
export function UntitledPanel({
  api,
  params,
}: IDockviewPanelProps<EditorTabParams>) {
  const props = useContext(PageProps)
  const guard = useContext(CloseGuardContext)
  if (!props) throw new Error('UntitledPanel renders only inside WorkbenchPage')
  const { onSaveUntitled } = props
  if (!params.name) return null
  return (
    <TabWordWrap value={params.wordWrap}>
      <UntitledView
        name={params.name}
        initial={params.editor}
        platform={props.platform}
        panel={api}
        guard={guard}
        onSave={
          onSaveUntitled &&
          ((text, closing) => onSaveUntitled(api.id, text, closing))
        }
      />
    </TabWordWrap>
  )
}

export function BrowserPanel({
  api,
  params,
}: IDockviewPanelProps<EditorTabParams>) {
  const props = useContext(PageProps)
  if (!props?.browser || !params.browserId)
    throw new Error(
      'BrowserPanel renders only inside WorkbenchPage with a browser',
    )
  return (
    <BrowserView
      id={params.browserId}
      url={params.url}
      source={props.browser}
      panel={api}
      windowZoom={props.appearance?.windowZoom ?? 0}
    />
  )
}

export function SettingsPanel({ api }: IDockviewPanelProps) {
  const props = useContext(PageProps)
  const actions = useContext(PageActions)
  const [visible, setVisible] = useState(api.isVisible)
  useEffect(() => {
    const subscription = api.onDidVisibilityChange(({ isVisible }) =>
      setVisible(isVisible),
    )
    return () => subscription.dispose()
  }, [api])
  useRefreshPager(visible && !!props?.agentHome)
  if (!props?.settings)
    throw new Error(
      'SettingsPanel renders only inside WorkbenchPage with settings',
    )
  return (
    <SettingsView
      panel={api.id}
      platform={props.platform}
      source={props.settings}
      request={actions.settingsRequest}
      harnesses={actions.harnesses}
      home={props.agentHome}
      notices={actions.pluginNotices}
      usage={props.agentUsage}
      launches={visible ? props.agentLaunches : undefined}
      startTerminal={props.workspace ? actions.onNewTerminalWith : undefined}
      engines={visible ? props.engines : undefined}
      engineVersion={props.engineVersion}
      serverUpdate={props.serverUpdate}
      profiles={props.terminalProfiles}
      defaultProfile={props.defaultTerminalProfile}
      terminalApps={props.externalTerminals}
      layers={props.settingsLayers}
    />
  )
}
