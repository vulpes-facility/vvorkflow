import { onBackButtonPress } from '@tauri-apps/api/app'
import { useEffect, useEffectEvent } from 'react'

type BackAction = () => void
type Listen = (back: BackAction) => Promise<{ unregister(): Promise<void> }>

/** Android handles Back at the root unless a layer is open over the PCs. */
export function createBackStack(listen: Listen) {
  const screens: BackAction[] = []
  const layers: BackAction[] = []
  let listener: ReturnType<Listen> | undefined

  return (kind: 'screen' | 'layer', action: BackAction) => {
    const stack = kind === 'screen' ? screens : layers
    const run = () => action()
    stack.push(run)
    if (!listener) {
      const current = listen(() => {
        // Cleanup can run before Android confirms the registration.
        if (listener !== current) return
        const back = layers.at(-1) ?? screens.at(-1)
        back?.()
      })
      listener = current
    }
    return () => {
      const index = stack.indexOf(run)
      if (index === -1) return
      stack.splice(index, 1)
      if (screens.length || layers.length) return
      void listener?.then((registration) => registration.unregister())
      listener = undefined
    }
  }
}

const push = createBackStack(onBackButtonPress)

function useBackAction(
  kind: 'screen' | 'layer',
  action: BackAction | undefined,
) {
  const back = useEffectEvent(() => action?.())
  const enabled = !!action
  useEffect(() => {
    if (enabled) return push(kind, () => back())
  }, [enabled, kind])
}

/** The most recently mounted screen takes Back after all layers close. */
export function useSystemBack(action: BackAction | undefined) {
  useBackAction('screen', action)
}

/** Back closes the newest layer, such as a menu, before leaving a screen. */
export function useBackLayer(close: BackAction | undefined) {
  useBackAction('layer', close)
}
