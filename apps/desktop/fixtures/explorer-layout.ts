// The story starts with a known roster. Real writes use the native settings file.
import {
  moveBeside,
  type ExplorerPreference,
} from '../src/pages/workbench/model/explorer-layout'
import type { SettingsSource } from '../src/pages/workbench'
import type { SampleRepository } from './repositories'
import { sampleSettings } from './settings'

export function explorerSettings(
  workspace: string,
  projects: SampleRepository[],
  hidden: boolean,
): SettingsSource {
  const settings = sampleSettings()
  let explorerViews: ExplorerPreference[] = projects.map((repo, index) => ({
    engine: 'local',
    workspace,
    repository: repo.project!,
    rows: repo.worktrees.map(({ path }, at) => ({
      path,
      hidden: hidden && index === 0 && at > 0,
    })),
  }))
  return {
    ...settings,
    read: async () => ({ ...(await settings.read()), explorerViews }),
    async editExplorer(changes) {
      for (const change of changes) {
        const { action } = change
        explorerViews = explorerViews.map((view) => {
          if (change.repository !== view.repository || action.kind === 'sync')
            return view
          const rows =
            action.kind === 'visibility'
              ? view.rows.map((row) =>
                  row.path === action.path
                    ? { ...row, hidden: action.hidden }
                    : row,
                )
              : moveBeside(
                  view.rows.map((row) => row.path),
                  action,
                ).map((path) => view.rows.find((row) => row.path === path)!)
          return { ...view, rows }
        })
      }
    },
  }
}
