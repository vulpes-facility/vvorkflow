import { describe, expect, it } from 'vitest'
import {
  canTransfer,
  buildTree,
  entryNodeId,
  repositoryNodeId,
  worktreeNodeId,
  survivingRow,
  visibleRows,
  type DirectoryItem,
  type ExplorerRepository,
  type TreeNode,
} from '../src/pages/workbench/model/explorer.ts'

describe('buildTree', () => {
  const repositories: ExplorerRepository[] = [
    {
      name: 'app',
      git: true,
      worktrees: [{ path: '/code/app', branch: 'main', current: true }],
    },
  ]
  const folders: Record<string, DirectoryItem[]> = {
    '': [
      { name: 'src', kind: 'folder' },
      { name: 'empty', kind: 'folder' },
      { name: 'node_modules', kind: 'folder' },
      { name: 'README.md', kind: 'file' },
    ],
    src: [{ name: 'a.ts', kind: 'file' }],
    empty: [],
  }
  const read = (_worktree: string, path: string) => folders[path]
  const status = () => [{ path: 'src/a.ts', status: 'modified' as const }]

  it('reads only the open folders under open folders', () => {
    const { toRead } = buildTree(
      repositories,
      new Set([
        repositoryNodeId(repositories[0]),
        worktreeNodeId('/code/app'),
        entryNodeId('/code/app', 'src'),
      ]),
      () => undefined,
      status,
    )
    // The worktree is read first; its folders come after it is read.
    expect(toRead).toEqual([{ worktree: '/code/app', path: '' }])

    const next = buildTree(
      repositories,
      new Set([
        repositoryNodeId(repositories[0]),
        worktreeNodeId('/code/app'),
        entryNodeId('/code/app', 'src'),
        entryNodeId('/code/app', 'node_modules/x'),
      ]),
      (worktree, path) => (path === '' ? read(worktree, path) : undefined),
      status,
    )
    expect(next.toRead).toEqual([{ worktree: '/code/app', path: 'src' }])
  })

  it('builds the rows with their status, and an empty folder cannot open', () => {
    const { nodes } = buildTree(
      repositories,
      new Set([
        repositoryNodeId(repositories[0]),
        worktreeNodeId('/code/app'),
        entryNodeId('/code/app', 'empty'),
      ]),
      read,
      status,
    )
    const worktree = nodes[0].children![0]
    expect(worktree).toMatchObject({
      id: worktreeNodeId('/code/app'),
      label: 'main',
      status: 'modified',
      current: true,
    })
    expect(
      worktree.children!.map((node) => [
        node.label,
        node.status,
        node.expandable,
      ]),
    ).toEqual([
      ['src', 'modified', true],
      ['empty', undefined, false],
      ['node_modules', undefined, true],
      ['README.md', undefined, false],
    ])
  })
})

describe('the kind of the checkout of a worktree', () => {
  const main = { path: '/code/app', branch: 'trunk', main: true }
  const linked = { path: '/code/app.review', branch: 'main', current: true }
  const checkouts = (worktrees: ExplorerRepository['worktrees']) => {
    const repository = { name: 'app', git: true, worktrees }
    const id = repositoryNodeId(repository)
    const { nodes } = buildTree(
      [repository],
      new Set([id]),
      () => undefined,
      () => undefined,
    )
    return nodes[0].children!.map((node) => [node.label, node.checkout])
  }

  it('comes from the engine, not from the order or the branch', () => {
    expect(checkouts([linked, main])).toEqual([
      ['main', 'linked'],
      ['trunk', 'main'],
    ])
  })

  it('stays when the other worktrees are hidden', () => {
    expect(checkouts([main, { ...linked, hidden: true }])).toEqual([
      ['trunk', 'main'],
    ])
  })

  it('has no mark when nothing tells the worktrees apart', () => {
    // One checkout, and an engine or a repository with no main worktree.
    expect(checkouts([main])).toEqual([['trunk', undefined]])
    expect(checkouts([linked, { path: '/code/b', branch: 'b' }])).toEqual([
      ['main', undefined],
      ['b', undefined],
    ])
  })
})

describe('the ids of the rows', () => {
  it('differ for a folder and a nested repository at the same path', () => {
    const outer: ExplorerRepository = {
      name: 'app',
      git: true,
      worktrees: [{ path: '/code/app', current: true }],
    }
    const nested: ExplorerRepository = {
      name: 'nested',
      git: true,
      worktrees: [{ path: '/code/app/nested', current: true }],
    }
    const expanded = new Set([
      repositoryNodeId(outer),
      worktreeNodeId('/code/app'),
      repositoryNodeId(nested),
      worktreeNodeId('/code/app/nested'),
    ])
    const { nodes } = buildTree(
      [outer, nested],
      expanded,
      (worktree, path) =>
        worktree === '/code/app' && path === ''
          ? [{ name: 'nested', kind: 'folder' }]
          : [],
      () => [],
    )
    const ids = visibleRows(nodes, expanded).map((row) => row.node.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('survivingRow', () => {
  const file = (id: string): TreeNode => ({
    id,
    kind: 'file',
    label: id,
    expandable: false,
  })
  const tree = (files: string[], open = true) => {
    const nodes: TreeNode[] = [
      {
        id: 'f',
        kind: 'folder',
        label: 'f',
        expandable: files.length > 0,
        children: files.map(file),
      },
      file('z'),
    ]
    return visibleRows(nodes, new Set(open ? ['f'] : []))
  }

  it('takes the next sibling, or else the previous one', () => {
    expect(survivingRow(tree(['a', 'b', 'c']), tree(['a', 'c']), 'b')).toBe('c')
    expect(survivingRow(tree(['a', 'b', 'c']), tree(['a', 'b']), 'c')).toBe('b')
  })

  it('takes the parent when no sibling is visible', () => {
    expect(survivingRow(tree(['a']), tree([]), 'a')).toBe('f')
    expect(survivingRow(tree(['a', 'b']), tree(['a', 'b'], false), 'b')).toBe(
      'f',
    )
  })

  it('takes the row at the same place when no relative is left', () => {
    const previous = visibleRows([file('x'), file('y')], new Set())
    expect(survivingRow(previous, visibleRows([], new Set()), 'x')).toBe(
      undefined,
    )
    expect(
      survivingRow(previous, visibleRows([file('q')], new Set()), 'y'),
    ).toBe('q')
  })
})

describe('the label of a worktree without a branch', () => {
  it('is the name of its folder, with either separator', () => {
    for (const path of ['/code/notes', 'C:\\code\\notes']) {
      const { nodes } = buildTree(
        [{ name: 'notes', git: false, worktrees: [{ path, current: true }] }],
        new Set([
          repositoryNodeId({
            name: 'notes',
            git: false,
            worktrees: [{ path }],
          }),
        ]),
        () => [],
        () => undefined,
      )
      expect(nodes[0].children![0].label).toBe('notes')
    }
  })
})

it('confines clipboard and move destinations and rejects a folder inside itself', () => {
  const folder = { worktree: 'a', path: 'src', kind: 'folder' as const }
  for (const move of [true, false]) {
    expect(
      canTransfer(folder, { ...folder, worktree: 'b', path: 'docs' }, move),
    ).toBe(false)
    expect(canTransfer(folder, { ...folder, path: 'src/sub' }, move)).toBe(
      false,
    )
    expect(canTransfer(folder, { ...folder, path: 'src2' }, move)).toBe(true)
  }
  expect(
    canTransfer(folder, { ...folder, kind: 'worktree', path: '' }, true),
  ).toBe(false)
})
