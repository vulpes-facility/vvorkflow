// Sample data for the stories and the screen capture. It never goes into `src/`.
// The handlers are Storybook spies (`fn`), so that the Actions panel shows each call.
import { ArrowDownUp, GitBranch } from 'lucide-react'
import { fn } from 'storybook/test'
import type {
  StatusItem,
  WelcomeProject,
  WindowContext,
} from '../src/pages/workbench'
import type { WindowControls } from '../src/shared/api'

const longName = '0123456789abcdefabcd'.repeat(10)

export const closeTerminal = {
  titles: [],
  terminals: [longName],
  save: fn(() => Promise.resolve()),
  discard: fn(),
  cancel: fn(),
}

export const closeFile = {
  ...closeTerminal,
  titles: [`${longName}.ts`],
  terminals: [],
}

export const closeFiles = {
  ...closeFile,
  titles: [...closeFile.titles, 'README.md'],
}

export const projects: WelcomeProject[] = [
  { id: '/home/me/vvorkflow/atlas-api', name: 'atlas-api', git: true },
  { id: '/home/me/vvorkflow/field-notes', name: 'field-notes', git: false },
  { id: '/home/me/vvorkflow/harbor-web', name: 'harbor-web', git: true },
  { id: '/home/me/vvorkflow/vvorkflow', name: 'vvorkflow', git: true },
]

/** Makes each project, as the engine does for a new name. */
export const createProject = fn(
  async (_name: string, _signal: AbortSignal) => {},
)

/** Refuses each project, as the engine does for a name that the root has already. */
export const refuseProject = fn((name: string, _signal: AbortSignal) =>
  Promise.reject<void>(new Error(`${name} is in the projects root already.`)),
)

export const windowContext: WindowContext = {
  project: 'vvorkflow',
  branch: 'feat/terminal-tabs',
}

export const status: { start: StatusItem[]; end: StatusItem[] } = {
  start: [
    {
      id: 'branch',
      label: 'feat/terminal-tabs',
      icon: GitBranch,
      description: 'The branch of the active worktree',
      onClick: fn(),
    },
    {
      id: 'sync',
      label: '0↓ 2↑',
      icon: ArrowDownUp,
      description: 'Commits to pull and to push',
    },
  ],
  end: [],
}

declare global {
  interface Window {
    newWindows?: number
    quits?: number
  }
}

/** Record window requests without creating a native window in Storybook. */
export const windowControls: WindowControls = {
  newWindow: fn(async () => {
    window.newWindows = (window.newWindows ?? 0) + 1
  }),
  minimize: fn(),
  toggleMaximize: fn(),
  close: fn(),
  quit: fn(() => {
    window.quits = (window.quits ?? 0) + 1
  }),
  watchMaximized: (listener) => {
    listener(false)
    return () => {}
  },
  watchFullscreen: (listener) => {
    listener(false)
    return () => {}
  },
  guardClose: () => () => {},
}

/** Window controls of a window in full screen. */
export const fullScreenWindowControls: WindowControls = {
  ...windowControls,
  watchFullscreen: (listener) => {
    listener(true)
    return () => {}
  },
}
