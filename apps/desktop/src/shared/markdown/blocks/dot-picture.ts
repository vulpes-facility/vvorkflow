// oxlint-disable-next-line no-restricted-imports -- Only the DOT renderer in the block worker uses Dagre for layout.
import {
  Graph,
  layout,
  type EdgeLabel,
  type GraphLabel,
  type NodeLabel,
  type Point,
} from '@dagrejs/dagre'
import type { DiagramColors } from './block-renderer'

export interface DotNode {
  id: string
  shape: 'ellipse' | 'circle' | 'diamond' | 'box'
  lines: string[]
}

export interface DotEdge {
  from: string
  to: string
  lines: string[]
  dir: 'forward' | 'back' | 'both' | 'none'
}

interface Drawing {
  name?: string
  heading: string[]
  boxes: DotNode[]
  links: DotEdge[]
  direction: 'LR' | 'RL' | 'TB' | 'BT'
}

const escapeText = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
function coordinate(n: number | undefined): number {
  if (n === undefined || !Number.isFinite(n))
    throw new Error('Incomplete DOT layout.')
  return Math.round(n * 10) / 10
}

const pairs = (points: Point[]) =>
  points.map(({ x, y }) => `${coordinate(x)},${coordinate(y)}`).join(' ')
const lineHeight = 20

// A worker has no DOM. Reserve two columns for a wide character.
function measure(lines: string[]) {
  let width = 0
  for (const line of lines) {
    let columns = 0
    for (const char of line) columns += char.charCodeAt(0) < 128 ? 1 : 2
    width = Math.max(width, columns * 9)
  }
  return { width, height: lines.length * lineHeight }
}

function size(node: DotNode) {
  const label = measure(node.lines)
  const width = Math.max(66, label.width + 32)
  const height = label.height + 22
  switch (node.shape) {
    case 'circle': {
      const side = Math.ceil(Math.hypot(width - 12, height - 6))
      return { width: side, height: side, shape: 'ellipse' }
    }
    case 'ellipse':
      return { width: width * 1.25, height: height * 1.25, shape: 'ellipse' }
    case 'diamond':
      return { width: width * 1.6, height: height * 1.75, shape: 'diamond' }
    default:
      return { width, height, shape: 'box' }
  }
}

type Box = NodeLabel & Point

/** Dagre ends a line on a rectangle. Continue to the outline of this node. */
function outline(box: Box, end: Point): Point {
  if (box.shape === 'box') return end
  const x = end.x - box.x
  const y = end.y - box.y
  const u = (2 * x) / box.width
  const v = (2 * y) / box.height
  const scale =
    box.shape === 'diamond' ? Math.abs(u) + Math.abs(v) : Math.hypot(u, v)
  return { x: box.x + x / scale, y: box.y + y / scale }
}

function shape({ x, y, width, height, shape }: Box) {
  const w = width / 2
  const h = height / 2
  if (shape === 'ellipse')
    return `<ellipse cx="${coordinate(x)}" cy="${coordinate(y)}" rx="${w}" ry="${h}"/>`
  if (shape === 'diamond') {
    const points = pairs([
      { x, y: y - h },
      { x: x + w, y },
      { x, y: y + h },
      { x: x - w, y },
    ])
    return `<polygon points="${points}"/>`
  }
  return `<rect x="${coordinate(x - w)}" y="${coordinate(y - h)}" width="${width}" height="${height}" rx="6"/>`
}

function text(lines: string[], x: number, y: number) {
  const top = y - ((lines.length - 1) * lineHeight) / 2
  return lines
    .map((line, i) => {
      const baseline = coordinate(top + i * lineHeight)
      // Like Graphviz, keep each space after the first with a nonbreaking
      // space. WebViews can collapse a run even with xml:space.
      const label = escapeText(line).replace(
        / {2,}/g,
        (spaces) => ' ' + '\u00a0'.repeat(spaces.length - 1),
      )
      return `<text xml:space="preserve" x="${coordinate(x)}" y="${baseline}" dominant-baseline="central">${label}</text>`
    })
    .join('')
}

