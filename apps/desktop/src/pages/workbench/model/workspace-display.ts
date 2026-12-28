import type {
  Bootstrap,
  EngineList,
  SharingState,
  WorkspaceSection,
} from '@/shared/api'
import { errorText } from '@/shared/lib'
import type { WorkspaceGroup } from './workspace-list'

type Id = string | null
type Last = Pick<Bootstrap, 'display' | 'overlays'>
type Read = (id: Id) => Promise<WorkspaceSection>

export function workspaceSources(catalog: EngineList, expanded: boolean): Id[] {
  const saved =
    catalog.remoteEnabled === false ? [] : catalog.engines.map(({ id }) => id)
  const open = catalog.openEngines ?? []
  const ids = new Set(
    expanded ? saved : open.filter((id) => saved.includes(id)),
  )
  if (catalog.current !== null) ids.add(catalog.current)
  return [null, ...Array.from(ids).sort()]
}

function group(section: WorkspaceSection): WorkspaceGroup {
  return {
    engine: section.engine,
    current: section.current,
    settings: section.settings,
    error: section.error ?? undefined,
    entries: section.workspaces.map((row) => ({
      key: row.key,
      name: row.name,
      path: row.file ?? row.key,
      file: row.file !== null,
      terminals: row.terminals,
      drafts: row.drafts ?? undefined,
      window: row.window ?? undefined,
    })),
  }
}

export function sharingDisplay(
  last?: Last,
): SharingState['workspaces'] | undefined {
  return last?.display?.entries.find((entry) => entry.value.kind === 'sharing')
    ?.value.data
}

/** One per page. The validated bootstrap supplies display values only.
 * Only a read dispatched for an open surface can resolve an action. */
export class WorkspaceDisplay {
  private readonly listeners = new Set<() => void>()
  private readonly answers = new Map<Id, Promise<WorkspaceGroup>>()
  readonly position = { scroll: 0, active: new Map<Id, string>() }
  private readonly pending = new Set<Id>()
  private readonly dirty = new Set<Id>()
  private rows = new Map<Id, WorkspaceGroup>()

  constructor(last?: Last) {
    this.seed(last)
  }

  // A delayed snapshot can fill a gap, but cannot replace a live answer
  // (even an empty list), a refusal or an explicit removal.
  seed(last?: Last) {
    if (!last?.display) return
    for (const { engine, value } of last.display.entries) {
      if (value.kind !== 'workspaces') continue
      const id = engine ?? null
      const prior = this.rows.get(id)
      if (prior && (!prior.error || prior.settings || prior.retained)) continue
      const rows: WorkspaceSection['workspaces'] = value.data
      const workspaces = rows.map((row) => {
        const overlay = last.overlays.find(
          (item) => item.engine === id && item.key === row.key,
        )
        return {
          ...row,
          window: overlay?.window ?? null,
          drafts: overlay?.drafts ?? null,
          terminals: row.terminals ?? 0,
        }
      })
      this.rows.set(id, {
        ...group({
          engine: id,
          current: false,
          settings: false,
          error: null,
          workspaces,
        }),
        error: prior?.error,
        retained: prior?.error ? true : undefined,
        refreshing: this.pending.has(id),
      })
    }
    this.changed()
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  snapshot = () => this.rows
  private changed() {
    this.rows = new Map(this.rows)
    for (const listener of this.listeners) listener()
  }

  close() {
    this.answers.clear()
    this.pending.clear()
    this.dirty.clear()
  }

  open(catalog: EngineList, expanded: boolean, read: Read) {
    this.close()
    const allowed = workspaceSources(catalog, true)
    for (const id of this.rows.keys()) {
      if (
        !allowed.includes(id) ||
        (id && catalog.remoteEnabled === false) ||
        (id && catalog.unavailableCredentials?.includes(id))
      )
        this.rows.delete(id)
    }
    this.refresh(workspaceSources(catalog, expanded), read)
  }

  // A claim or a session can change in flight. Coalesce these notifications,
  // then ask once more before allowing an action to use the result.
  invalidate(ids: Id[], read: Read) {
    for (const id of ids) if (this.pending.has(id)) this.dirty.add(id)
    this.refresh(ids, read)
  }

  refresh(ids: Id[], read: Read) {
    for (const id of ids) {
      if (this.pending.has(id)) continue
      this.pending.add(id)
      const shown = this.rows.get(id)
      if (shown) this.rows.set(id, { ...shown, refreshing: true })
      const answer = read(id)
        .then(group)
        .catch((error: unknown): WorkspaceGroup => ({
          engine: id,
          current: false,
          error: errorText(error),
          entries: [],
        }))
      this.answers.set(id, answer)
      void answer.then((next) => {
        if (this.answers.get(id) !== answer) return
        this.pending.delete(id)
        if (this.dirty.delete(id) && !next.settings) {
          this.refresh([id], read)
          return
        }
        const previous = this.rows.get(id)
        const keep =
          next.error &&
          !next.settings &&
          previous &&
          (!previous.error || previous.retained)
        this.rows.set(
          id,
          keep ? { ...next, retained: true, entries: previous.entries } : next,
        )
        this.changed()
      })
    }
    this.changed()
  }

  demand(id: Id, read: Read) {
    if (!this.answers.has(id)) this.refresh([id], read)
  }

  freshAnswer = async (id: Id): Promise<WorkspaceGroup> => {
    const answer = this.answers.get(id)
    if (!answer) throw new Error('The workspace list closed. Open it again.')
    const result = await answer
    const newer = this.answers.get(id)
    if (newer && newer !== answer) return this.freshAnswer(id)
    return result
  }

  forget(id: Id, key: string) {
    this.dirty.delete(id)
    this.answers.delete(id)
    this.pending.delete(id)
    const group = this.rows.get(id)
    if (group)
      this.rows.set(id, {
        ...group,
        entries: group.entries.filter((entry) => entry.key !== key),
      })
    this.changed()
  }
}

export function shownGroups(
  catalog: EngineList,
  rows: ReadonlyMap<Id, WorkspaceGroup>,
): WorkspaceGroup[] {
  return workspaceSources(catalog, true).map((engine) => {
    const previous =
      engine &&
      (catalog.remoteEnabled === false ||
        catalog.unavailableCredentials?.includes(engine))
        ? {
            entries: [],
            settings: true,
            error:
              catalog.remoteEnabled === false
                ? 'Remote connections are off.'
                : 'This engine needs a credential.',
          }
        : rows.get(engine)
    return {
      ...(previous ?? { entries: [], checking: true }),
      engine,
      current: engine === catalog.current,
      requiresAnswer: true,
    }
  })
}
