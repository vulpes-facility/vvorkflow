import { useMemo, useState } from 'react'
import type { BlockAnswer, BlockJob } from '../../blocks/block-renderer'
import type { ImageSize } from '../../image-size'
import { BlockFrame } from '../block-frame'
import { usePreview } from '../preview-context'
import { textOf, useBlock } from '../use-block'
import { useRoom } from '../weight-budget'
import { diagramColors } from './diagram-colors'
import { diagramPicture, type DiagramPicture } from './diagram-picture'

/** The largest height of a diagram in the document, in pixels. */
const maxHeight = 720

const limit = (message: string): BlockAnswer => ({
  kind: 'problem',
  reason: 'limit',
  message,
})
const refusal = limit('The picture has a part that the preview does not show.')
const crowded = limit('Too many large diagrams are near this one.')

/** The box of a picture, which shrinks to the width of the document. */
const boxOf = ({ width, height }: ImageSize) => ({
  width: Math.min(width, (maxHeight * width) / height),
  aspectRatio: width / height,
})

/** The picture of a block, and what the window made of its last answer. */
interface Drawn {
  /** The SVG text of the last answer. */
  markup?: string
  /** Whether the window refused that answer. */
  refused?: boolean
  /** The last picture, or only its size while the block is far away. */
  picture?: ImageSize & Partial<DiagramPicture>
}

/** A diagram that stands alone, from a fence with the language `mermaid`. */
export function Diagram({ children }: { children?: React.ReactNode }) {
  const source = textOf(children)
  const { scheme, budgets, onOpenDrawing } = usePreview()
  const [element, setElement] = useState<Element | null>(null)
  const job = useMemo<BlockJob>(
    () => ({ kind: 'mermaid', source, colors: diagramColors(scheme) }),
    [source, scheme],
  )
  const { answer: rendered, near, retry } = useBlock(job, element)
  const markup = rendered?.kind === 'svg' ? rendered.markup : undefined
  // The last picture stays while the user types or changes the theme. Far
  // from the visible part, only its size stays, which gives its memory back.
  const [drawn, setDrawn] = useState<Drawn>({})
  if (near && markup !== undefined && drawn.markup !== markup) {
    const picture = diagramPicture(markup)
    setDrawn({ markup, refused: !picture, picture: picture ?? drawn.picture })
  } else if (!near && drawn.markup !== undefined) {
    const { picture } = drawn
    setDrawn({
      picture: picture && { width: picture.width, height: picture.height },
    })
  }

  const { url: made, title, ...size } = drawn.picture ?? { width: 0, height: 0 }
  const room = useRoom(budgets.diagrams, made?.length)
  // An image without room goes before the paint, and has not loaded then.
  const url = room === false ? undefined : made
  let answer = rendered
  if (drawn.refused && drawn.markup === markup) answer = refusal
  else if (room === false) answer = crowded
  const name = title ?? 'Diagram'
  let picture: React.ReactNode
  if (url !== undefined)
    picture = (
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- The image takes no input: it only starts no drag.
      <img
        src={url}
        alt={name}
        style={boxOf(size)}
        decoding="async"
        draggable={false}
        onDragStart={(event) => event.preventDefault()}
        onError={() => setDrawn({ markup: drawn.markup, refused: true })}
        className="mx-auto h-auto max-w-full"
      />
    )
  else if (drawn.picture && (made || answer?.kind !== 'problem'))
    picture = <div style={boxOf(size)} className="mx-auto max-w-full" />
  return (
    <BlockFrame
      name="Diagram"
      source={source}
      answer={answer}
      retry={retry}
      place={setElement}
      picture={picture}
      onOpen={
        url !== undefined && onOpenDrawing
          ? () => onOpenDrawing({ url, name })
          : undefined
      }
    />
  )
}
