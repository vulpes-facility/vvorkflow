/** The box of an editor group on the screen, in CSS pixels. */
export interface GroupBox {
  left: number
  right: number
  top: number
  bottom: number
}

/**
 * The group that Open to the side uses, as in VS Code: of the visible groups
 * on the right of the `active` box that share a part of its height, the
 * nearest one, and of those the one whose top is nearest to its top.
 * None when no group is there, and Open to the side then adds one.
 */
export function rightNeighbor<T>(
  active: GroupBox,
  groups: readonly { group: T; box: GroupBox }[],
): T | undefined {
  // The edges of two groups side by side can differ by a part of a pixel.
  const edge = active.right - 1
  return groups
    .filter(
      ({ box }) =>
        box.right > box.left &&
        box.left >= edge &&
        box.top < active.bottom &&
        box.bottom > active.top,
    )
    .sort(
      (a, b) =>
        a.box.left - b.box.left ||
        Math.abs(a.box.top - active.top) - Math.abs(b.box.top - active.top),
    )[0]?.group
}
