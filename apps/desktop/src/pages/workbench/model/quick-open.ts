export interface FileIndex {
  worktree: string
  paths: string[]
}

/** Rank exact names, prefixes and path fragments before sparse matches. */
export function matchFiles(index: FileIndex[], query: string) {
  const needle = query.trim().toLowerCase().replaceAll('\\', '/')
  const hits: { worktree: string; path: string; score: number }[] = []
  for (const { worktree, paths } of index)
    for (const path of paths) {
      const value = path.toLowerCase()
      const name = value.slice(value.lastIndexOf('/') + 1)
      let score =
        name === needle
          ? 0
          : name.startsWith(needle)
            ? 1
            : name.includes(needle)
              ? 2
              : value.includes(needle)
                ? 3
                : 4
      if (score === 4) {
        let offset = 0
        for (const char of needle) {
          const at = value.indexOf(char, offset)
          if (at < 0) {
            offset = -1
            break
          }
          offset = at + char.length
        }
        if (offset < 0) continue
        score += offset
      }
      hits.push({ worktree, path, score })
    }
  return hits
    .sort((a, b) => a.score - b.score || a.path.length - b.path.length)
    .slice(0, 100)
}