function arrow(tip: Point, from: Point) {
  const dx = tip.x - from.x
  const dy = tip.y - from.y
  const length = Math.hypot(dx, dy)
  if (!length) return ''
  const back = (offset: number) => ({
    x: tip.x - (10 * dx - offset * dy) / length,
    y: tip.y - (10 * dy + offset * dx) / length,
  })
  return `<polygon points="${pairs([tip, back(4), back(-4)])}"/>`
}

/** Only coordinates, fixed shapes, token colors and escaped text reach SVG. */
export function dotPicture(
  { name, heading, boxes, links, direction }: Drawing,
  colors: DiagramColors,
) {
  const graph = new Graph<GraphLabel, NodeLabel, EdgeLabel>({
    multigraph: true,
  })
  graph.setGraph({
    rankdir: direction,
    marginx: 14,
    marginy: 14,
    nodesep: 28,
    edgesep: 22,
    ranksep: 48,
  })
  for (const node of boxes) graph.setNode(node.id, size(node))
  const box = (id: string) => graph.node(id) as Box
  const routes = links.map(({ from, to, lines }, index) => {
    const { width, height } = measure(lines)
    const key = `edge${index}`
    const label = {
      width: lines.length ? width + 12 : 0,
      height: height ? height + 6 : 0,
    }
    if (from !== to) {
      graph.setEdge(from, to, { ...label, labelpos: 'c' }, key)
      return () => graph.edge(from, to, key)
    }
    // Dagre can leave the ends of a self-loop outside the node. Include
    // its label in the layout and join the two legs at that label.
    graph.setNode(key, label)
    graph.setEdge(from, key, {})
    graph.setEdge(key, to, {})
    return () => {
      const middle = box(key)
      const out = graph.edge(from, key).points!
      const back = graph.edge(key, to).points!
      return {
        ...middle,
        points: [...out.slice(0, -1), middle, ...back.slice(1)],
      }
    }
  })
  layout(graph)

  const bounds = graph.graph()
  const diagramWidth = coordinate(bounds.width)
  const title = measure(heading)
  const width = Math.max(diagramWidth, title.width + 24)
  const above = heading.length ? title.height + 10 : 0
  const height = coordinate(bounds.height) + above
  const paper = colors.background ?? 'Canvas'
  const ink = colors.text ?? 'CanvasText'
  const line = colors.line ?? ink
  const paths: string[] = []
  const labels: string[] = []
  const nodes: string[] = []
  links.forEach(({ from, to, lines, dir }, i) => {
    const edge = routes[i]!()
    const points = edge.points
    if (!points || points.length < 2) throw new Error('Incomplete DOT edge.')
    const last = points.length - 1
    points[0] = outline(box(from), points[0]!)
    points[last] = outline(box(to), points[last]!)
    paths.push(`<polyline fill="none" points="${pairs(points)}"/>`)
    if (dir === 'forward' || dir === 'both')
      paths.push(arrow(points[last]!, points[last - 1]!))
    if (dir === 'back' || dir === 'both')
      paths.push(arrow(points[0]!, points[1]!))
    if (lines.length) {
      const x = coordinate(edge.x)
      const y = coordinate(edge.y)
      const w = coordinate(edge.width)
      const h = coordinate(edge.height)
      labels.push(
        `<rect x="${x - w / 2}" y="${y - h / 2}" width="${w}" height="${h}" fill="${paper}"/>`,
        text(lines, x, y),
      )
    }
  })
  for (const node of boxes) {
    const position = box(node.id)
    nodes.push(shape(position))
    labels.push(text(node.lines, position.x, position.y))
  }
  const alt = heading.join(' ') || name || 'DOT graph'
  return [
    `<svg viewBox="0 0 ${width} ${height}"><title>${escapeText(alt)}</title>`,
    `<g font-family="monospace" font-size="14" text-anchor="middle" fill="${ink}">`,
    text(heading, width / 2, above / 2),
    `<g transform="translate(${(width - diagramWidth) / 2} ${above})">`,
    `<g stroke="${line}" stroke-width="1.6" stroke-linejoin="round" fill="${line}">`,
    ...paths,
    `<g fill="${paper}">`,
    ...nodes,
    '</g></g>',
    ...labels,
    '</g></g></svg>',
  ].join('')
}
