import type { MenuItem } from '@/shared/api'
import { absoluteParent, displayPath } from '@/shared/lib'
import type { WorkspaceEntry, WorkspaceGroup } from './workspace-list'

const limit = 10

/** A workspace of Open Recent, with the id of its menu item. */
export interface RecentChoice {
  id: string
  name: string
  group: WorkspaceGroup
  entry: WorkspaceEntry
}

/** Menu ids belong to this snapshot of the list. Only the window resolves them. */
export function recentMenu(
  groups: readonly WorkspaceGroup[],
  engineName: (id: string | null) => string,
) {
  // The list is local first. Reserve two places per engine before filling
  // the remaining places in list order. With more than five engines, give
  // each a first place before any gets a second.
  const available = groups
    .filter((group) => group.entries.length)
    .slice(0, limit)
  const counts = available.map(() => 1)
  let left = limit - available.length
  for (const cap of [2, limit]) {
    for (const [i, group] of available.entries()) {
      const take = Math.min(
        left,
        Math.min(cap, group.entries.length) - counts[i]!,
      )
      counts[i] += take
      left -= take
    }
  }

  const items: MenuItem[] = []
  const choices: RecentChoice[] = []
  for (const [i, group] of available.entries()) {
    if (groups.length > 1) {
      if (items.length) items.push({ kind: 'separator' })
      items.push({
        kind: 'command',
        id: `recent-engine:${i}`,
        name: engineName(group.engine),
        enabled: false,
      })
    }
    for (const entry of group.entries.slice(0, counts[i])) {
      const id = `open-recent:${choices.length}`
      const duplicate = group.entries.some(
        (other) => other !== entry && other.name === entry.name,
      )
      const name = duplicate
        ? `${entry.name} — ${displayPath(absoluteParent(entry.path))}`
        : entry.name
      choices.push({ id, name, group, entry })
      items.push({
        kind: 'command',
        id,
        name,
        enabled: entry.window !== 'this',
      })
    }
  }
  return { items, choices }
}
