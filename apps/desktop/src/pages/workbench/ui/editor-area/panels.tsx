import { isMarkdown } from '@/shared/markdown'
import type { IDockviewPanelProps } from 'dockview-react'
import { useContext, useEffect, useState } from 'react'
import { JournalContext } from '../../model/workspace-journal'
import { CloseGuardContext } from '../../model/close-guard'
import { ChangesContext } from '../../model/changes'
import { looseFile, worktreeFile } from '../../model/files'
import { shortcutOf } from '../../model/shortcuts'
import { openDocumentLink, terminalFileLinks } from '../../model/file-links'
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
import { OutsideFileBar } from '../file/outside-file-bar'
import {
  AgentPorts,
  AppPorts,
  EnginePorts,
  FilePorts,
  PageActions,
  PanelState,
  SettingsPorts,
  TerminalPorts,
  WorkspacePorts,
} from '../ports'
import { Review } from '../source-control/review'
import { useRefreshPager } from '../settings/use-plugin-notices'
import { SettingsView } from '../settings/settings-view'
import { TerminalView } from '../terminal/terminal-view'
import { UntitledView } from '../file/untitled-view'
import { Welcome } from '../welcome/welcome'
import type { EditorTabParams } from './editor-tab'
import { focusContent } from './focus-tab'
import { absoluteName } from '@/shared/lib'

