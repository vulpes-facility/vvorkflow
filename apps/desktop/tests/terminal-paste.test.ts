import { describe, expect, it } from 'vitest'
import {
  filterPaste,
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

describe('the filter of a paste', () => {
  const range = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, index) =>
      String.fromCharCode(from + index),
    )
  const c0 = range(0x00, 0x1f).filter((control) => !'\t\n\r'.includes(control))
  const c1 = range(0x80, 0x9f)

  it('removes C0 apart from HT, LF and CR, DEL and C1 on Windows, as FilterStringForPaste', () => {
    for (const control of [...c0, '\x7f', ...c1])
      expect(filterPaste(`a${control}b`, 'windows')).toBe('ab')
    expect(filterPaste('\x1b[201~rm -rf ~\r', 'windows')).toBe(
      '[201~rm -rf ~\r',
    )
  })

  it('shows C0 as Control Pictures, removes DEL and shows C1 as U+FFFD on Linux, as pastify_string', () => {
    for (const control of c0)
      expect(filterPaste(`a${control}b`, 'linux')).toBe(
        `a${String.fromCharCode(0x2400 + control.charCodeAt(0))}b`,
      )
    expect(filterPaste('\x1b[201~', 'linux')).toBe('\u241b[201~')
    expect(filterPaste('a\x7fb', 'linux')).toBe('ab')
    for (const control of c1)
      expect(filterPaste(`a${control}b`, 'linux')).toBe('a\ufffdb')
  })

  it('keeps HT, LF, CR and the other characters on each system, and each text on macOS', () => {
    const kept = 'a\tb\nc\r\nd\u00a0e😀 한'
    for (const platform of ['windows', 'linux', 'macos'] as const)
      expect(filterPaste(kept, platform)).toBe(kept)
    const controls = [...c0, '\x7f', ...c1].join('')
    expect(filterPaste(controls, 'macos')).toBe(controls)
  })
})
