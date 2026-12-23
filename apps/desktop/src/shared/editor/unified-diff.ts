/**
 * The options of `unifiedMergeView` for a read-only unified diff, on the
 * desktop and on Android: no merge controls, the change gutter, the changed
 * text, and unchanged lines far from a change in a collapsed region.
 */
export const unifiedDiffOptions = {
  mergeControls: false,
  gutter: true,
  highlightChanges: true,
  collapseUnchanged: { margin: 3, minSize: 4 },
} as const
