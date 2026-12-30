/** The attributes of an element that stay, each with the check of its value. */
type Checks = Readonly<Record<string, (value: string) => string | undefined>>
type Check = Checks[string]

/** The size of one unit in `em`, about. */
const units: Readonly<Record<string, number>> = {
  em: 1,
  ex: 0.45,
  pt: 0.1,
  px: 0.0625,
}
/** No part of a formula goes further from its place than this, in `em`. */
const farthest = 20

/** A length with a unit of the list, and not longer than the limit. */
export const length: Check = (value) => {
  const [, number, unit] = /^([+-]?\d*\.?\d+)(em|ex|pt|px)?$/.exec(value) ?? []
  if (!number) return undefined
  if (!unit) return Number(number) === 0 ? '0' : undefined
  const most = farthest / units[unit]!
  return `${Math.min(most, Math.max(-most, Number(number)))}${unit}`
}
const flag: Check = (value) =>
  value === 'true' || value === 'false' ? value : undefined
const color: Check = (value) =>
  /^(#[\da-f]{3,8}|[a-z]{3,24})$/i.test(value) ? value : undefined
const level: Check = (value) => (/^[+-]?[0-3]$/.test(value) ? value : undefined)
const count: Check = (value) => (/^[1-9]\d?$/.test(value) ? value : undefined)

/**
 * The elements that a formula can have, each with the attributes that stay
 * and the check of their values. They are in MathML Core, which each browser
 * draws. A formula with another element does not show.
 */
const elements: Readonly<Record<string, Checks>> = {
  mrow: {},
  mi: {},
  mn: {},
  mtext: {},
  mo: {
    fence: flag,
    separator: flag,
    stretchy: flag,
    symmetric: flag,
    largeop: flag,
    movablelimits: flag,
    lspace: length,
    rspace: length,
    minsize: length,
    maxsize: length,
  },
  mspace: { width: length, height: length, depth: length },
  mfrac: { linethickness: length },
  msqrt: {},
  mroot: {},
  msub: {},
  msup: {},
  msubsup: {},
  munder: { accentunder: flag },
  mover: { accent: flag },
  munderover: { accent: flag, accentunder: flag },
  mmultiscripts: {},
  mprescripts: {},
  mstyle: { displaystyle: flag, scriptlevel: level },
  mpadded: { width: length, height: length, depth: length, voffset: length },
  mphantom: {},
  mtable: {},
  mtr: {},
  mtd: { columnspan: count, rowspan: count },
}
/** The attributes that each element can have. */
const common: Checks = {
  mathcolor: color,
  mathbackground: color,
  mathsize: length,
}

/**
 * The attributes of `element` that stay, by the lists above.
 *
 * @returns Undefined for an element that no formula can have.
 */
export function checkedAttributes(
  element: Element,
): Record<string, string> | undefined {
  const name = element.localName
  if (!Object.hasOwn(elements, name)) return undefined
  const checks = { ...common, ...elements[name] }
  const kept: Record<string, string> = {}
  for (const { name, value } of element.attributes) {
    const checked = Object.hasOwn(checks, name)
      ? checks[name]?.(value)
      : undefined
    if (checked !== undefined) kept[name] = checked
  }
  return kept
}
