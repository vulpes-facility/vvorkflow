import { onBackButtonPress } from '@tauri-apps/api/app'
import { useEffect, useEffectEvent } from 'react'

/** The layers over the screen, such as a menu, from the oldest to the newest. */
const layers: (() => void)[] = []

/**
 * The current screen owns Back. At the root Android handles the gesture.
 * Back first closes the newest layer over the screen.
 */
export function useSystemBack(action: (() => void) | undefined) {
  const back = useEffectEvent(() => action?.())
  const enabled = !!action
  useEffect(() => {
    if (!enabled) return
    let active = true
    const listener = onBackButtonPress(() => {
      if (!active) return
      const layer = layers.at(-1)
      if (layer) layer()
      else back()
    })
    return () => {
      active = false
      void listener.then((l) => l.unregister())
    }
  }, [enabled])
}

/**
 * A layer over the screen while `close` is set, such as a menu: Back closes
 * it before the screen takes Back.
 */
export function useBackLayer(close: (() => void) | undefined) {
  const run = useEffectEvent(() => close?.())
  const open = !!close
  useEffect(() => {
    if (!open) return
    const layer = () => run()
    layers.push(layer)
    return () => {
      layers.splice(layers.indexOf(layer), 1)
    }
  }, [open])
}
