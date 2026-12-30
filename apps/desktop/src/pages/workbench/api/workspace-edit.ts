import {
  EngineRequestError,
  openWorkspace,
  writeWorkspace,
  type Workspace,
  type WorkspaceSettings,
} from '@/shared/api'
import { moveBeside, type RowMove } from '../model/explorer-layout'

type Edit =
  | { add: string }
  | { remove: string }
  | { move: RowMove; group: string[] }
  | { settings: WorkspaceSettings }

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
    if (
      'move' in edit &&
      (!current.version ||
        current.projects.length !== before.projects.length ||
        current.projects.some((path, i) => path !== before.projects[i]))
    )
      throw new Error(
        'The workspace changed. Check the current project order and try again.',
      )
    if (current.version === null)
      throw new Error(
        'Some projects are unavailable to this device. The workspace file is read-only.',
      )
    let { projects, settings } = current
    if ('move' in edit) {
      projects = moveBeside(projects, edit.move, edit.group)
      if (projects.every((path, i) => path === current.projects[i]))
        return current
    } else if ('add' in edit) {
      if (projects.includes(edit.add)) return current
      projects = [...projects, edit.add]
    } else if ('remove' in edit) {
      if (!projects.includes(edit.remove)) return current
      projects = projects.filter((project) => project !== edit.remove)
    } else {
      // The patch contains only the keys that the user changed. An explicit
      // undefined clears one override. A retry keeps other clients' edits.
      let changed = false
      for (const key of Object.keys(
        edit.settings,
      ) as (keyof WorkspaceSettings)[]) {
        const wanted = edit.settings[key] ?? null
        const saved = settings[key] ?? null
        if (wanted === saved) continue
        if (saved !== (before.settings[key] ?? null)) {
          const names = {
            terminalProfile: 'terminal profile',
            editorWordWrap: 'word wrap setting',
            editorTabSize: 'tab size',
            editorWhitespace: 'whitespace setting',
          }
          throw new ProfileConflict(
            'The ' +
              names[key] +
              ' changed to “' +
              (saved ?? 'App default') +
              '”. Your choice “' +
              (wanted ?? 'App default') +
              '” was not saved.',
          )
        }
        changed = true
      }
      if (!changed) return current
      settings = { ...settings, ...edit.settings }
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
