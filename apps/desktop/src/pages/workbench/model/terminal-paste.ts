import type { Platform } from '@/shared/lib'

/**
 * The paste rules of the standard terminal of each system
 * (docs/architecture/terminals.md, "Paste warnings" and "Paste filter").
 * Windows Terminal 1.25 with its default settings: `trimPaste` on,
 * `warning.multiLinePaste` automatic, `warning.largePaste` on, and the
 * filter of its control characters. The terminals of macOS and Linux warn
 * about no paste.
 */

/**
 * The length of a paste, in UTF-16 code units, above which Windows Terminal
 * warns: 5 KiB.
 */
export const LARGE_PASTE = 5 * 1024

/** Why a paste asks before it goes to the program. */
export type PasteWarning = 'lines' | 'large'

const whiteSpace = '\t\n\v\f\r '
const newLines = '\n\v\f\r'

/**
 * The text that a paste sends with no bracketed paste, as
 * `Utils::TrimPaste` of Windows Terminal: a text of only white space sends
 * nothing, and a text of one line loses the white space at its end, also a
 * line break, so that it does not run at once. A text of more than one
 * line stays as it is. With bracketed paste the text stays as it is.
 */
export function trimPaste(text: string, bracketed: boolean): string {
  if (bracketed) return text
  let last = text.length - 1
  while (last >= 0 && whiteSpace.includes(text[last]!)) last--
  if (last < 0) return ''
  const firstNewLine = [...newLines]
    .map((character) => text.indexOf(character))
    .filter((index) => index >= 0)
    .reduce((first, index) => Math.min(first, index), Infinity)
  return firstNewLine < last ? text : text.slice(0, last + 1)
}

/**
 * The warning of a paste of `text`, after `trimPaste`, as
 * `_PasteFromClipboardHandler` of Windows Terminal: a text with a line break
 * when the program has no bracketed paste, which a shell can run as
 * commands, or else a text longer than 5 KiB. A text with both warns about
 * its lines.
 */
export function pasteWarning(
  text: string,
  bracketed: boolean,
): PasteWarning | undefined {
  if (!bracketed && /[\r\n]/.test(text)) return 'lines'
  if (text.length > LARGE_PASTE) return 'large'
}

/**
 * The part of a pasted text that the warning shows, as Windows Terminal
 * does: a text longer than 1024 code units shows the code points before its
 * 512th code unit, less the last one (`til::utf16_iterate_prev`), and an
 * ellipsis on a new line.
 */
export function pastePreview(text: string): string {
  if (text.length <= 1024) return text
  const pair =
    /[\uDC00-\uDFFF]/.test(text[511]!) && /[\uD800-\uDBFF]/.test(text[510]!)
  return `${text.slice(0, pair ? 510 : 511)}\n…`
}

// The controls of a paste: C0 apart from HT, LF and CR, DEL, and C1.
// oxlint-disable-next-line no-control-regex
const controls = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g

/**
 * The text of a paste as the standard terminal of `platform` sends it, with
 * or without bracketed paste. xterm.js then turns CRLF and LF into CR, as
 * each of them does.
 *
 * - Windows: Windows Terminal removes the controls (`FilterStringForPaste`).
 * - Linux: VTE shows each C0 control as its Control Picture (ESC as U+241B),
 *   removes DEL and shows each C1 control as U+FFFD (`pastify_string`).
 * - macOS: the text stays as it is, until a check of Terminal.app.
 */
export function filterPaste(text: string, platform: Platform): string {
  if (platform === 'windows') return text.replace(controls, '')
  if (platform === 'linux')
    return text.replace(controls, (control) => {
      const code = control.charCodeAt(0)
      if (code < 0x20) return String.fromCharCode(0x2400 + code)
      return code === 0x7f ? '' : '\ufffd'
    })
  return text
}
