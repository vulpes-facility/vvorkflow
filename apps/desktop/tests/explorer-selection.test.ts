import { describe, expect, it } from 'vitest'
import {
  entryNodeId,
  visibleRows,
  worktreeNodeId,
  type TreeNode,
} from '../src/pages/workbench/model/explorer'
import {
  orderedSelectedPlaces,
  reconcileSelection,
  selectAll,
  selectClick,
  selectContextMenu,
  selectMove,
  selectRange,
  selectToggle,
  topmostSelectedPlaces,
} from '../src/pages/workbench/model/explorer-selection'

const root = '/project'
const tree = worktreeNodeId(root)
const item = (path: string) => entryNodeId(root, path)
const folder = item('src')
const a = item('src/a.ts')
const b = item('src/b.ts')
const readme = item('README.md')
function file(id: string): TreeNode {
  return { id, label: id, kind: 'file', expandable: false }
}
const nodes: TreeNode[] = [
  {
    id: 'repository',
    label: 'project',
    kind: 'repository',
    expandable: true,
    children: [
      {
        id: tree,
        label: 'main',
        kind: 'worktree',
        expandable: true,
        children: [
          {
            id: folder,
            label: 'src',
            kind: 'folder',
            expandable: true,
            children: [file(a), file(b)],
          },
          file(readme),
        ],
      },
    ],
  },
]
const rows = visibleRows(nodes, new Set(['repository', tree, folder]))
const collapsed = visibleRows(nodes, new Set(['repository', tree]))

describe('Explorer selection', () => {
  it('keeps the first keyboard action available when a directory loads before focus', () => {
    const first = reconcileSelection({ selectedIds: new Set() }, [], rows)
    expect(first.focusedId).toBe('repository')
    expect(first.anchorId).toBeUndefined()
    expect(first.selectedIds.size).toBe(0)
  })

  it('toggles without changing earlier sets and leaves a focus when the selection is empty', () => {
    const first = selectClick(a)
    const both = selectToggle(first, b)
    expect(first.selectedIds).toEqual(new Set([a]))
    expect(both.selectedIds).toEqual(new Set([a, b]))
    expect(selectToggle(selectToggle(both, a), b)).toEqual({
      focusedId: b,
      selectedIds: new Set(),
      anchorId: b,
    })
  })

  it('extends, shrinks and reverses a range without moving its anchor', () => {
    const down = selectMove(selectClick(b), rows, readme, true)
    expect(down.selectedIds).toEqual(new Set([b, readme]))
    expect(selectMove(down, rows, b, true)).toEqual(selectClick(b))
    const up = selectMove(down, rows, folder, true)
    expect(up).toEqual({
      focusedId: folder,
      selectedIds: new Set([folder, a, b]),
      anchorId: b,
    })
    expect(selectMove(up, rows, a, false)).toEqual(selectClick(a))
    expect(
      selectRange({ selectedIds: new Set(), focusedId: b }, rows, a),
    ).toEqual({ focusedId: a, anchorId: b, selectedIds: new Set([a, b]) })
  })

  it('adds a range to disjoint rows and selects all visible rows from the focus', () => {
    const start = selectToggle(selectClick(tree), a)
    const added = selectRange(start, rows, b, true)
    expect(added.selectedIds).toEqual(new Set([tree, a, b]))
    expect(added.anchorId).toBe(a)
    const all = selectAll(added, rows)
    expect(all.focusedId).toBe(b)
    expect(all.anchorId).toBe(b)
    expect(all.selectedIds).toEqual(new Set(rows.map(({ node }) => node.id)))
    expect(
      selectAll({ selectedIds: new Set() }, collapsed).selectedIds,
    ).toEqual(new Set(['repository', tree, folder, readme]))
  })

  it('keeps the menu selection inside it and replaces it outside', () => {
    const both = selectToggle(selectClick(a), b)
    expect(selectContextMenu(both, a)).toEqual({ ...both, focusedId: a })
    expect(selectContextMenu(both, folder)).toEqual(selectClick(folder))
  })

  it('moves the sole selection to a survivor but never adds a survivor to a batch', () => {
    expect(reconcileSelection(selectClick(a), rows, collapsed)).toEqual(
      selectClick(folder),
    )
    const batch = selectToggle(selectClick(readme), b)
    const state = reconcileSelection(batch, rows, collapsed)
    expect(state).toEqual({
      focusedId: folder,
      anchorId: folder,
      selectedIds: new Set([readme]),
    })
    const pruned = reconcileSelection(
      selectToggle(selectClick(b), a),
      rows,
      collapsed,
    )
    expect(pruned.selectedIds.size).toBe(0)
    expect(pruned.focusedId).toBe(folder)
    expect(reconcileSelection(batch, rows, [])).toEqual({
      focusedId: undefined,
      anchorId: undefined,
      selectedIds: new Set(),
    })
  })

  it('removes hidden rows even when the focus and anchor are still visible', () => {
    const batch = selectToggle(selectClick(a), readme)
    expect(reconcileSelection(batch, rows, collapsed)).toEqual(
      selectClick(readme),
    )
    const missing = rows.filter(({ node }) => node.id !== a)
    expect(reconcileSelection(selectClick(a), rows, missing)).toEqual(
      selectClick(b),
    )
  })

  it('keeps tree order for paths and opens but collapses nested file operations', () => {
    const selected = new Set([readme, b, 'repository', a, tree, folder])
    expect(
      orderedSelectedPlaces(rows, selected).map(({ path }) => path),
    ).toEqual(['', 'src', 'src/a.ts', 'src/b.ts', 'README.md'])
    expect(
      topmostSelectedPlaces(rows, selected).map(({ path }) => path),
    ).toEqual(['src', 'README.md'])
    expect(topmostSelectedPlaces(collapsed, new Set([tree, a, b]))).toEqual([])
    expect(
      topmostSelectedPlaces(rows, new Set([tree, b, a])).map(
        ({ path }) => path,
      ),
    ).toEqual(['src/a.ts', 'src/b.ts'])
  })
})
