/** A switch of the workspace of a window that runs. */
export interface Switching {
  /** The name of the workspace that it opens. */
  name: string
  /** Its start, in ms of `performance.now()`. */
  since: number
}

/** How long a switch runs before the window shows it, in ms. */
export const PROGRESS_DELAY = 300

/** The end of the name of a workspace file. */
export const WORKSPACE_EXTENSION = '.vvorkflow-workspace'

/**
 * The name of the workspace of `path`: the name of its workspace file
 * without the extension, or the name of its one project
 * (`docs/architecture/workspaces.md`, "Workspace", rule 2).
 */
export function workspaceName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '')
  const name = trimmed.slice(
    Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1,
  )
  const stem = name.endsWith(WORKSPACE_EXTENSION)
    ? name.slice(0, -WORKSPACE_EXTENSION.length)
    : name
  return stem || path
}

/**
 * The progress of the switches of the workspace of a window
 * (`docs/architecture/workspaces.md`, "Workspace switches"). One switch runs
 * at a time, and a newer one replaces it. The window shows a switch only
 * after it runs for `PROGRESS_DELAY`, so that a fast switch shows nothing,
 * and it stops when the switch ends. A switch that replaces a shown one
 * shows at once, so that the progress does not blink.
 */
export class SwitchProgress {
  private readonly show: (switching: Switching | undefined) => void
  private running?: {
    switching: Switching
    timer?: ReturnType<typeof setTimeout>
  }
  /** Whether the window shows a switch. */
  private shown = false

  /** @param show - Shows the switch, or none. */
  constructor(show: (switching: Switching | undefined) => void) {
    this.show = show
  }

  /**
   * Starts a switch to the workspace `name`, which replaces the switch that
   * runs.
   *
   * @returns The end of this switch, which does nothing after a newer one.
   */
  start(name: string): () => void {
    this.cancel()
    const running: NonNullable<SwitchProgress['running']> = {
      switching: { name, since: performance.now() },
    }
    this.running = running
    if (this.shown) this.show(running.switching)
    else
      running.timer = setTimeout(() => {
        running.timer = undefined
        this.shown = true
        this.show(running.switching)
      }, PROGRESS_DELAY)
    return () => {
      if (this.running === running) this.stop()
    }
  }

  /** Ends the switch that runs, as a request that is not a switch does. */
  stop(): void {
    this.cancel()
    if (!this.shown) return
    this.shown = false
    this.show(undefined)
  }

  private cancel() {
    clearTimeout(this.running?.timer)
    this.running = undefined
  }
}
