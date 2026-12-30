/**
 * The most weight that the formulas of one document can have together
 * (`markupWeight`), so that a change of the width does not stop the window.
 */
const documentWeight = 20_000

interface Claim {
  weight: number
  tell: (room: boolean) => void
}

/** Shares the weight that a document can have between its formulas. */
export class WeightBudget {
  private left: number
  private readonly waiting = new Set<Claim>()

  constructor(weight = documentWeight) {
    this.left = weight
  }

  /**
   * Takes the weight of a formula, and tells whether the document has room
   * for it, at once and again when another formula gives its weight back.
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
