import { createContext, useContext } from 'react'
import type { Drawing } from '@/shared/image-viewer'
import type { ColorScheme } from '@/shared/lib'
import type { ImageHost } from '../image-view'
import type { BlockRenderer } from '../blocks/block-renderer'
import type { Nearness } from './nearness'
import type { WeightBudget } from './weight-budget'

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
  onOpenDrawing?: (drawing: Drawing) => void
  /** Which images, formulas and diagrams are near the visible part of the preview. */
  nearness?: Nearness
  /** Renders the formulas and the diagrams. */
  blocks: BlockRenderer
  /** How many parts the formulas of the document can still have. */
  budget: WeightBudget
}

export const PreviewContext = createContext<PreviewState | null>(null)

/** The state of the preview that holds the element. */
export function usePreview(): PreviewState {
  const state = useContext(PreviewContext)
  if (!state) throw new Error('This element belongs in a MarkdownPreview.')
  return state
}
