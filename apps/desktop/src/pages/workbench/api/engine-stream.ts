import {
  clearMailHistory,
  IdeWatch,
  listSessions,
  openStream,
  onWindowEvent,
  onWorkspaceClaims,
  pagerEngines,
  pagerRequests,
  readMail,
  readMailHistory,
  readAgentUsage,
  readAgentCatalog,
  readLaunchPolicy,
  saveLaunchPolicy,
  Recovery,
  routeStream,
  SessionHub,
  SessionList,
  unwatchWorktree,
  watchIde,
  watchWorktree,
  WorktreeWatch,
  WorkspaceWatch,
  watchWorkspace,
} from '@/shared/api'
import { createEmitter, createStore } from '@/shared/lib'
import type { UsageAgent, UsageSource } from '../model/agent-usage'
import type { MailSource, PagerSources } from '../model/mail'
import type { LaunchSource } from '../model/agent-launches'

const usageChanges = createEmitter<[agent: UsageAgent]>()

export const engineUsage: UsageSource = {
  async read(agent, options) {
    await openEngineStream()
    return readAgentUsage(agent, options?.refresh)
  },
  subscribe: usageChanges.subscribe,
}

const mailChanges = createEmitter()

/** The window stream still serves plugin notices on the active engine. */
export const pagerSources: PagerSources = {
  engines: pagerEngines,
  subscribe(changed) {
    const stop = onWindowEvent(
      'pager-changed',
      (id) => {
        if (typeof id === 'string') changed()
      },
      changed,
    )
    const claims = onWorkspaceClaims(changed)
    return () => {
      stop()
      claims()
    }
  },
  source(id) {
    return {
      ...pagerRequests(id),
      subscribe: (changed) =>
        onWindowEvent(
          'pager-changed',
          (engine) => {
            if (engine === id) changed()
          },
          changed,
        ),
    }
  },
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
  subscribe: mailChanges.subscribe,
}

const launchChanges = createEmitter()

/** The launch policy and the catalog of the engine of the window. */
export const engineLaunches: LaunchSource = {
  async read() {
    await openEngineStream()
    return readLaunchPolicy()
  },
  save: saveLaunchPolicy,
  async catalog(refresh) {
    await openEngineStream()
    return readAgentCatalog(refresh)
  },
  subscribe: launchChanges.subscribe,
}

/** The terminal sessions of the engine, on the stream of the app core. */
export const sessionHub = new SessionHub()

/**
 * The watches of the open worktrees. A watch starts after the stream, so
 * that no change of the worktree is lost.
 */
export const worktreeWatch = new WorktreeWatch({
  unwatch: unwatchWorktree,
  watch: async (worktree, registrationsOnly) => {
    await openEngineStream()
    await watchWorktree(worktree, registrationsOnly)
  },
})

export const workspaceWatch = new WorkspaceWatch(async (key) => {
  await openEngineStream()
  return watchWorkspace(key)
})

/** The terminal sessions of the engine, without the sessions that ended. */
export const sessionList = new SessionList(async () => {
  await openEngineStream()
  return listSessions()
})
sessionHub.onEnd((id) => sessionList.change(id, null))

/**
 * The actions of agents in the workspace of the window. A watch starts after
 * the stream, so that no event is lost. A terminal that an agent launched
 * joins the session list at once, as one that the user starts.
 */
export const ideWatch = new IdeWatch(async (workspace) => {
  await openEngineStream()
  await watchIde(workspace)
})
ideWatch.subscribe((event) => {
  if (event.event === 'session.created' && event.params.launched)
    sessionList.change(event.params.id, event.params)
})

// Even a reconnect that succeeds on the first probe can reach a new release.
const generation = createStore(0)
export const greeting = {
  current: generation.get,
  subscribe: generation.subscribe,
  restored: () => generation.set((last) => last + 1),
}

/**
 * The restore after the end of the connection
 * (`docs/architecture/protocol.md`, rule 14): the session list is the probe,
 * so that it shows the sessions of the engine again; then the watches, the
 * attachments of the shown terminals, the mail and the workspace come back.
 */
export const recovery = new Recovery(sessionList.refresh, [
  greeting,
  worktreeWatch,
  ideWatch,
  {
    closed: () => sessionHub.closed(),
    restored: () => sessionHub.restored(sessionList.get()),
  },
  { restored: mailChanges.emit },
  { restored: launchChanges.emit },
  { restored: workspaceWatch.changed },
])

let opened: Promise<void> | undefined

/**
 * Opens the stream of the app core once for the app: its frames and its
 * events go to the sessions and to the watches. A stream that fails to open
 * opens again at the next call.
 */
export function openEngineStream(): Promise<void> {
  opened ??= openStream(
    routeStream({
      hub: sessionHub,
      watch: worktreeWatch,
      recovery,
      ide: ideWatch,
      mailChanged: mailChanges.emit,
      launchChanged: launchChanges.emit,
      usageChanged: usageChanges.emit,
      workspaceChanged: workspaceWatch.changed,
    }),
  ).catch((error: unknown) => {
    opened = undefined
    throw error
  })
  return opened
}
