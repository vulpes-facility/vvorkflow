import { onBackButtonPress } from '@tauri-apps/api/app'
import { useEffect, useEffectEvent } from 'react'

/** The layers over the screen, such as a menu, from the oldest to the newest. */
const layers: (() => void)[] = []
let screen: (() => void) | undefined
let listener: ReturnType<typeof onBackButtonPress> | undefined

/** A layer can be open on the list of PCs, where Back normally exits the app. */
function syncListener() {
  if (!screen && !layers.length) {
    void listener?.then((registration) => registration.unregister())
    listener = undefined
  } else if (!listener) {
    const current = onBackButtonPress(() => {
      // Cleanup can run before Android confirms the registration.
      if (listener !== current) return
      const back = layers.at(-1) ?? screen
      back?.()
    })
    listener = current
  }
}

/**
 * The current screen owns Back. At the root Android handles the gesture.
 * Back first closes the newest layer over the screen.
 */
export function useSystemBack(action: (() => void) | undefined) {
  const back = useEffectEvent(() => action?.())
  const enabled = !!action
  useEffect(() => {
    if (!enabled) return
    screen = () => back()
    syncListener()
    return () => {
      screen = undefined
      syncListener()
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
    syncListener()
    return () => {
      layers.splice(layers.indexOf(layer), 1)
      syncListener()
    }
  }, [open])
}
