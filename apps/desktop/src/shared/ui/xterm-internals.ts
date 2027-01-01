/**
 * The private parts of xterm.js 6.1 that the terminal uses, all in this
 * module (docs/conventions/engineering.md, "Dependency inversion"). The public
 * API cannot place or flush the input of an IME, tell the input of the user
 * from the replies of the terminal, change the win32 input records, keep
 * the mouse listeners on a second press, or print a REP with another count.
 *
 * Each function checks the shape of each part that it uses, and gives
 * `undefined` when the installed xterm.js does not have one, so that the
 * caller falls back to xterm.js. `tests/xterm-internals.test.ts` fails for
 * the installed packages then.
 */

/** A listener of xterm.js, which `dispose` removes. */
interface Disposable {
  dispose(): void
}

/** The composition helper of xterm.js, which `open` makes. */
interface CompositionHelper {
  isComposing: boolean
  _compositionPosition: { start: number; end: number }
  _compositionSuffix: string
  _isSendingComposition: boolean
  _textareaChangeTimer?: number
  _finalizeComposition: (wait: boolean) => void
}

/** The encoder of win32 input records of xterm.js. */
interface Win32Encoder {
  _getVirtualKeyCode(event: KeyboardEvent): number
  _getUnicodeChar(event: KeyboardEvent): number
  _getControlKeyState(event: KeyboardEvent): number
}

/** The keyboard service of xterm.js. */
interface KeyboardService {
  readonly useKitty: boolean
  readonly useWin32InputMode: boolean
  _getWin32InputMode(): Win32Encoder
  evaluateKeyUp(event: KeyboardEvent): unknown
}

interface MouseBinding {
  requestedEvents?: {
    mouseup: ((event: MouseEvent) => void) | null
    mousedrag: ((event: MouseEvent) => void) | null
  }
}

interface MouseService {
  _handleMouseDown(context: MouseBinding, event: MouseEvent): void
}

/** The core of a browser or headless terminal of xterm.js. */
interface Core {
  _compositionHelper?: CompositionHelper
  _syncTextArea?: () => void
  coreService?: { onUserInput?: (listener: () => void) => Disposable }
  _keyboardService?: KeyboardService
  _mouseService?: MouseService
  _inputHandler?: { repeatPrecedingCharacter?: unknown }
}

const coreOf = (terminal: object) => (terminal as { _core?: Core })._core

/**
 * On a second press, xterm.js 6.1 adds the same listeners to the document
 * before it removes the old ones. The DOM keeps just one of each, so both
 * go away. Give that press distinct callbacks. xterm.js still owns each
 * listener, decides whether to listen and encodes the original events.
 */
export function keepMouseReports(terminal: object, signal: AbortSignal) {
  const service = coreOf(terminal)?._mouseService
  if (!service || typeof service._handleMouseDown !== 'function') return
  const press = service._handleMouseDown
  const down = (context: MouseBinding, event: MouseEvent) => {
    const { buttons } = event
    const handlers = context?.requestedEvents
    const up = handlers?.mouseup
    const drag = handlers?.mousedrag
    if (
      (buttons & (buttons - 1)) !== 0 &&
      typeof up === 'function' &&
      (drag === null || typeof drag === 'function')
    ) {
      context = {
        ...context,
        requestedEvents: {
          ...handlers,
          mouseup: (event) => up(event),
          mousedrag: drag && ((event) => drag(event)),
        },
      }
    }
    press.call(service, context, event)
  }
  if (!Reflect.set(service, '_handleMouseDown', down)) return
  signal.addEventListener('abort', () => {
    if (service._handleMouseDown === down) service._handleMouseDown = press
  })
}

/**
 * Places the textarea of the input at the cursor, with the cell metrics of
 * xterm.js and its guards for scrollback and composition. xterm.js places it
 * only at a move of the cursor or a resize.
 */
export function inputPlacer(terminal: object): (() => void) | undefined {
  const core = coreOf(terminal)
  const place = core?._syncTextArea
  if (typeof place !== 'function') return undefined
  return place.bind(core)
}

/** The composition of the IME that xterm.js keeps for its textarea. */
export interface Composition {
  /** Whether xterm.js has an open composition. */
  readonly composing: boolean
  /** Whether xterm.js waits to send the text of a composition that ended. */
  readonly sending: boolean
  /** The range of the open composition in the textarea, which xterm.js sends at its end. */
  readonly range: { start: number; end: number }
  /** The text after the range when the composition started. */
  readonly suffix: string
  /** Stops the timer of xterm.js that sends an insert outside a composition. */
  stopInsertTimer(): void
  /** Sends the text of the range at once, and ends the composition. */
  finish(): void
}

