import type { QueryClient } from '@tanstack/react-query'
import {
  seedDisplay,
  enginesKey,
  settingsKey,
  type Bootstrap,
  type BaseStatus,
} from '@/shared/api'
import {
  applyColorScheme,
  resolveColorScheme,
  systemColorScheme,
  type Store,
} from '@/shared/lib'

/** Seed this page before observers mount. A snapshot never supplies an
 * action or the answer to a live request. */
export async function seedDesktop(
  cache: QueryClient,
  root: HTMLElement,
  read: (changed: (status: BaseStatus) => void) => Promise<Bootstrap>,
  status: Store<BaseStatus | undefined>,
  layout: { setState: (next: NonNullable<Bootstrap['layout']>) => void },
) {
  const initial = await read(status.set).catch(() => undefined)
  // A channel update can overtake the reply, including retirement.
  if (!status.get()) status.set(initial?.status ?? 'unavailable')
  if (!initial) return
  const { settings, engines } = initial
  cache.setQueryData(settingsKey, settings)
  cache.setQueryData(enginesKey, engines)
  seedDisplay(initial)
  if (initial.layout) layout.setState(initial.layout)
  applyColorScheme(
    root,
    resolveColorScheme(settings.colorTheme, systemColorScheme()),
  )
}
