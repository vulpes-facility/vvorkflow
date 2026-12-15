interface Location {
  worktree: string
  path: string
  line: number
  column: number
}

/** One trail per mounted workspace. Keep a cursor, not a copy of the text. */
export class Navigation {
  readonly workspace?: string
  constructor(workspace?: string) {
    this.workspace = workspace
  }
  private current?: Location
  private trail: Location[] = []
  visit(next: Location, jump: boolean) {
    const old = this.current
    if (
      old &&
      (old.worktree !== next.worktree ||
        old.path !== next.path ||
        (jump && (old.line !== next.line || old.column !== next.column)))
    ) {
      this.trail.push(old)
      if (this.trail.length > 100) this.trail.shift()
    }
    this.current = next
  }
  move(worktree: string, from: string, to: string) {
    for (const entry of [...this.trail, this.current]) {
      if (
        entry &&
        entry.worktree === worktree &&
        (entry.path === from || entry.path.startsWith(from + '/'))
      )
        entry.path = to + entry.path.slice(from.length)
    }
  }
  back(allowed: readonly string[]) {
    while (this.trail.length) {
      const previous = this.trail.pop()!
      if (allowed.includes(previous.worktree)) {
        this.current = previous
        return previous
      }
    }
  }
}
