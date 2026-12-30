import { useLayoutEffect, useState } from 'react'

interface Claim {
  weight: number
  tell: (room: boolean) => void
}

/** Shares the weight that a document can have between its blocks. */
export class WeightBudget {
  private left: number
  private readonly waiting = new Set<Claim>()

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
      if (this.waiting.delete(claim)) return
      this.left += weight
      this.share()
    }
  }

  private share() {
    for (const claim of this.waiting) {
      if (claim.weight > this.left) continue
      this.waiting.delete(claim)
      this.left -= claim.weight
      claim.tell(true)
    }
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
  diagrams: new WeightBudget(1_500_000),
})

/**
 * Whether the document has room for a block of this weight; undefined for no
 * weight, and until the budget tells, which is before the paint. So a block
 * with no room never makes its elements.
 */
export function useRoom(
  budget: WeightBudget,
  weight: number | undefined,
): boolean | undefined {
  const [told, setTold] = useState<{ weight: number; room: boolean }>()
  useLayoutEffect(
    () =>
      weight === undefined
        ? undefined
        : budget.take(weight, (room) => setTold({ weight, room })),
    [budget, weight],
  )
  return weight !== undefined && told?.weight === weight ? told.room : undefined
}
