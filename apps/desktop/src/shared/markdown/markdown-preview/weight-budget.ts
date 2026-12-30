/**
 * The most weight that the formulas of one document can have together
 * (`markupWeight`), so that a change of the width does not stop the window.
 */
const documentWeight = 30_000

/** Counts the weight of the formulas that a preview shows. */
export class WeightBudget {
  private left: number

  constructor(weight = documentWeight) {
    this.left = weight
  }

  /**
   * Takes the weight of a formula.
   *
   * @returns The function that gives it back, or undefined when the document
   *   has no room for the formula.
   */
  take(weight: number): (() => void) | undefined {
    if (weight > this.left) return undefined
    this.left -= weight
    return () => {
      this.left += weight
    }
  }
}
