import { createElement } from 'react'
import { mathElements } from './math-elements'

/** The props of a formula from the worker. */
export interface MathViewProps {
  /** The MathML text, which `mathElements` checks. */
  markup: string
  /** The TeX source, which is the text alternative. */
  source: string
  display: boolean
  /** What shows for a text with something outside the lists. */
  fallback: React.ReactNode
}

/** A formula. The first one loads this module, with the font of all of them. */
export default function MathView({
  markup,
  source,
  display,
  fallback,
}: MathViewProps) {
  const content = mathElements(markup)
  if (content === undefined) return fallback
  // The types of React do not know the elements of MathML.
  return createElement(
    'math',
    {
      display: display ? 'block' : undefined,
      alttext: source,
      className: 'font-math',
    },
    content,
  )
}
