/**
 * The limits of a diagram. The library checks the first ones itself, and no
 * document can change them. The window checks the picture.
 */
export const DRAWING_LIMITS = {
  /** The characters of the source. */
  source: 50_000,
  nodes: 1_000,
  edges: 1_000,
  /** How deep the groups of a diagram go. */
  depth: 50,
  /** The characters of the SVG. */
  picture: 200_000,
  /** How deep the elements of the SVG go. */
  elements: 200,
  /** The dashes and the spaces of all lines together. */
  dashes: 300_000,
  /** The shortest pattern of dashes, in units of the picture. */
  pattern: 1,
  /** The widths of all lines together, in units of the picture. */
  widths: 50_000,
  /** The longest side of the picture, in pixels. */
  side: 8_000,
}
