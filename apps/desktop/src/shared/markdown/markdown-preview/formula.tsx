import { lazy, Suspense, useLayoutEffect, useMemo, useState } from 'react'
import { ErrorMark } from '@/shared/ui'
import type { BlockAnswer, BlockJob } from '../blocks/block-renderer'
import { BlockFrame } from './block-frame'
import { canRetry, problemText } from './block-problem'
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
  // The budget tells the room for each weight before the paint. Until then
  // there is no answer, so a formula with no room never makes its elements.
  const [told, setTold] = useState<{ weight: number; room: boolean }>()
  useLayoutEffect(
    () =>
      weight === undefined
        ? undefined
        : budget.take(weight, (room) => setTold({ weight, room })),
    [budget, weight],
  )
  if (weight === undefined) return { answer, retry }
  if (told?.weight !== weight) return { answer: undefined, retry }
  return { answer: told.room ? answer : tooMany, retry }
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
  const { touch } = usePreview()
  const [element, setElement] = useState<Element | null>(null)
  const { answer, retry } = useFormula(source, block, element)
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
      {answer?.kind === 'problem' && !touch && (
        <ErrorMark
          label={canRetry(answer) ? 'Draw again' : 'Formula error'}
          message={problemText(answer)}
          onClick={canRetry(answer) ? retry : undefined}
          className="inline-flex align-middle"
        />
      )}
      {/* A touch opens no tooltip. */}
      {answer?.kind === 'problem' && touch && (
        <span role="alert" className="ml-1 text-xs text-destructive">
          {problemText(answer)}
          {canRetry(answer) && (
            <button
              type="button"
              onClick={retry}
              className="min-h-12 px-2 align-middle underline outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              Draw again
            </button>
          )}
        </span>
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
          <Suspense fallback={code}>
            <MathView
              markup={last.answer.markup}
              source={last.source}
              display
              fallback={code}
            />
          </Suspense>
        )
      }
    />
  )
}
