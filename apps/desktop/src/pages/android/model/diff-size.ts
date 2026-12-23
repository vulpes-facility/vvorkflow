/**
 * The largest diff that the phone shows, for the two texts together. A
 * larger one stays on the PC, which shows it in its editor
 * (docs/architecture/android.md, "Workspaces and files").
 */
export const DIFF_LIMIT = { lines: 20_000, characters: 2_000_000 }

/** The measure of a diff that is too large for the phone, or none. */
export function oversizedDiff(
  original: string,
  current: string,
): { unit: keyof typeof DIFF_LIMIT; count: number } | undefined {
  const lines = lineCount(original) + lineCount(current)
  if (lines > DIFF_LIMIT.lines) return { unit: 'lines', count: lines }
  const characters = original.length + current.length
  if (characters > DIFF_LIMIT.characters)
    return { unit: 'characters', count: characters }
}

function lineCount(text: string) {
  if (!text) return 0
  let lines = 1
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1))
    lines += 1
  return lines
}
