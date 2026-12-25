import { useCallback, useEffect, useState } from 'react'
import {
  defaultTerminalFontSize,
  zoomTerminal,
  zoomedFontSize,
  type ZoomStep,
} from '@/shared/terminal-font'
import { saveTerminalZoom, savedTerminalZoom } from '../api/terminal-zoom'

/**
 * The font size of the terminals of this device and its zoom
 * (docs/architecture/android.md, "Terminals and recovery"): the steps of one
 * pixel of the desktop zoom from the default font size, which the device
 * keeps for each terminal that opens later and after a restart.
 */
export function useTerminalZoom() {
  const [base] = useState(defaultTerminalFontSize)
  // A saved zoom out of the range of the sizes takes the nearest size.
  const [steps, setSteps] = useState(
    () => zoomedFontSize(base, savedTerminalZoom()) - base,
  )
  useEffect(() => saveTerminalZoom(steps), [steps])
  const zoom = useCallback(
    (step: ZoomStep) => setSteps((steps) => zoomTerminal(base, steps, step)),
    [base],
  )
  return { fontSize: zoomedFontSize(base, steps), zoom }
}
