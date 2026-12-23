import { expect, it } from 'vitest'
import { resolveEditorSettings } from '../src/pages/workbench/model/settings'

it('resolves each editor setting independently, including explicit false and none', () => {
  expect(resolveEditorSettings()).toEqual({
    wordWrap: false,
    tabSize: undefined,
    whitespace: 'none',
  })
  const app = {
    editorWordWrap: true,
    editorTabSize: 6,
    editorWhitespace: 'all',
  } as const
  const workspace = { editorTabSize: 4, editorWhitespace: 'trailing' } as const
  expect(resolveEditorSettings(app, workspace)).toEqual({
    wordWrap: true,
    tabSize: 4,
    whitespace: 'trailing',
  })
  expect(
    resolveEditorSettings(app, workspace, {
      editorWordWrap: false,
      editorWhitespace: 'none',
    }),
  ).toEqual({ wordWrap: false, tabSize: 4, whitespace: 'none' })
  expect(
    resolveEditorSettings(app, workspace, { editorTabSize: 1 }).tabSize,
  ).toBe(1)
})
