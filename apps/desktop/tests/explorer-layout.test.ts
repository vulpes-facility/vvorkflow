import { describe, expect, it, vi } from 'vitest'
import {
  buildTree,
  placeOf,
  repositoryNodeId,
  uniqueRepositories,
  worktreeNodeId,
  worktreeOfNode,
} from '../src/pages/workbench/model/explorer'
import {
  canOrderProjects,
  explorerLayout,
  moveBeside,
  projectsOf,
  type ExplorerPreference,
} from '../src/pages/workbench/model/explorer-layout'
import { explorerOrder } from '../src/pages/workbench/model/explorer-order'

const repo = {
  name: 'app',
  git: true,
  project: '/a',
  repositoryId: 'repo',
  worktrees: [
    { path: '/a', branch: 'same', current: true },
    { path: '/b', branch: null },
    { path: '/c', branch: 'same' },
    { path: '/0', branch: 'new' },
  ],
}
const other = {
  ...repo,
  name: 'web',
  repositoryId: 'web',
  project: '/web',
  worktrees: [{ path: '/web', branch: 'main' }],
}
const view: ExplorerPreference = {
  engine: 'local',
  workspace: '/ws',
  repository: 'repo',
  rows: [
    { path: '/c', hidden: true },
    { path: '/outside', hidden: false },
    { path: '/b', hidden: false },
    { path: '/a', hidden: true },
  ],
}
const project = repositoryNodeId(repo)
const key = worktreeNodeId
const shown = new Set([project])
const expanded = new Set([
  project,
  ...repo.worktrees.map(({ path }) => key(path)),
])

describe('worktree visibility', () => {
  it('keeps the original project key if the engine has no repository ID', () => {
    const original = { ...repo, repositoryId: null }
    const { ordered, visible } = explorerLayout(
      [original],
      [{ ...view, repository: '/a' }],
      'local',
      '/ws',
    )
    expect(ordered[0]!.worktrees[0]!.path).toBe('/c')
    expect(visible[0]!.worktrees[0]!.path).toBe('/b')
    expect(repositoryNodeId(ordered[0]!)).toBe(repositoryNodeId(original))
    expect(repositoryNodeId(visible[0]!)).toBe(repositoryNodeId(original))
  })

  it('projects authorized roots by path across duplicate branches, detached HEAD, a missing path and a new checkout', () => {
    const all = [repo, other]
    const { ordered, visible } = explorerLayout(all, [view], 'local', '/ws')
    expect(ordered[0]!.worktrees.map((tree) => tree.path)).toEqual([
      '/c',
      '/b',
      '/a',
      '/0',
    ])
    expect(visible[0]!.worktrees.map((tree) => tree.path)).toEqual(['/b', '/0'])
    expect(visible[1]).toEqual(other)
    expect(worktreeOfNode(project, ordered)).toBe('/b')
    expect(explorerLayout(all, [view], 'pc', '/ws').visible).toEqual(all)
    expect(explorerLayout(all, [view], 'local', '/other').visible).toEqual(all)
    expect(repo.worktrees.map((tree) => tree.path)).toEqual([
      '/a',
      '/b',
      '/c',
      '/0',
    ])
  })
  it('reveals hidden rows in order without children, status reads, edit targets or search roots', () => {
    const { ordered, visible } = explorerLayout([repo], [view], 'local', '/ws')
    const folders = vi.fn(() => [])
    const changes = vi.fn(() => [])
    const tree = buildTree(ordered, expanded, folders, changes, shown)
    const root = tree.nodes[0]!
    expect(root).toMatchObject({ hiddenCount: 2, showingHidden: true })
    expect(root.children?.map((node) => node.label)).toEqual([
      'same',
      'b',
      'same',
      'new',
    ])
    expect(root.children?.[0]).toMatchObject({
      hidden: true,
      expandable: false,
    })
    expect(placeOf(root.children![0]!)).toBeUndefined()
    expect(worktreeOfNode(key('/c'), ordered)).toBeUndefined()
    expect(folders.mock.calls).toEqual([
      ['/b', ''],
      ['/0', ''],
    ])
    expect(changes).not.toHaveBeenCalledWith('/c')
    expect(changes).not.toHaveBeenCalledWith('/a')
    const visibleRows = buildTree(ordered, expanded, folders, changes).nodes[0]!
      .children
    expect(visibleRows?.map((node) => node.id)).toEqual(
      visible[0]!.worktrees.map((tree) => key(tree.path)),
    )
  })
  it('leaves an all-hidden project with a restore action and no readers', () => {
    const all = {
      ...view,
      rows: repo.worktrees.map(({ path }) => ({ path, hidden: true })),
    }
    const { ordered, visible } = explorerLayout([repo], [all], 'local', '/ws')
    expect(visible).toEqual([])
    const read = vi.fn()
    const { nodes } = buildTree(ordered, expanded, read, read)
    expect(nodes).toHaveLength(1)
    expect(nodes[0]).toMatchObject({
      hiddenCount: 4,
      expandable: false,
      children: [],
    })
    expect(worktreeOfNode(project, ordered)).toBeUndefined()
    expect(read).not.toHaveBeenCalled()
  })
})

describe('order of sibling rows', () => {
  it('shares neighbors between menu and drag, keeping hidden and unrelated rows out', () => {
    const change = vi.fn()
    const { ordered } = explorerLayout([repo, other], [view], 'local', '/ws')
    const menu = explorerOrder(ordered, new Set(), undefined, change)
    expect(menu.has(project)).toBe(false)
    expect(menu.has(key('/a'))).toBe(false)
    const b = menu.get(key('/b'))!
    expect(b.previous).toBeUndefined()
    expect(b.next).toBe(key('/0'))
    b.place(key('/web'), 'after')
    b.place(key('/a'), 'before')
    expect(change).not.toHaveBeenCalled()
    b.place(b.next!, 'after')
    expect(change).toHaveBeenCalledWith(ordered[0], {
      kind: 'move',
      path: '/b',
      target: '/0',
      edge: 'after',
      neighbors: ['/b', '/0'],
    })
    const revealed = explorerOrder(ordered, shown, undefined, change)
    expect(revealed.get(key('/a'))?.previous).toBe(key('/b'))
  })
  it('orders only complete, writable, versioned workspaces and moves each grouped project with its siblings', () => {
    const workspace = {
      file: '/ws',
      version: 'v',
      projects: ['/a', '/web', '/b'],
    }
    const repositories = uniqueRepositories([
      repo,
      other,
      { ...repo, project: '/b' },
    ])
    expect(canOrderProjects(workspace, repositories, null)).toBe(true)
    expect(canOrderProjects(workspace, repositories, ['files.write'])).toBe(
      true,
    )
    expect(canOrderProjects(workspace, repositories, ['files.read'])).toBe(
      false,
    )
    expect(canOrderProjects(workspace, repositories, undefined)).toBe(false)
    expect(
      canOrderProjects({ ...workspace, version: null }, repositories, null),
    ).toBe(false)
    expect(
      canOrderProjects({ ...workspace, file: null }, repositories, null),
    ).toBe(false)
    expect(canOrderProjects(workspace, [repo, other], null)).toBe(false)
    const move = vi.fn()
    const order = explorerOrder(repositories, shown, move).get(project)!
    order.place(order.next!, 'after')
    expect(move).toHaveBeenCalledWith({
      path: '/a',
      target: '/web',
      edge: 'after',
    })
    expect(
      moveBeside(
        workspace.projects,
        move.mock.calls[0]![0],
        projectsOf(repositories[0]!),
      ),
    ).toEqual(['/web', '/a', '/b'])
  })
})
