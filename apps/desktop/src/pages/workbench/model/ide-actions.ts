import type { IdeEvent } from '@/shared/api'

/** The actions of agents in the workspace of the window. */
export interface AgentActionSource {
  /**
   * Calls `listener` with each action.
   *
   * @returns The end of the subscription.
   */
  subscribe: (listener: (event: IdeEvent) => void) => () => void
}

/**
 * The text of the status bar notice of an action of an agent
 * (`docs/architecture/workbench.md`, "IDE actions of agents"), such as
 * "codex opened src/main.rs" or "claude started a terminal".
 *
 * @returns The text, or none for a session that no agent launched.
 */
export function agentActionMessage(event: IdeEvent): string | undefined {
  if (event.event === 'ide.open') {
    const { agent, kind, path } = event.params
    const what = kind === 'diff' ? `the changes of ${path}` : path
    return `${agent ?? 'An agent'} opened ${what}`
  }
  const launch = event.params.launched
  if (!launch) return undefined
  const what = launch.profile === 'shell' ? 'a terminal' : launch.profile
  return `${launch.parentProgram ?? 'An agent'} started ${what}`
}
