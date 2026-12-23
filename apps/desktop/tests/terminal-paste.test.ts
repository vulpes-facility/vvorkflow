import { describe, expect, it } from 'vitest'
import {
  LARGE_PASTE,
  pastePreview,
  pasteWarning,
  trimPaste,
} from '../src/pages/workbench/model/terminal-paste.ts'

// The paste rules of Windows Terminal 1.25 with its default settings
// (docs/architecture/terminals.md, "Paste warnings").

describe('the trim of a paste', () => {
  it('takes the white space from the end of one line, as Utils::TrimPaste', () => {
    expect(trimPaste('echo hi\n', false)).toBe('echo hi')
    expect(trimPaste('echo hi \t\r\n', false)).toBe('echo hi')
    expect(trimPaste('  echo hi', false)).toBe('  echo hi')
    expect(trimPaste(' \n\t ', false)).toBe('')
    expect(trimPaste('', false)).toBe('')
  })

  it('keeps a text of more than one line, and each text with bracketed paste', () => {
    expect(trimPaste('one\ntwo\n', false)).toBe('one\ntwo\n')
    expect(trimPaste('\necho hi', false)).toBe('\necho hi')
    // A vertical tab or a form feed is a line break of the trim.
    expect(trimPaste('one\vtwo ', false)).toBe('one\vtwo ')
    expect(trimPaste('echo hi\n', true)).toBe('echo hi\n')
    expect(trimPaste(' \n', true)).toBe(' \n')
  })
})

describe('the warning of a paste', () => {
  it('warns about a line break only when the program has no bracketed paste', () => {
    expect(pasteWarning('one\ntwo', false)).toBe('lines')
    expect(pasteWarning('one\rtwo', false)).toBe('lines')
    expect(pasteWarning('one\ntwo', true)).toBeUndefined()
    // Windows Terminal looks for CR and LF only.
    expect(pasteWarning('one\vtwo', false)).toBeUndefined()
    expect(pasteWarning('echo hi', false)).toBeUndefined()
  })

  it('warns about more than 5 KiB, also with bracketed paste, and about lines first', () => {
    const large = 'x'.repeat(LARGE_PASTE + 1)
    expect(pasteWarning('x'.repeat(LARGE_PASTE), false)).toBeUndefined()
    expect(pasteWarning(large, false)).toBe('large')
    expect(pasteWarning(large, true)).toBe('large')
    expect(pasteWarning(`${large}\nx`, false)).toBe('lines')
    expect(pasteWarning(`${large}\nx`, true)).toBe('large')
    // The length is in UTF-16 code units, as Windows Terminal counts.
    expect(pasteWarning('😀'.repeat(LARGE_PASTE / 2 + 1), false)).toBe('large')
  })
})

describe('the preview of a paste', () => {
  it('shows a text of up to 1024 code units, and else its start and an ellipsis', () => {
    expect(pastePreview('one\ntwo')).toBe('one\ntwo')
    expect(pastePreview('x'.repeat(1024))).toBe('x'.repeat(1024))
    expect(pastePreview('x'.repeat(1025))).toBe(`${'x'.repeat(511)}\n…`)
    // A surrogate pair at code units 510 and 511 stays whole.
    const pair = `${'x'.repeat(510)}😀${'x'.repeat(600)}`
    expect(pastePreview(pair)).toBe(`${'x'.repeat(510)}\n…`)
  })
})