/** The composition of a terminal after `open`. */
export function composition(terminal: object): Composition | undefined {
  const helper = coreOf(terminal)?._compositionHelper
  if (
    typeof helper?.isComposing !== 'boolean' ||
    typeof helper._compositionPosition?.start !== 'number' ||
    typeof helper._compositionPosition.end !== 'number' ||
    typeof helper._compositionSuffix !== 'string' ||
    typeof helper._isSendingComposition !== 'boolean' ||
    typeof helper._finalizeComposition !== 'function'
  )
    return undefined
  return {
    get composing() {
      return helper.isComposing
    },
    get sending() {
      return helper._isSendingComposition
    },
    get range() {
      return helper._compositionPosition
    },
    get suffix() {
      return helper._compositionSuffix
    },
    stopInsertTimer() {
      window.clearTimeout(helper._textareaChangeTimer)
      helper._textareaChangeTimer = undefined
    },
    finish() {
      helper._finalizeComposition(false)
    },
  }
}

/**
 * Calls `listener` just before xterm.js gives the input of the user to
 * `onData`: keys, IME, paste and mouse reports, and not the replies of the
 * terminal to the program.
 */
export function onUserInput(
  terminal: object,
  listener: () => void,
): Disposable | undefined {
  const service = coreOf(terminal)?.coreService
  if (typeof service?.onUserInput !== 'function') return undefined
  return service.onUserInput(listener)
}

/** A field of a win32 input record: `own` gives the field of xterm.js. */
type RecordField = (event: KeyboardEvent, own: () => number) => number

/** The rules of the win32 input records of a terminal, which a caller changes. */
export interface Win32Records {
  /**
   * Replaces the choice of xterm.js to send records: `own` gives its choice,
   * and `kitty` tells whether the program turned on the Kitty keys.
   */
  sendWhen(choose: (own: () => boolean, kitty: boolean) => boolean): void
  /** Lets xterm.js handle only the keyups that `take` takes. */
  keyUpsWhen(take: (event: KeyboardEvent) => boolean): void
  /** Replaces the fields of each record. */
  fields(change: {
    virtualKeyCode: RecordField
    unicodeChar: RecordField
    controlKeyState: RecordField
  }): void
  /** The virtual-key code of the record of `event`, after the changes. */
  virtualKeyCode(event: KeyboardEvent): number
}

/** The win32 input records of a terminal, once for each terminal. */
export function win32Records(terminal: object): Win32Records | undefined {
  const service = coreOf(terminal)?._keyboardService
  if (
    !service ||
    typeof service._getWin32InputMode !== 'function' ||
    typeof service.evaluateKeyUp !== 'function'
  )
    return undefined
  const records = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(service),
    'useWin32InputMode',
  )?.get
  if (!records || !('useKitty' in service)) return undefined
  const encoder = service._getWin32InputMode()
  if (
    typeof encoder._getVirtualKeyCode !== 'function' ||
    typeof encoder._getUnicodeChar !== 'function' ||
    typeof encoder._getControlKeyState !== 'function'
  )
    return undefined
  return {
    sendWhen(choose) {
      Object.defineProperty(service, 'useWin32InputMode', {
        get(this: KeyboardService) {
          return choose(() => records.call(this), this.useKitty)
        },
      })
    },
    keyUpsWhen(take) {
      const keyUp = service.evaluateKeyUp
      service.evaluateKeyUp = (event) =>
        take(event) ? keyUp.call(service, event) : undefined
    },
    fields(change) {
      const position = encoder._getVirtualKeyCode
      const character = encoder._getUnicodeChar
      const state = encoder._getControlKeyState
      encoder._getVirtualKeyCode = (event) =>
        change.virtualKeyCode(event, () => position.call(encoder, event))
      encoder._getUnicodeChar = (event) =>
        change.unicodeChar(event, () => character.call(encoder, event))
      encoder._getControlKeyState = (event) =>
        change.controlKeyState(event, () => state.call(encoder, event))
    },
    virtualKeyCode: (event) => encoder._getVirtualKeyCode(event),
  }
}

/** The keyboard modes that the program of a terminal turned on. */
export function keyModes(
  terminal: object,
): { kitty: boolean; records: boolean } | undefined {
  const service = coreOf(terminal)?._keyboardService
  if (!service) return undefined
  return { kitty: !!service.useKitty, records: !!service.useWin32InputMode }
}

/** Prints a REP (`CSI Ps b`) with the count `count`, in a browser or headless terminal. */
export function repeatHandler(
  terminal: object,
): ((count: number) => void) | undefined {
  const input = coreOf(terminal)?._inputHandler
  const repeat = input?.repeatPrecedingCharacter
  if (typeof repeat !== 'function') return undefined
  return (count) => repeat.call(input, { params: Int32Array.of(count) })
}
