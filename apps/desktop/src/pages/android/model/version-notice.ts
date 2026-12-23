import { z } from 'zod'

/**
 * The update notice of the Android app (docs/architecture/android.md,
 * "Update notice"). The app core compares the version of the app with the
 * latest release. A PC of another protocol refuses `hello` with both
 * protocols, which tell the side that is behind; with the same protocol the
 * two sides work together, whatever their releases.
 */
export type VersionNotice =
  | { kind: 'current' }
  | {
      kind: 'release' | 'phone-behind' | 'pc-behind'
      /** The release that the notice opens, or none for the list of releases. */
      tag?: string
      /** The notice that Dismiss hides until its versions change. */
      key: string
    }

// The answer of `check_release`: the tag of a newer release, or null.
const newer = z
  .string()
  .regex(/^v\d+\.\d+\.\d+$/)
  .nullable()
// The refusal of `hello` (docs/architecture/protocol.md, rule 3).
const differ = /^The protocols differ: client (\d+), engine (\d+)\./

export function versionNotice({
  release,
  failure,
  dismissed,
}: {
  /** The answer of `check_release`: none while it runs, or after it failed. */
  release?: unknown
  /** The failure of the last connection to a PC. */
  failure?: unknown
  /** The key of the notice that the user dismissed. */
  dismissed?: string
}): VersionNotice {
  const checked = newer.safeParse(release)
  const tag = (checked.success && checked.data) || undefined
  const text =
    typeof failure === 'string'
      ? failure
      : failure instanceof Error
        ? failure.message
        : ''
  const [, client = 0, engine = 0] = (differ.exec(text) ?? []).map(Number)
  const notice: VersionNotice =
    engine > client
      ? { kind: 'phone-behind', tag, key: `phone-behind ${client} ${engine}` }
      : engine < client
        ? { kind: 'pc-behind', tag, key: `pc-behind ${client} ${engine}` }
        : tag
          ? { kind: 'release', tag, key: `release ${tag}` }
          : { kind: 'current' }
  return notice.kind !== 'current' && notice.key === dismissed
    ? { kind: 'current' }
    : notice
}
