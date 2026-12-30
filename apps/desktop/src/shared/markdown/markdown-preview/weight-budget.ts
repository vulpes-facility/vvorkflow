import { useLayoutEffect, useState, useSyncExternalStore } from 'react'

interface Claim {
  weight: number
  tell: (room: boolean) => void
}

/** Shares the weight that a document can have between its blocks. */
export class WeightBudget {
  private left: number
  private readonly waiting = new Set<Claim>()
  private readonly watchers = new Set<() => void>()

  constructor(weight: number) {
    this.left = weight
  }

  /**
   * Takes the weight of a block, and tells whether the document has room for
   * it, at once and again when another block gives its weight back.
   *
   * @returns The function that gives the weight back.
   */
  take(weight: number, tell: (room: boolean) => void): () => void {
    const claim = { weight, tell }
    this.waiting.add(claim)
    this.share()
    if (this.waiting.has(claim)) tell(false)
    return () => {
      if (!this.waiting.delete(claim)) this.left += weight
      this.share()
    }
  }

  /** Whether a block waits for room. */
  readonly crowded = () => this.waiting.size > 0

  /** Calls `changed` when `crowded` can be another one, until the return. */
  readonly watch = (changed: () => void) => {
    this.watchers.add(changed)
    return () => {
      this.watchers.delete(changed)
    }
  }

  private share() {
    for (const claim of this.waiting) {
      if (claim.weight > this.left) continue
      this.waiting.delete(claim)
      this.left -= claim.weight
      claim.tell(true)
    }
    for (const changed of [...this.watchers]) changed()
  }
}

/** The budgets of a document. */
export interface Budgets {
  formulas: WeightBudget
  diagrams: WeightBudget
}

export const documentBudgets = (): Budgets => ({
  // `markupWeight`, so that a change of the width does not stop the window.
  formulas: new WeightBudget(20_000),
  // The characters of the pictures that are near the visible part. Each one
  // takes about 60 bytes in the memory of the window.
  diagrams: new WeightBudget(1_000_000),
})

/** What a budget told for a weight. */
interface Told {
  weight: number
  room: boolean
}

/**
 * What the budget told last for a block; undefined before that. The answer for
 * a new weight comes before the paint, so a block that makes no element
 * without room never makes one for nothing.
 */
export function useRoom(
  budget: WeightBudget,
  weight: number | undefined,
): Told | undefined {
  const [told, setTold] = useState<Told>()
  useLayoutEffect(
    () =>
      weight === undefined
        ? undefined
        : budget.take(weight, (room) => setTold({ weight, room })),
    [budget, weight],
  )
  return weight === undefined ? undefined : told
}

/** Whether a block of the document waits for room in this budget. */
export const useCrowded = (budget: WeightBudget) =>
  useSyncExternalStore(budget.watch, budget.crowded)
