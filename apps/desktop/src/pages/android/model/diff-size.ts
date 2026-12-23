/**
 * The largest diff that the phone shows: the lines and the characters of
 * the two texts together, and the lines of the deleted chunks, which the
 * editor draws also out of sight. A larger one stays on the PC, which shows
 * it in its editor (docs/architecture/android.md, "Workspaces and files").
 */
export const DIFF_LIMIT = {
  lines: 20_000,
  characters: 2_000_000,
  removedLines: 2_000,
}

/** A measure of a diff that is too large for the phone. */
export interface DiffSize {
  unit: keyof typeof DIFF_LIMIT
  count: number
}

/** The measure of the texts of a diff that are too large, or none. */
export function oversizedDiff(
  original: string,
  current: string,
): DiffSize | undefined {
  return (
    overLimit('lines', lineCount(original) + lineCount(current)) ??
    overLimit('characters', original.length + current.length)
  )
}

/** The measure when `count` is more than the limit of `unit`, or none. */
export function overLimit(
  unit: DiffSize['unit'],
  count: number,
): DiffSize | undefined {
  if (count > DIFF_LIMIT[unit]) return { unit, count }
}

function lineCount(text: string) {
  if (!text) return 0
  let lines = 1
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1))
    lines += 1
  return lines
}
