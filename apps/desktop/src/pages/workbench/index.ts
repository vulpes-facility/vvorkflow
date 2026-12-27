export { useLayout } from './model/layout'
export { Workbench } from './ui/workbench'
export { WorkbenchPage } from './ui/workbench-page'
export type { WelcomeProject, WelcomeWorkspace } from './ui/welcome/welcome'
export { parseTabs, terminalsOf } from './model/workspace-tabs'
export type { WorkspaceTabs } from './model/workspace-tabs'
export { remoteFolderSource, switchToRow } from './model/workspace-list'
export type {
  WorkspaceEntry,
  WorkspaceGroup,
  WorkspaceList,
} from './model/workspace-list'
export type { StatusItem } from './ui/status-bar/status-bar'
export type { WindowContext } from './ui/title-bar/title-bar'
export {
  entryNodeId,
  repositoryNodeId,
  uniqueRepositories,
  worktreeNodeId,
} from './model/explorer'
export type {
  ChangedItem,
  DirectoryItem,
  ExplorerRepository,
  ExplorerSource,
  GitStatus,
} from './model/explorer'
export type { GitSource } from './model/source-control'
export type {
  FileSource,
  FileText,
  LooseFileSource,
  WriteAnswer,
} from './model/files'
export type { ChangeSource } from './model/changes'
export type { Bounds, BrowserSource } from './model/browser'
export type { UpdateSource } from './model/updates'
export { applySettingsPatch } from './model/settings'
export type {
  ColorTheme,
  ExternalTerminalApp,
  Settings,
  SettingsLayer,
  SettingsPatch,
  SettingsSource,
} from './model/settings'
export type { SearchMatch, SearchOptions, SearchResult } from './model/search'
export type { UsageSource } from './model/agent-usage'
export type { AppAbout } from './model/about'
export type {
  AgentCatalog,
  AgentLaunchPolicy,
  LaunchSource,
} from './model/agent-launches'
export type {
  MailHistory,
  MailRecord,
  MailRun,
  MailSource,
  MailSnapshot,
} from './model/mail'
export type { EngineList, EngineSource, RemoteEngine } from './model/engines'
export { CodeEditor } from './ui/editor/code-editor'
export type { CodeEditorProps, EditorHandle } from './ui/editor/code-editor'
export { DiffEditor } from './ui/editor/diff-editor'
export type { DiffEditorProps } from './ui/editor/diff-editor'
export { MarkdownPreview } from '@/shared/markdown'
export type { MarkdownPreviewProps } from '@/shared/markdown'
export { MediaViewer } from './ui/media-viewer/media-viewer'
export type { MediaViewerProps } from './ui/media-viewer/media-viewer'
