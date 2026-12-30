/** The start of the letters of one style in Unicode, by kind of letter. */
interface Style {
  capital?: number
  small?: number
  digit?: number
  /** Alpha to omega; the capital letters are 26 places before. */
  greek?: number
}

const styles: Readonly<Record<string, Style>> = {
  bold: { capital: 0x1d400, small: 0x1d41a, digit: 0x1d7ce, greek: 0x1d6c2 },
  italic: { capital: 0x1d434, small: 0x1d44e, greek: 0x1d6fc },
  'bold-italic': { capital: 0x1d468, small: 0x1d482, greek: 0x1d736 },
  script: { capital: 0x1d49c, small: 0x1d4b6 },
  'bold-script': { capital: 0x1d4d0, small: 0x1d4ea },
  fraktur: { capital: 0x1d504, small: 0x1d51e },
  'bold-fraktur': { capital: 0x1d56c, small: 0x1d586 },
  'double-struck': { capital: 0x1d538, small: 0x1d552, digit: 0x1d7d8 },
  'sans-serif': { capital: 0x1d5a0, small: 0x1d5ba, digit: 0x1d7e2 },
  'bold-sans-serif': {
    capital: 0x1d5d4,
    small: 0x1d5ee,
    digit: 0x1d7ec,
    greek: 0x1d770,
  },
  'sans-serif-italic': { capital: 0x1d608, small: 0x1d622 },
  'sans-serif-bold-italic': {
    capital: 0x1d63c,
    small: 0x1d656,
    greek: 0x1d7aa,
  },
  monospace: { capital: 0x1d670, small: 0x1d68a, digit: 0x1d7f6 },
}

/** The letters that Unicode had before the styles, by their empty places. */
const older: Readonly<Record<number, number>> = {
  0x1d455: 0x210e, // italic h
  0x1d49d: 0x212c, // script B, E, F, H, I, L, M, R, e, g, o
  0x1d4a0: 0x2130,
  0x1d4a1: 0x2131,
  0x1d4a3: 0x210b,
  0x1d4a4: 0x2110,
  0x1d4a7: 0x2112,
  0x1d4a8: 0x2133,
  0x1d4ad: 0x211b,
  0x1d4ba: 0x212f,
  0x1d4bc: 0x210a,
  0x1d4c4: 0x2134,
  0x1d506: 0x212d, // fraktur C, H, I, R, Z
  0x1d50b: 0x210c,
  0x1d50c: 0x2111,
  0x1d515: 0x211c,
  0x1d51d: 0x2128,
  0x1d53a: 0x2102, // double-struck C, H, N, P, Q, R, Z
  0x1d53f: 0x210d,
  0x1d545: 0x2115,
  0x1d547: 0x2119,
  0x1d548: 0x211a,
  0x1d549: 0x211d,
  0x1d551: 0x2124,
}

const place = (code: number, start: number | undefined, first: number) =>
  start === undefined ? undefined : start + code - first

function styled(code: number, style: Style): number | undefined {
  if (code >= 0x41 && code <= 0x5a) return place(code, style.capital, 0x41)
  if (code >= 0x61 && code <= 0x7a) return place(code, style.small, 0x61)
  if (code >= 0x30 && code <= 0x39) return place(code, style.digit, 0x30)
  if (code >= 0x3b1 && code <= 0x3c9) return place(code, style.greek, 0x3b1)
  if (code >= 0x391 && code <= 0x3a9)
    return place(code, style.greek && style.greek - 26, 0x391)
  return undefined
}

/**
 * The letters of a text in a style of MathML, such as `double-struck`, as the
 * characters of Unicode for it. The browsers draw only these: MathML Core has
 * no other `mathvariant` than `normal`. A character with no such form stays.
 */
export function mathLetters(text: string, variant: string): string {
  const style = Object.hasOwn(styles, variant) ? styles[variant] : undefined
  if (!style) return text
  return [...text]
    .map((character) => {
      const code = styled(character.codePointAt(0) ?? 0, style)
      return code === undefined
        ? character
        : String.fromCodePoint(older[code] ?? code)
    })
    .join('')
}
