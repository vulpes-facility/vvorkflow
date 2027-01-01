import { readFileSync } from 'node:fs'
import { Terminal as HeadlessTerminal } from '@xterm/headless'
import { Terminal } from '@xterm/xterm'
import { describe, expect, it, vi } from 'vitest'
import {
  inputPlacer,
  keyModes,
  onUserInput,
  repeatHandler,
  win32Records,
} from '../src/shared/ui/xterm-internals.ts'

// The private parts of xterm.js that the terminal uses, which are all in
// `xterm-internals.ts` (docs/conventions/engineering.md, "Dependency
// inversion"). Without one of them, the terminal falls back to xterm.js and
// loses a rule, so this test stops an upgrade of xterm.js that removes one.

describe('the private parts of the installed xterm.js', () => {
  it('has the parts of a terminal before it opens', () => {
    const terminal = new Terminal({ allowProposedApi: true })
    expect(
      inputPlacer(terminal),
      'xterm.js has _core._syncTextArea',
    ).toBeTypeOf('function')
    expect(
      win32Records(terminal),
      'xterm.js has _core._keyboardService with useKitty, useWin32InputMode, and the win32 encoder',
    ).toBeDefined()
    expect(keyModes(terminal)).toEqual({ kitty: false, records: false })
    terminal.dispose()
  })

  it.each([
    ['@xterm/xterm', Terminal],
    ['@xterm/headless', HeadlessTerminal],
  ])('prints a REP with another count in %s', (_, Package) => {
    const terminal = new Package({ allowProposedApi: true })
    expect(
      repeatHandler(terminal),
      'xterm.js has _core._inputHandler.repeatPrecedingCharacter',
    ).toBeTypeOf('function')
    terminal.dispose()
  })

  it('tells the input of the user from the replies of the terminal', () => {
    const terminal = new Terminal()
    const sent: string[] = []
    terminal.onData((data) => sent.push(data))
    const user = vi.fn(() => sent.length)
    const listener = onUserInput(terminal, user)
    expect(listener, 'xterm.js has _core.coreService.onUserInput').toBeDefined()
    terminal.input('a')
    terminal.input('b', false)
    // Once, and before the data of the user goes to onData.
    expect(user).toHaveBeenCalledOnce()
    expect(user.mock.results[0].value).toBe(0)
    expect(sent).toEqual(['a', 'b'])
    listener?.dispose()
    terminal.dispose()
  })

  it('has the composition helper and mouse service that a terminal makes when it opens', () => {
    // A terminal opens only in a document, which these tests do not have, so
    // check the names in the module of xterm.js that the app bundles.
    const bundle = readFileSync(
      new URL('../node_modules/@xterm/xterm/lib/xterm.mjs', import.meta.url),
      'utf8',
    )
    for (const part of [
      'this._compositionHelper=',
      'get isComposing(){',
      'this._compositionPosition=',
      'this._compositionSuffix=',
      'this._isSendingComposition=',
      'this._textareaChangeTimer=',
      '_finalizeComposition(',
      'this._mouseService=',
      'this._handleMouseDown(',
      'requestedEvents.mouseup',
      'requestedEvents.mousedrag',
    ])
      expect(bundle, `xterm.js has ${part}`).toContain(part)
  })
})
