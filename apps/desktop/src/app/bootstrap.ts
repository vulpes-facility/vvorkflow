import type { QueryClient } from '@tanstack/react-query'
import {
  seedEngineDisplay,
  type Bootstrap,
  type BaseStatus,
} from '@/shared/api'
import {
  applyColorScheme,
  resolveColorScheme,
  systemColorScheme,
} from '@/shared/lib'

/** Seed this page before observers mount. A snapshot never supplies an
 * action or the answer to a live request. */
export async function seedDesktop(
  cache: QueryClient,
  root: HTMLElement,
  read: (changed: (status: BaseStatus) => void) => Promise<Bootstrap>,
  layout: { setState: (next: NonNullable<Bootstrap['layout']>) => void },
) {
  const status = ['base-status']
  const changed = (value: BaseStatus) => cache.setQueryData(status, value)
  const initial = await read(changed).catch(() => undefined)
  // A channel update can overtake the reply, including retirement.
  if (!cache.getQueryData(status)) changed(initial?.status ?? 'unavailable')
  if (!initial) return
  const { settings, engines, display, overlays } = initial
  cache.setQueryData(['settings'], settings)
  cache.setQueryData(['engines'], engines)
  for (const key of [
    'agent-home',
    'agent-programs',
    'local-access',
    'terminal-profiles',
  ])
    cache.setQueryDefaults([key], { gcTime: Infinity })
  if (display) {
    cache.setQueryDefaults(['display'], { gcTime: Infinity })
    cache.setQueryData(['display'], { display, overlays })
    seedEngineDisplay(cache, initial)
  }
  if (initial.layout) layout.setState(initial.layout)
  applyColorScheme(
    root,
    resolveColorScheme(settings.colorTheme, systemColorScheme()),
  )
}
