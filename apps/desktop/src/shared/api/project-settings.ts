import { EngineRequestError, listProfiles, readFile } from './engine'

/** The file of the settings of a project, in each of its worktrees. */
export const PROJECT_SETTINGS = '.vvorkflow/settings.json'

/** The settings that a project can have (`docs/architecture.md`, "Settings"). */
export interface ProjectSettings {
  terminalProfile?: string
}

/** The settings of a project in a worktree, and the version of their file. */
interface ProjectFile {
  settings: ProjectSettings
  /** None when the worktree has no such file. */
  version?: string
}

/**
 * Reads the settings of a project from a worktree.
 *
 * @returns No settings when the file is missing. Throws when the file is not
 *   a JSON object, or the engine cannot read it.
 */
export async function readProjectSettings(
  worktree: string,
): Promise<ProjectFile> {
  let text: string
  let version: string
  try {
    ;({ text, version } = await readFile(worktree, PROJECT_SETTINGS))
  } catch (thrown) {
    if (thrown instanceof EngineRequestError && thrown.code === 'notFound')
      return { settings: {} }
    throw thrown
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`${PROJECT_SETTINGS} is not valid JSON.`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    throw new Error(`${PROJECT_SETTINGS} is not a JSON object.`)
  const profile = (parsed as Record<string, unknown>).terminalProfile
  return {
    settings: typeof profile === 'string' ? { terminalProfile: profile } : {},
    version,
  }
}

/** Settings can select a shell reported by the PC. Only a separate user
 * action may select an agent launcher or send a plugin command. */
export async function terminalProfileFromSettings(
  ...preferences: (string | null | undefined)[]
): Promise<string | undefined> {
  const wanted = preferences.filter(
    (name): name is string => !!name && !name.startsWith('vvorkflow/'),
  )
  if (!wanted.length) return undefined
  const shells = await listProfiles()
  return wanted.find((name) => shells.some((shell) => shell.name === name))
}
