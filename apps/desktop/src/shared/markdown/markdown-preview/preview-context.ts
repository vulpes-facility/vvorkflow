import { createContext, useContext } from 'react'
import type { ColorScheme } from '@/shared/lib'
import type { ImageHost } from '../image-view'
import type { Nearness } from './nearness'

/** What the elements of a document read from the preview that holds them. */
export interface PreviewState extends ImageHost {
  /** The color scheme that the page shows. */
  scheme: ColorScheme
  /** The scroll region of the preview. */
  region: React.RefObject<HTMLDivElement | null>
  /** A prefix for the ids of the footnotes, so that two previews do not share an id. */
  prefix: string
  onImageError?: (path: string) => void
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
