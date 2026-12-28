import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { Workbench } from '@/pages/workbench'
import {
  baseStatus,
  currentWindowControls,
  isTauri,
  readSettings,
  settingsQuery,
  trackWindowFocus,
} from '@/shared/api'
import {
  applyColorScheme,
  detectPlatform,
  resolveColorScheme,
  useSystemColorScheme,
} from '@/shared/lib'

export function App() {
  const platform = useMemo(() => detectPlatform(navigator.userAgent), [])
  const windowControls = useMemo(() => currentWindowControls(), [])
  const systemScheme = useSystemColorScheme()
  const settings = useQuery({
    ...settingsQuery(readSettings),
    enabled: isTauri(),
  })
  const base = useSyncExternalStore(baseStatus.subscribe, baseStatus.get)
  const baseProblem =
    base === 'retired'
      ? 'A newer engine took over. Relaunch vvorkflow to continue.'
      : base === 'unavailable'
        ? 'The local engine is unavailable.'
        : undefined
  const theme = settings.data?.colorTheme ?? 'system'
  const colorScheme = resolveColorScheme(theme, systemScheme)

  useEffect(
    () => applyColorScheme(document.documentElement, colorScheme),
    [colorScheme],
  )

  useEffect(trackWindowFocus, [])

  return (
    <Workbench
      baseProblem={baseProblem}
      platform={platform}
      windowControls={windowControls}
    />
  )
}
