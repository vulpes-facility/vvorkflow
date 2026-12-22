// The actions of agents, as the engine sends them, for the stories. It never
// goes into `src/`.
import type { IdeEvent } from '../src/shared/api'
import type { AgentActionSource } from '../src/pages/workbench/model/ide-actions'
import { launchedTerminal } from './terminals'

declare global {
  interface Window {
    /** Sends the sample actions of an agent, for the tests. */
    agentActions?: SampleAgentActions
  }
}

export interface SampleAgentActions extends AgentActionSource {
  /** Codex opens `status-bar.tsx` at line 14, column 7. */
  open: () => void
  /** Codex starts Claude Code in a new terminal. */
  launch: () => void
}

const workspace = '~/code/vvorkflow.terminal-tabs'

/** A source of the actions of agents, which the tests start. */
export function sampleAgentActions(): SampleAgentActions {
  const listeners = new Set<(event: IdeEvent) => void>()
  const send = (event: IdeEvent) => {
    for (const listener of listeners) listener(event)
  }
  const actions: SampleAgentActions = {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    open: () =>
      send({
        event: 'ide.open',
        params: {
          workspace,
          worktree: workspace,
          path: 'apps/desktop/src/pages/workbench/status-bar.tsx',
          kind: 'file',
          line: 14,
          column: 7,
          agent: 'codex',
        },
      }),
    launch: () =>
      send({
        event: 'session.created',
        params: {
          id: launchedTerminal.id,
          title: launchedTerminal.title,
          folder: workspace,
          columns: 120,
          rows: 30,
          workspace,
          launched: {
            id: 'launch-1',
            parentId: 'agent-explorer',
            parentProgram: 'codex',
            profile: 'claude',
            model: 'sonnet',
            depth: 1,
            launchedMs: 0,
          },
        },
      }),
  }
  window.agentActions = actions
  return actions
}
