/**
 * The updates of the app (`docs/conventions/release.md`): the version of an
 * update, and its install, which starts the app again.
 */
export interface UpdateSource {
  /** The version of an update, or `null` when there is none. */
  check: () => Promise<string | null>
  /** Installs the update; the app starts again, so the promise does not resolve. */
  install: () => Promise<void>
}
