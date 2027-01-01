// oxlint-disable-next-line no-restricted-imports -- Only the block worker parses DOT into data.
import {
  ASTNodeCountExceededError,
  DotSyntaxError,
  parse,
  type AttributeASTNode,
  type CommentASTNode,
  type EdgeTargetASTNode,
  type LiteralASTNode,
} from '@ts-graphviz/ast'
import type { BlockAnswer, JobFor } from './block-renderer'
import { dotPicture, type DotEdge, type DotNode } from './dot-picture'
import { DRAWING_LIMITS } from './drawing-limits'

/** Bound the layout separately. A chain can span the entire drawing. */
const limits = { source: 16_384, nodes: 80, edges: 128, label: 160, lines: 4 }
class Large extends Error {}
class Unsupported extends Error {}

function literal(part: LiteralASTNode) {
  if (part.quoted === 'html')
    throw new Unsupported('The preview does not draw HTML labels in DOT.')
  return part.value
}

type Options = Partial<Record<'label' | 'rankdir' | 'shape' | 'dir', string>>

/** Ignore styling and links. Never pass an attribute map to the layout. */
function options(parts: readonly (AttributeASTNode | CommentASTNode)[]) {
  const result: Options = {}
  for (const part of parts) {
    if (part.type === 'Comment') continue
    const key = literal(part.key)
    const value = literal(part.value)
    switch (key) {
      case 'label':
      case 'rankdir':
      case 'shape':
      case 'dir':
        result[key] = value
        break
      case 'image':
      case 'shapefile':
        throw new Unsupported('The preview does not load images in DOT.')
    }
  }
  return result
}

function label(text: string, name = '') {
  // Check before substitution too. Many copies of a node name can grow.
  if (text.length > limits.label * 2) throw new Large()
  const value = text.replace(/\\([\\nlrN])/g, (_, mark: string) =>
    mark === '\\' ? '\\' : mark === 'N' ? name : '\n',
  )
  if (value.length > limits.label) throw new Large()
  const lines = value.split(/\r?\n/)
  if (lines.length > limits.lines) throw new Large()
  return lines
}

function read(source: string) {
  if (source.length > limits.source) throw new Large()
  const document = parse(source, {
    maxInputSize: limits.source * 4,
    maxNestingDepth: 8,
    maxHtmlNestingDepth: 8,
    maxEdgeChainDepth: limits.edges,
    maxASTNodes: 4096,
  })
  const graph = document.children.find((item) => item.type === 'Graph')
  if (!graph) throw new Unsupported('Give the DOT block a graph or a digraph.')
  const name = graph.id && literal(graph.id)
  if (name && name.length > limits.label) throw new Large()
  const defaults: Record<'Graph' | 'Node' | 'Edge', Options> = {
    Graph: {},
    Node: {},
    Edge: {},
  }
  const nodes = new Map<string, { id: string; attrs: Options }>()
  const edges: { from: string; to: string; attrs: Options }[] = []
  const strict = new Map<string, Options>()
  let remaining = limits.edges

  // Only generated IDs reach the layout library. A DOT name is just text.
  function node(name: string) {
    const found = nodes.get(name)
    if (found) return found
    if (nodes.size >= limits.nodes || name.length > limits.label)
      throw new Large()
    const next = { id: String(nodes.size), attrs: { ...defaults.Node } }
    nodes.set(name, next)
    return next
  }
  function targets(part: EdgeTargetASTNode) {
    const refs = part.type === 'NodeRef' ? [part] : part.children
    return refs.map((ref) => {
      if (ref.port || ref.compass)
        throw new Unsupported('The preview does not draw DOT ports.')
      return node(literal(ref.id)).id
    })
  }

  for (const part of graph.children) {
    switch (part.type) {
      case 'Comment':
        break
      case 'Attribute':
        Object.assign(defaults.Graph, options([part]))
        break
      case 'AttributeList':
        Object.assign(defaults[part.kind], options(part.children))
        break
      case 'Subgraph':
        throw new Unsupported('The preview does not draw DOT subgraphs.')
      case 'Node':
        Object.assign(node(literal(part.id)).attrs, options(part.children))
        break
      case 'Edge': {
        const attrs = options(part.children)
        const [first, ...rest] = part.targets
        let before = targets(first)
        for (const item of rest) {
          const after = targets(item)
          // A strict graph can have many groups of identical pairs.
          remaining -= before.length * after.length
          if (remaining < 0) throw new Large()
          for (const from of before) {
            for (const to of after) {
              const current = { ...defaults.Edge, ...attrs }
              if (graph.strict) {
                const key =
                  !graph.directed && to < from
                    ? `${to}:${from}`
                    : `${from}:${to}`
                const existing = strict.get(key)
                if (existing) {
                  Object.assign(existing, attrs)
                  continue
                }
                strict.set(key, current)
              }
              edges.push({ from, to, attrs: current })
            }
          }
          before = after
        }
      }
    }
  }

  if (!nodes.size) throw new Unsupported('The DOT graph has no nodes.')
  const title = defaults.Graph.label
  const direction = defaults.Graph.rankdir ?? 'TB'
  if (
    direction !== 'LR' &&
    direction !== 'RL' &&
    direction !== 'TB' &&
    direction !== 'BT'
  )
    throw new Unsupported('The DOT direction must be TB, BT, LR or RL.')
  const boxes: DotNode[] = Array.from(nodes, ([name, { id, attrs }]) => ({
    id,
    lines: label(attrs.label ?? name, name),
    shape: nodeShape(attrs.shape),
  }))
  const links: DotEdge[] = edges.map(({ from, to, attrs }) => {
    const dir = attrs.dir ?? (graph.directed ? 'forward' : 'none')
    if (dir !== 'forward' && dir !== 'back' && dir !== 'both' && dir !== 'none')
      throw new Unsupported('The DOT edge has an unknown direction.')
    return {
      from,
      to,
      dir,
      lines: attrs.label ? label(attrs.label) : [],
    }
  })
  return {
    boxes,
    links,
    direction,
    heading: title ? label(title) : [],
    name,
  } as const
}

function nodeShape(shape = 'ellipse'): DotNode['shape'] {
  switch (shape) {
    case 'ellipse':
    case 'circle':
    case 'diamond':
      return shape
    case 'oval':
      return 'ellipse'
    case 'box':
    case 'rect':
    case 'rectangle':
      return 'box'
    default:
      throw new Unsupported('Use a box, ellipse, circle or diamond in DOT.')
  }
}

export function renderDot({ source, colors }: JobFor<'dot'>): BlockAnswer {
  try {
    const markup = dotPicture(read(source), colors)
    if (markup.length > DRAWING_LIMITS.picture) throw new Large()
    return { kind: 'svg', markup }
  } catch (error) {
    if (
      error instanceof Large ||
      error instanceof ASTNodeCountExceededError ||
      (error instanceof DotSyntaxError &&
        error.message.includes('maximum allowed'))
    )
      return {
        kind: 'problem',
        reason: 'limit',
        message: 'The DOT graph is too large.',
      }
    if (error instanceof Unsupported || error instanceof DotSyntaxError)
      return {
        kind: 'problem',
        reason: 'source',
        message: error.message.slice(0, 240),
      }
    throw error
  }
}
