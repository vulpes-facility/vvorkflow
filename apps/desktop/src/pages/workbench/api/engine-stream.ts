import {
  clearMailHistory,
  openStream,
  readMail,
  readMailHistory,
  readAgentUsage,
  routeStream,
  SessionHub,
  unwatchWorktree,
  watchWorktree,
  WorktreeWatch,
  WorkspaceWatch,
  watchWorkspace,
} from '@/shared/api'
import type { UsageAgent, UsageSource } from '../model/agent-usage'
import type { MailSource } from '../model/mail'

const usageListeners = new Set<(agent: UsageAgent) => void>()
function usageChanged(agent: UsageAgent) {
  for (const notify of usageListeners) notify(agent)
}

export const engineUsage: UsageSource = {
  async read(agent) {
    await openEngineStream()
    return readAgentUsage(agent)
  },
  subscribe(notify) {
    usageListeners.add(notify)
    return () => usageListeners.delete(notify)
  },
}

const mailListeners = new Set<() => void>()
function mailChanged() {
  for (const notify of mailListeners) notify()
}

export const engineMail: MailSource = {
  async read() {
    await openEngineStream()
    return readMail()
  },
  async history(query) {
    await openEngineStream()
    return readMailHistory(query)
  },
  clear: clearMailHistory,
  subscribe(notify) {
    mailListeners.add(notify)
    return () => mailListeners.delete(notify)
  },
}

/** The terminal sessions of the engine, on the stream of the app core. */
export const sessionHub = new SessionHub()

/**
 * The watches of the open worktrees. A watch starts after the stream, so
 * that no change of the worktree is lost.
 */
export const worktreeWatch = new WorktreeWatch({
  unwatch: unwatchWorktree,
  watch: async (worktree) => {
    await openEngineStream()
    await watchWorktree(worktree)
  },
})

export const workspaceWatch = new WorkspaceWatch(async (key) => {
  await openEngineStream()
  return watchWorkspace(key)
})

let opened: Promise<void> | undefined

/**
 * Opens the stream of the app core once for the app: its frames and its
 * events go to the sessions and to the watches. A stream that fails to open
 * opens again at the next call.
 */
export function openEngineStream(): Promise<void> {
  opened ??= openStream(
    routeStream(
      sessionHub,
      worktreeWatch,
      undefined,
      mailChanged,
      usageChanged,
      workspaceWatch.changed,
    ),
  ).catch((error: unknown) => {
    opened = undefined
    throw error
  })
  return opened
}
