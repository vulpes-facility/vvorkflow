import { useMemo, useState } from 'react'
import type { BlockAnswer, BlockJob } from '../../blocks/block-renderer'
import type { ImageSize } from '../../image-size'
import { BlockFrame, maxBlockHeight } from '../block-frame'
import { usePreview } from '../preview-context'
import { textOf, useBlock } from '../use-block'
import { useCrowded, useRoom } from '../weight-budget'
import { diagramColors } from './diagram-colors'
import { diagramPicture, type DiagramPicture } from './diagram-picture'

const limit = (message: string): BlockAnswer => ({
  kind: 'problem',
  reason: 'limit',
  message,
})
const refusal = limit('The picture has a part that the preview does not show.')
const noRoom = limit('The diagrams of the document are too large together.')

/** The box of a picture, which shrinks to the width of the document. */
const boxOf = ({ width, height }: ImageSize) => ({
  width: Math.min(width, (maxBlockHeight * width) / height),
  aspectRatio: width / height,
})

/** The picture of a block, and what the window made of its last answer. */
interface Drawn {
  /** The SVG text of the last answer. */
  markup?: string
  /** Whether the window refused that answer. */
  refused?: boolean
  /** The last picture. */
  picture?: DiagramPicture
}

/** The same controls and picture budget for each diagram language. */
export function Diagram({
  children,
  kind = 'mermaid',
}: {
  children?: React.ReactNode
  kind?: 'mermaid' | 'dot'
}) {
  const source = textOf(children)
  const { scheme, budgets, onOpenDrawing } = usePreview()
  const [element, setElement] = useState<Element | null>(null)
  const job = useMemo<BlockJob>(
    () => ({ kind, source, colors: diagramColors(scheme) }),
    [kind, source, scheme],
  )
  // The last picture stays while the user types or changes the theme. It also
  // stays far from the visible part: a browser gives the memory of a picture
  // back late, so a picture that comes again with each scroll would add up.
  const [drawn, setDrawn] = useState<Drawn>({})
  const room = useRoom(budgets.diagrams, drawn.picture?.url.length)?.room
  // One more diagram would only take the time of the worker.
  const full = useCrowded(budgets.diagrams) && !room
  const { answer: rendered, retry } = useBlock(job, element, full)
  const markup = rendered?.kind === 'svg' ? rendered.markup : undefined
  if (markup !== undefined && drawn.markup !== markup) {
    const picture = diagramPicture(markup)
    setDrawn({ markup, refused: !picture, picture: picture ?? drawn.picture })
  }

  const picture = room ? drawn.picture : undefined
  let answer = drawn.refused && drawn.markup === markup ? refusal : rendered
  if (full && answer?.kind !== 'problem') answer = noRoom
  const name = picture?.title ?? 'Diagram'
  return (
    <BlockFrame
      name="Diagram"
      source={source}
      answer={answer}
      retry={retry}
      place={setElement}
      picture={
        picture && (
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- The image takes no input: it only starts no drag.
          <img
            src={picture.url}
            alt={name}
            style={boxOf(picture)}
            decoding="async"
            draggable={false}
            onDragStart={(event) => event.preventDefault()}
            onError={() => setDrawn({ markup: drawn.markup, refused: true })}
            className="mx-auto h-auto max-w-full"
          />
        )
      }
      onOpen={
        picture && onOpenDrawing
          ? () => onOpenDrawing({ url: picture.url, name })
          : undefined
      }
    />
  )
}
