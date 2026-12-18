import {
  EngineRequestError,
  openWorkspace,
  writeWorkspace,
  type Workspace,
  type WorkspaceSettings,
} from '@/shared/api'

type Edit =
  { add: string } | { remove: string } | { settings: WorkspaceSettings }

export class ProfileConflict extends Error {}

/** Replay just this action on the latest list. Never reuse a stale array
 * or settings object when a different client won the write. */
export async function editWorkspace(
  before: Workspace,
  edit: Edit,
  read = openWorkspace,
  write = writeWorkspace,
): Promise<Workspace> {
  let current = before
  for (let attempt = 0; ; attempt++) {
    if (!current.file || current.file !== before.file)
      throw new Error(
        'The workspace file changed location. Reopen it to continue.',
      )
    if (current.version === null)
      throw new Error(
        'Some projects are unavailable to this device. The workspace file is read-only.',
      )
    let { projects, settings } = current
    if ('add' in edit) {
      if (projects.includes(edit.add)) return current
      projects = [...projects, edit.add]
    } else if ('remove' in edit) {
      if (!projects.includes(edit.remove)) return current
      projects = projects.filter((project) => project !== edit.remove)
    } else {
      const wanted = edit.settings.terminalProfile ?? null
      const saved = settings.terminalProfile ?? null
      if (wanted === saved) return current
      if (saved !== (before.settings.terminalProfile ?? null))
        throw new ProfileConflict(
          'The terminal profile changed to “' +
            (saved ?? 'App default') +
            '”. Your choice “' +
            (wanted ?? 'App default') +
            '” was not saved.',
        )
      settings = { ...settings, terminalProfile: wanted ?? undefined }
    }
    try {
      return await write(current.file, projects, settings, current.version)
    } catch (error) {
      if (
        !(error instanceof EngineRequestError && error.code === 'conflict') ||
        !current.version ||
        attempt >= 3
      )
        throw error
      current = await read(current.file)
    }
  }
}
