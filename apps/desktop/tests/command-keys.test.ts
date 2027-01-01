import { describe, expect, it } from 'vitest'
import { keyRuns } from '../src/pages/workbench/model/use-workbench-commands'
import { bindings } from '../src/pages/workbench/model/shortcuts'

/**
 * An element with the focus, inside the parts that `within` names by their
 * selector, such as `.cm-editor`: `closest` finds a part of a list.
 */
const focusIn = (...within: string[]) =>
  ({
    closest: (selectors: string) =>
      selectors.split(',').some((selector) => within.includes(selector))
        ? {}
        : null,
  }) as unknown as Element

const editor = focusIn('.cm-editor', '.cm-content', '[contenteditable=true]')

describe('the keys of the commands', () => {
  it('leaves the keys of the editor commands to an input and to CodeMirror', () => {
    expect(keyRuns('find', focusIn('input'))).toBe(false)
    expect(keyRuns('command-palette', focusIn('input'))).toBe(true)
    expect(keyRuns('save', editor)).toBe(false)
    expect(keyRuns('go-to-line', editor)).toBe(true)
    expect(keyRuns('go-back', focusIn('input'))).toBe(false)
    expect(keyRuns('go-forward', focusIn('input'))).toBe(false)
    expect(keyRuns('go-forward', editor)).toBe(true)
    expect(keyRuns('markdown-preview', editor)).toBe(true)
    expect(keyRuns('markdown-preview', focusIn('.cm-editor', 'input'))).toBe(
      false,
    )
    expect(keyRuns('markdown-preview', focusIn('textarea'))).toBe(false)
  })

  it('runs Replace and Toggle word wrap by their keys only in a code editor', () => {
    for (const id of ['replace', 'toggle-word-wrap']) {
      expect(keyRuns(id, editor), id).toBe(true)
      // The search panel of the editor, whose fields are inputs.
      expect(keyRuns(id, focusIn('.cm-editor', 'input')), id).toBe(true)
      for (const other of ['.xterm', '[role=tree]', 'input'])
        expect(keyRuns(id, focusIn(other)), `${id} ${other}`).toBe(false)
    }
  })

  it('runs a command of the editor by its key only in a code editor', () => {
    const table = bindings as Record<string, object>
    table['editor-only-test'] = { name: 'Test', editor: true }
    try {
      expect(keyRuns('editor-only-test', editor)).toBe(true)
      expect(keyRuns('editor-only-test', focusIn('[role=tree]'))).toBe(false)
      expect(keyRuns('editor-only-test', null)).toBe(false)
    } finally {
      delete table['editor-only-test']
    }
  })
})
