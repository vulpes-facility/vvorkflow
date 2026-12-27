import { skipToken, useQuery } from '@tanstack/react-query'
import { useEffect, useMemo } from 'react'
import { Workbench } from '@/pages/workbench'
import {
  type BaseStatus,
  currentWindowControls,
  isTauri,
  readSettings,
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
    queryKey: ['settings'],
    queryFn: readSettings,
    enabled: isTauri(),
  })
  const base = useQuery<BaseStatus>({
    queryKey: ['base-status'],
    queryFn: skipToken,
  })
  const baseProblem =
    base.data === 'retired'
      ? 'A newer engine took over. Relaunch vvorkflow to continue.'
      : base.data === 'unavailable'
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
