import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo } from 'react'
import { Workbench } from '@/pages/workbench'
import {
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
  const theme = settings.data?.colorTheme ?? 'system'
  const colorScheme = resolveColorScheme(theme, systemScheme)

  useEffect(
    () => applyColorScheme(document.documentElement, colorScheme),
    [colorScheme],
  )

  useEffect(trackWindowFocus, [])

  return <Workbench platform={platform} windowControls={windowControls} />
}
