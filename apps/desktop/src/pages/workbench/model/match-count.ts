/** What a find shows about the matches of its query. */
export interface MatchCount {
  /** The number of matches, or undefined when the query is empty or not valid. */
  total?: number
  /** The 1-based number of the match that is selected, when one is. */
  current?: number
  /** True when there are more matches than the find counts. */
  capped: boolean
}

/** The text of the count: `3 of 17`, `17`, `0`, or nothing for an empty query. */
export function countText({ total, current, capped }: MatchCount): string {
  if (total === undefined) return ''
  const all = capped ? `${total}+` : String(total)
  return current === undefined ? all : `${current} of ${all}`
}
