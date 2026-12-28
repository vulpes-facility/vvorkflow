import { createContext, useContext } from 'react'
import type { Nearness } from './nearness'

/** What the elements of a document read from the preview that holds them. */
export interface PreviewState {
  /** The scroll region of the preview. */
  region: React.RefObject<HTMLDivElement | null>
  /** A prefix for the ids of the footnotes, so that two previews do not share an id. */
  prefix: string
  touch: boolean
  remoteImages: boolean
  resolveImage?: (path: string) => string | undefined
  onOpenLink?: (url: string) => void
  /** Which images are near the visible part of the preview. */
  nearness?: Nearness
}

export const PreviewContext = createContext<PreviewState | null>(null)

/** The state of the preview that holds the element. */
export function usePreview(): PreviewState {
  const state = useContext(PreviewContext)
  if (!state) throw new Error('This element belongs in a MarkdownPreview.')
  return state
}
