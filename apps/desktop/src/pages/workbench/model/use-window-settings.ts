import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect } from 'react'
import { settingsKey, settingsQuery } from '@/shared/api'
import type { ZoomStep } from '@/shared/text-size'
import type { NoticeSource } from './notices'
import {
  applySettingsPatch,
  settingsPatch,
  type Settings,
  type SettingsPatch,
  type SettingsSource,
} from './settings'
import { zoomWindow } from './zoom'

/**
 * The settings of the window from `source`, which a change of another
 * window or of the app core reads again, and the changes of the window.
 */
export function useWindowSettings(
  source: SettingsSource | undefined,
  reportError: (source: NoticeSource, reason: unknown) => void,
) {
  const queryCache = useQueryClient()
  const settings = useQuery({
    ...settingsQuery(() => source!.read()),
    enabled: source !== undefined,
  })
  useEffect(
    () =>
      source?.subscribe?.(
        () => void queryCache.invalidateQueries({ queryKey: settingsKey }),
      ),
    [source, queryCache],
  )
  // The window sends only what it changes, which the app core applies to
  // the settings of now (docs/architecture/workbench.md, "Settings", rule 2).
  const patchSettings = useCallback(
    (patch: SettingsPatch) => {
      const current = queryCache.getQueryData<Settings>(settingsKey)
      if (!source || !current) return
      const next = applySettingsPatch(current, patch)
      const change = settingsPatch(current, next)
      if (Object.keys(change).length === 0) return
      queryCache.setQueryData(settingsKey, next)
      // The settings source keeps the order of the writes of the window.
      void source.write(change).catch((error: unknown) => {
        reportError('Window', error)
        void queryCache.invalidateQueries({ queryKey: settingsKey })
      })
    },
    [queryCache, reportError, source],
  )
  /** Zooms all the windows, by the setting that each one reads. */
  const zoomWindows = useCallback(
    (step: ZoomStep) => {
      const current = queryCache.getQueryData<Settings>(settingsKey)
      if (current)
        patchSettings({
          windowZoom: zoomWindow(current.windowZoom ?? 0, step) || null,
        })
    },
    [patchSettings, queryCache],
  )
  return { settings, patchSettings, zoomWindows }
}
