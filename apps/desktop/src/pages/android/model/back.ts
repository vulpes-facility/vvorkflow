import { onBackButtonPress } from '@tauri-apps/api/app'
import { useEffect, useEffectEvent } from 'react'

/** The current screen owns Back. At the root Android handles the gesture. */
export function useSystemBack(action: (() => void) | undefined) {
  const back = useEffectEvent(() => action?.())
  const enabled = !!action
  useEffect(() => {
    if (!enabled) return
    let active = true
    const listener = onBackButtonPress(() => {
      if (active) back()
    })
    return () => {
      active = false
      void listener.then((l) => l.unregister())
    }
  }, [enabled])
}
