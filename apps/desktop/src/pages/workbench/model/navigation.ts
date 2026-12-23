export interface Location {
  worktree: string
  path: string
  line: number
  column: number
}

/** The most places that each list keeps. */
const LIMIT = 100

const sameFile = (a: Location, b: Location) =>
  a.worktree === b.worktree && a.path === b.path

const samePlace = (a: Location, b: Location) =>
  sameFile(a, b) && a.line === b.line && a.column === b.column

/** Adds a place to the end of a list that keeps at most `LIMIT` places. */
function push(list: Location[], place: Location) {
  list.push(place)
  if (list.length > LIMIT) list.shift()
}

/**
 * One trail per mounted workspace. Keep a cursor, not a copy of the text.
 *
 * Only a new place clears the places to go forward to. A move of Go back or
 * Go forward never adds to the trail and never clears them: the editor
 * reports the place that the move reveals, which is the current place, and
 * before it maybe the cursor that the tab of the file still has.
 */
export class Navigation {
  readonly workspace?: string
  constructor(workspace?: string) {
    this.workspace = workspace
  }
  private current?: Location
  private trail: Location[] = []
  private forwardTrail: Location[] = []
  /** The place of the last move of Go back or Go forward, until it shows. */
  private arrival?: Location

  visit(next: Location, jump: boolean) {
    const arrival = this.arrival
    if (arrival && sameFile(next, arrival)) {
      if (samePlace(next, arrival)) {
        this.arrival = undefined
        this.current = next
        return
      }
      // The tab of the file shows its last cursor before the move reveals
      // the place.
      if (!jump) return
    }
    this.arrival = undefined
    const old = this.current
    if (
      old &&
      (!sameFile(old, next) ||
        (jump && (old.line !== next.line || old.column !== next.column)))
    ) {
      push(this.trail, old)
      this.forwardTrail = []
    }
    this.current = next
  }

  move(worktree: string, from: string, to: string) {
    const entries = new Set([
      ...this.trail,
      ...this.forwardTrail,
      this.current,
      this.arrival,
    ])
    for (const entry of entries) {
      if (
        entry &&
        entry.worktree === worktree &&
        (entry.path === from || entry.path.startsWith(from + '/'))
      )
        entry.path = to + entry.path.slice(from.length)
    }
  }

  /**
   * The place to go back to, in a worktree of `allowed`. From the tab of the
   * current place, it is the place before, and the current place becomes the
   * first place to go forward to. From each other tab, such as a media file,
   * a diff or a terminal, it is the current place, which the user left.
   */
  back(
    allowed: readonly string[],
    active: Pick<Location, 'worktree' | 'path'> | undefined,
  ) {
    const current = this.current
    if (
      current &&
      allowed.includes(current.worktree) &&
      (current.worktree !== active?.worktree || current.path !== active.path)
    )
      return this.arrive(current)
    while (this.trail.length) {
      const previous = this.trail.pop()!
      if (allowed.includes(previous.worktree)) {
        if (current) push(this.forwardTrail, current)
        this.current = previous
        return this.arrive(previous)
      }
    }
  }

  /**
   * The place to go forward to, in a worktree of `allowed`: the last place
   * that Go back left. The current place goes back to the trail.
   */
  forward(allowed: readonly string[]) {
    while (this.forwardTrail.length) {
      const next = this.forwardTrail.pop()!
      if (allowed.includes(next.worktree)) {
        if (this.current) push(this.trail, this.current)
        this.current = next
        return this.arrive(next)
      }
    }
  }

  private arrive(place: Location) {
    this.arrival = { ...place }
    return place
  }
}