export function WelcomePanel() {
  const { platform } = useContext(AppPorts)
  const { error } = useContext(EnginePorts)
  const { projects, recent, addWorktree } = useContext(WorkspacePorts)
  const { others, show } = useContext(TerminalPorts)
  const { hotkeys } = useContext(PanelState)
  const actions = useContext(PageActions)
  const journal = useContext(JournalContext)
  return (
    <Welcome
      platform={platform}
      projects={projects}
      engineError={error}
      onNewProject={actions.newProject}
      onOpenFolder={actions.openFolder}
      onOpenWorkspace={actions.openWorkspace}
      workspaces={recent}
      onOpenRecentWorkspace={actions.openRecent}
      terminals={others}
      onShowTerminal={
        show &&
        ((terminal) => {
          const session = others?.find(({ id }) => id === terminal.id)
          if (session) {
            journal?.adopt(session.id)
            show(session)
          }
        })
      }
      onNewTerminal={actions.newTerminal}
      onAddWorktree={addWorktree}
      onOpenProject={actions.openProject}
      hotkeys={hotkeys}
      commandPaletteShortcut={shortcutOf('command-palette', platform, hotkeys)}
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
  const { platform, openLink } = useContext(AppPorts)
  const { sessions } = useContext(TerminalPorts)
  const state = useContext(PanelState)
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
  const { appearance, fileLinks } = state
  const session = sessions?.find(
    (candidate) => candidate.id === params.sessionId,
  )
  return session && kept ? (
    <TerminalView
      panelId={api.id}
      session={session}
      platform={platform}
      // The tab shows the title that the program sets.
      onTitleChange={(title) => api.setTitle(title)}
      onEnd={() => {
        const panel = containerApi.getPanel(api.id)
        if (panel?.api === api) guard.release(panel, 'session-ended')
      }}
      fontFamily={appearance?.terminalFontFamily ?? undefined}
      fontSize={appearance?.terminalFontSize ?? undefined}
      onZoom={(zoom) => state.onTerminalZoom?.(api.id, zoom)}
      lineHeight={appearance?.terminalLineHeight ?? undefined}
      scrollback={appearance?.terminalScrollback ?? undefined}
      cursorStyle={appearance?.terminalCursorStyle}
      screenReaderMode={state.terminalScreenReader}
      onOpenLink={openLink}
      fileLinks={
        fileLinks &&
        ((tracksMouse) => terminalFileLinks(fileLinks, session.id, tracksMouse))
      }
    />
  ) : null
}

/** A file, a diff or a review in a tab, with the word wrap of the tab. */
export function FilePanel(panel: IDockviewPanelProps<EditorTabParams>) {
  const { loose: looseFiles } = useContext(FilePorts)
  const { wordWrap, loose, path } = panel.params
  const content = (
    <TabWordWrap value={wordWrap}>
      <FileContent {...panel} />
    </TabWordWrap>
  )
  if (loose === undefined || !looseFiles || !path) return content
  return (
    <div className="flex h-full flex-col">
      <OutsideFileBar path={path} readOnly={!looseFiles.local} />
      <div className="min-h-0 flex-1">{content}</div>
    </div>
  )
}

function FileContent({
  api,
  containerApi,
  params,
}: IDockviewPanelProps<EditorTabParams>) {
  const { platform, openLink } = useContext(AppPorts)
  const {
    source: files,
    explorer,
    loose: looseFiles,
    git,
    repositories,
  } = useContext(FilePorts)
  const { home } = useContext(AgentPorts)
  const { associations, fileLinks } = useContext(PanelState)
  const guard = useContext(CloseGuardContext)
  const changes = useContext(ChangesContext)
  if (!params.path) return null
  const { path, loose } = params
  // A file outside the worktrees reads and saves only through the token of
  // its tab (docs/architecture/files.md, "Files outside the worktrees").
  if (loose !== undefined && !looseFiles) return null
  if (params.worktree === undefined && loose === undefined)
    return home && params.kind === 'file' ? (
      <InstructionFile path={path} read={home.read} platform={platform} />
    ) : null
  if (loose === undefined && !files) return null
  const { worktree } = params
  if (params.kind === 'review' && params.comparison && worktree !== undefined)
    return git ? (
      <Review
        dirty={() =>
          containerApi.panels.some(
            (p) =>
              p.params?.worktree === worktree &&
              p.params.path === path &&
              guard.has(p.id),
          )
        }
        source={git}
        tree={worktree}
        path={path}
        comparison={params.comparison}
        platform={platform}
        language={languageOf(path, associations)}
        panel={api}
      />
    ) : null
  const file =
    loose !== undefined
      ? looseFile(looseFiles!, loose, absoluteName(path))
      : worktreeFile(files!, worktree!, path, changes)
  const preview = params.kind === 'preview' && (
    <MarkdownFile
      inPlace={params.inPlace}
      panel={api}
      initial={params.viewer}
      file={file}
      path={path}
      mac={platform === 'macos'}
      near={
        worktree === undefined || !files || !explorer
          ? undefined
          : {
              worktree,
              locate: explorer.locateLinks,
              file: (other) => worktreeFile(files, worktree, other, changes),
            }
      }
      onOpenPath={
        worktree === undefined || !fileLinks
          ? undefined
          : (link) => openDocumentLink(fileLinks, { worktree, path }, link)
      }
      onOpenLink={openLink}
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
        mac={platform === 'macos'}
      />
    )
  const editor = (
    <FileView
      git={
        worktree !== undefined &&
        repositories?.some(
          (repo) =>
            repo.git && repo.worktrees.some((tree) => tree.path === worktree),
        )
          ? git
          : undefined
      }
      language={languageOf(path, associations, params.language)}
      file={file}
      worktree={worktree}
      path={path}
      unkept={loose !== undefined}
      platform={platform}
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
  const { platform } = useContext(AppPorts)
  const { onSaveUntitled } = useContext(PanelState)
  const guard = useContext(CloseGuardContext)
  if (!params.name) return null
  return (
    <TabWordWrap value={params.wordWrap}>
      <UntitledView
        name={params.name}
        initial={params.editor}
        platform={platform}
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
  const { browser } = useContext(AppPorts)
  const { appearance } = useContext(PanelState)
  if (!browser || !params.browserId)
    throw new Error(
      'BrowserPanel renders only inside WorkbenchPage with a browser',
    )
  return (
    <BrowserView
      id={params.browserId}
      url={params.url}
      source={browser}
      panel={api}
      windowZoom={appearance?.windowZoom ?? 0}
    />
  )
}

export function SettingsPanel({ api }: IDockviewPanelProps) {
  const { platform } = useContext(AppPorts)
  const engines = useContext(EnginePorts)
  const { current } = useContext(WorkspacePorts)
  const terminals = useContext(TerminalPorts)
  const agents = useContext(AgentPorts)
  const settings = useContext(SettingsPorts)
  const { serverUpdate } = useContext(PanelState)
  const actions = useContext(PageActions)
  const [visible, setVisible] = useState(api.isVisible)
  useEffect(() => {
    const subscription = api.onDidVisibilityChange(({ isVisible }) =>
      setVisible(isVisible),
    )
    return () => subscription.dispose()
  }, [api])
  useRefreshPager(visible && !!agents.home)
  if (!settings.source)
    throw new Error(
      'SettingsPanel renders only inside WorkbenchPage with settings',
    )
  return (
    <SettingsView
      panel={api.id}
      platform={platform}
      source={settings.source}
      request={actions.settingsRequest}
      harnesses={actions.harnesses}
      home={agents.home}
      notices={actions.pluginNotices}
      usage={agents.usage}
      launches={visible ? agents.launches : undefined}
      startTerminal={current ? actions.newTerminalWith : undefined}
      engines={visible ? engines.source : undefined}
      engineVersion={engines.version}
      serverUpdate={serverUpdate}
      profiles={terminals.profiles}
      defaultProfile={terminals.defaultProfile}
      terminalApps={terminals.externalApps}
      layers={settings.layers}
    />
  )
}
