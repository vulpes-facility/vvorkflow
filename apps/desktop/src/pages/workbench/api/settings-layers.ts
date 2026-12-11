import { useQueries, useQueryClient } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import type { ExplorerRepository } from '../model/explorer'
import type { SettingsLayer } from '../model/settings'
import {
  createDirectory,
  deleteEntry,
  EngineRequestError,
  readFile,
  writeFile,
  type Workspace,
  type WorkspaceSettings,
} from '@/shared/api'

/** The file of the settings of a project, in each of its worktrees. */
const PROJECT_SETTINGS = '.vvorkflow/settings.json'

/** The settings that a project can have (`docs/architecture.md`, "Settings"). */
interface ProjectSettings {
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
async function readProjectSettings(worktree: string): Promise<ProjectFile> {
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

/**
 * Writes the settings of a project to a worktree, over the version that the
 * last read gave. The file is there only when the project has a setting.
 */
async function writeProjectSettings(
  worktree: string,
  settings: ProjectSettings,
  version: string | undefined,
) {
  if (settings.terminalProfile === undefined) {
    if (version !== undefined) await deleteEntry(worktree, PROJECT_SETTINGS)
    return
  }
  const text = `${JSON.stringify(settings, null, 2)}\n`
  if (version !== undefined) {
    await writeFile(worktree, PROJECT_SETTINGS, text, version)
    return
  }
  await createDirectory(worktree, '.vvorkflow').catch((thrown: unknown) => {
    // The folder is there already.
    if (!(thrown instanceof EngineRequestError && thrown.code === 'conflict'))
      throw thrown
  })
  await writeFile(worktree, PROJECT_SETTINGS, text)
}

/** The worktree of a repository that the window works on. */
function worktreeOf(repository: ExplorerRepository): string | undefined {
  const { worktrees } = repository
  return (worktrees.find((worktree) => worktree.current) ?? worktrees[0])?.path
}

/** Whether `folder` is `worktree`, or in it. */
function inside(folder: string, worktree: string): boolean {
  return (
    folder === worktree ||
    folder.startsWith(`${worktree}/`) ||
    folder.startsWith(`${worktree}\\`)
  )
}

/**
 * The layers of the settings under the app (`docs/architecture.md`,
 * "Settings"): the current workspace, when it has a workspace file, and each
 * project of it, from `.vvorkflow/settings.json` of its worktree.
 *
 * @returns The layers for the Settings tab, and the terminal profiles of
 *   the layers for a new terminal in a folder: that of the project of the
 *   folder, then that of the workspace.
 */
export function useSettingsLayers(
  workspace: Workspace | undefined,
  repositories: ExplorerRepository[],
  writeSettings: ((settings: WorkspaceSettings) => Promise<void>) | undefined,
) {
  const queryClient = useQueryClient()
  const projects = useMemo(
    () =>
      repositories.flatMap((repository) => {
        const worktree = worktreeOf(repository)
        return worktree ? [{ name: repository.name, worktree }] : []
      }),
    [repositories],
  )
  // The kept profile of each project, which stays the same object while the
  // answers do not change.
  const kept = useQueries({
    queries: projects.map(({ worktree }) => ({
      queryKey: ['project-settings', worktree],
      queryFn: () => readProjectSettings(worktree),
    })),
    combine: (results) =>
      results.map(({ data }) => data?.settings.terminalProfile ?? null),
  })

  const workspaceProfile = workspace?.settings.terminalProfile ?? null
  const layers: SettingsLayer[] = [
    ...(workspace?.file && writeSettings
      ? [
          {
            id: 'workspace',
            label: `Workspace ${workspace.name}`,
            terminalProfile: workspaceProfile,
            setTerminalProfile: (profile: string | null) =>
              writeSettings({
                ...workspace.settings,
                terminalProfile: profile ?? undefined,
              }),
          },
        ]
      : []),
    ...projects.map(({ name, worktree }, index) => ({
      id: `project\0${worktree}`,
      label: `Project ${name}`,
      terminalProfile: kept[index] ?? null,
      setTerminalProfile: async (profile: string | null) => {
        // A new read, so that the write goes over the file as it is.
        const now = await readProjectSettings(worktree)
        await writeProjectSettings(
          worktree,
          { ...now.settings, terminalProfile: profile ?? undefined },
          now.version,
        )
        await queryClient.invalidateQueries({
          queryKey: ['project-settings', worktree],
        })
      },
    })),
  ]

  const profilesFor = useCallback(
    (folder: string | undefined): (string | null)[] => {
      const index =
        folder === undefined
          ? -1
          : projects.findIndex(({ worktree }) => inside(folder, worktree))
      return [kept[index] ?? null, workspaceProfile]
    },
    [projects, kept, workspaceProfile],
  )
  return { layers, profilesFor }
}
