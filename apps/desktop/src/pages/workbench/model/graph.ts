// Each lane names the next ancestor expected in topological order.
export function lanes(commits: { commit: string; parents: string[] }[]) {
  const next: string[] = []
  return commits.map(({ commit, parents }) => {
    const before = [...next]
    let lane = next.indexOf(commit)
    if (lane < 0) {
      lane = next.length
      next.push(commit)
    }
    next.splice(lane, 1, ...parents.filter((id) => !next.includes(id)))
    const edges = before.flatMap((id, i) =>
      id === commit ? [] : [[i, next.indexOf(id)] as const],
    )
    for (const parent of parents) edges.push([lane, next.indexOf(parent)])
    return {
      lane,
      edges,
      incoming: before.includes(commit),
      width: Math.max(lane + 1, next.length, before.length),
    }
  })
}
