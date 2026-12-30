import { lazy, Suspense, useLayoutEffect, useMemo, useState } from 'react'
import { ErrorMark } from '@/shared/ui'
import type { BlockAnswer, BlockJob } from '../blocks/block-renderer'
import { BlockFrame } from './block-frame'
import { problemText } from './block-problem'
import { usePreview } from './preview-context'
import { useBlock } from './use-block'

const MathView = lazy(() => import('./math/math-view'))

type Mathml = Extract<BlockAnswer, { kind: 'mathml' }>
const tooMany: BlockAnswer = {
  kind: 'problem',
  reason: 'limit',
  message: 'The formulas of the document have too many parts.',
}

/** The state of a formula, inside the limit of its document. */
function useFormula(source: string, display: boolean, element: Element | null) {
  const { budget } = usePreview()
  const job = useMemo<BlockJob>(
    () => ({ kind: 'math', source, display }),
    [source, display],
  )
  const { answer, retry } = useBlock(job, element)
  const weight = answer?.kind === 'mathml' ? answer.weight : undefined
  const [room, setRoom] = useState(true)
  // Before the paint, so that a formula with no room never shows.
  useLayoutEffect(() => {
    if (weight === undefined) return
    const giveBack = budget.take(weight)
    setRoom(giveBack !== undefined)
    return giveBack
  }, [budget, weight])
  return { answer: weight === undefined || room ? answer : tooMany, retry }
}

const textOf = (children: React.ReactNode) =>
  typeof children === 'string' ? children : ''

/** A formula in a line of text. */
export function Formula({
  display,
  children,
}: {
  display?: string
  children?: React.ReactNode
}) {
  const source = textOf(children)
  const block = display === 'block'
  const [element, setElement] = useState<Element | null>(null)
  const { answer } = useFormula(source, block, element)
  const code = (
    <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-[length:var(--vv-code-size)]">
      {source}
    </code>
  )
  return (
    <span ref={setElement}>
      {answer?.kind === 'mathml' ? (
        <Suspense fallback={code}>
          <MathView
            markup={answer.markup}
            source={source}
            display={block}
            fallback={code}
          />
        </Suspense>
      ) : (
        code
      )}
      {answer?.kind === 'problem' && (
        <ErrorMark
          label="Formula error"
          message={problemText(answer)}
          className="inline-flex align-middle"
        />
      )}
    </span>
  )
}

/** A formula that stands alone. */
export function FormulaBlock({ children }: { children?: React.ReactNode }) {
  const source = textOf(children)
  const [element, setElement] = useState<Element | null>(null)
  const { answer, retry } = useFormula(source, true, element)
  // The last formula, which stays while the user types.
  const [last, setLast] = useState<{ answer: Mathml; source: string }>()
  if (answer?.kind === 'mathml' && last?.answer !== answer)
    setLast({ answer, source })
  const code = <code className="font-mono text-xs">{source}</code>
  return (
    <BlockFrame
      name="Formula"
      source={source}
      answer={answer}
      retry={retry}
      place={setElement}
      picture={
        last && (
          <div className="overflow-x-auto py-1">
            <Suspense fallback={code}>
              <MathView
                markup={last.answer.markup}
                source={last.source}
                display
                fallback={code}
              />
            </Suspense>
          </div>
        )
      }
    />
  )
}
