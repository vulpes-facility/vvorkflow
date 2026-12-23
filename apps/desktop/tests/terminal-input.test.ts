import { Terminal } from '@xterm/headless'
import { describe, expect, it } from 'vitest'
import { refocus, terminalInput } from '../src/shared/ui/terminal-input'

// The keys that a page sends to a terminal, such as the toolbar of the
// Android terminal (docs/architecture/android.md, "Terminals and recovery").
describe('the input of a terminal for the keys of its page', () => {
  it('commits the composition before it sends the key', () => {
    const steps: string[] = []
    const input = terminalInput(
      () => steps.push('commit'),
      (data) => steps.push(data),
    )
    input.send('\r')
    input.send('\x03')
    expect(steps).toEqual(['commit', '\r', 'commit', '\x03'])
  })

  it('gives the program the syllable before the key, in the order of the input of the terminal', () => {
    const terminal = new Terminal({ allowProposedApi: true })
    const data: string[] = []
    terminal.onData((sent) => data.push(sent))
    // The IME composes 한: its commit sends the syllable as input.
    let composed = '한'
    const input = terminalInput(
      () => {
        if (composed) terminal.input(composed)
        composed = ''
      },
      (key) => terminal.input(key),
    )
    input.send('\r')
    input.send('\t')
    expect(data).toEqual(['한', '\r', '\t'])
    terminal.dispose()
  })
})

describe('the focus cycle that ends the composition of a soft keyboard', () => {
  const input = (steps: unknown[], fail?: 'blur' | 'focus') => ({
    blur() {
      steps.push('blur')
      if (fail === 'blur') throw new Error('blur')
    },
    focus(options?: FocusOptions) {
      steps.push(['focus', options])
      if (fail === 'focus') throw new Error('focus')
    },
  })

  it('commits between the blur and the focus, which does not scroll', () => {
    const steps: unknown[] = []
    refocus(
      input(steps),
      () => steps.push('commit'),
      (on) => steps.push(on),
    )
    expect(steps).toEqual([
      true,
      'blur',
      'commit',
      ['focus', { preventScroll: true }],
      false,
    ])
  })

  it('ends the move of the focus when a listener throws', () => {
    for (const fail of ['blur', 'focus'] as const) {
      const steps: unknown[] = []
      expect(() =>
        refocus(
          input(steps, fail),
          () => steps.push('commit'),
          (on) => steps.push(on),
        ),
      ).toThrow(fail)
      expect(steps.at(-1)).toBe(false)
    }
  })
})
