import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo } from 'react'
import { Workbench } from '@/pages/workbench'
import {
  currentWindowControls,
  isTauri,
  onWindowEvent,
  readSettings,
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

  // A native window can get focus while its WebView has no focused element.
  // Deliver that activation to the page once, even with many terminal tabs.
  useEffect(() => {
    if (isTauri())
      return onWindowEvent('tauri://focus', () =>
        window.dispatchEvent(new Event('vvorkflow-window-focus')),
      )
  }, [])

  return <Workbench platform={platform} windowControls={windowControls} />
}
