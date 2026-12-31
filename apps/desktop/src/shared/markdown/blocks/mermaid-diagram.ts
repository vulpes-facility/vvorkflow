// The Mermaid diagrams in the block worker. Only the worker loads this module,
// so the library never runs in the window.
import mermaid, { MermaidError } from 'mermaid'
import type { BlockAnswer, JobFor } from './block-renderer'
import { DRAWING_LIMITS } from './drawing-limits'

/**
 * The types that the preview draws, by their names in the library. A type of a
 * later version stays off until its time and its memory are known
 * (docs/architecture/limits.md, "Block worker").
 */
const types = new Set(
  `flowchart-v2 sequence classDiagram stateDiagram er gantt pie gitGraph
  mindmap timeline quadrantChart xychart architecture sankey journey c4 c4beta
  packet kanban requirement radar treemap treeView ishikawa json zenuml wardley
  cynefin`.split(/\s+/),
)

/** Sets the theme and the limits, which the text of a diagram cannot change. */
const configure = ({
  dark,
  background,
  text,
  line,
}: JobFor<'mermaid'>['colors']) =>
  mermaid.initialize({
    securityLevel: 'strict',
    secure: [
      ...['securityLevel', 'secure', 'maxTextSize', 'maxEdges'],
      ...['theme', 'themeVariables', 'look', 'layout', 'fontFamily'],
    ],
    theme: dark ? 'dark' : 'default',
    themeVariables: {
      background,
      primaryTextColor: text,
      textColor: text,
      lineColor: line,
    },
    output: { cssVariables: false },
    limits: {
      maxSourceLength: DRAWING_LIMITS.source,
      maxNodes: DRAWING_LIMITS.nodes,
      maxEdges: DRAWING_LIMITS.edges,
      maxDepth: DRAWING_LIMITS.depth,
      maxOutputLength: DRAWING_LIMITS.picture,
    },
  })

const problem = (reason: 'source' | 'limit', message: string): BlockAnswer => ({
  kind: 'problem',
  reason,
  message,
})

/** The answer for a source that the library refuses. */
function refusalOf(error: unknown, beforeLayout = false): BlockAnswer {
  if (!(error instanceof MermaidError)) throw error
  const { code, line, shortMessage } = error
  switch (code) {
    case 'SYNTAX':
    case 'SEMANTIC':
      return problem('source', `Line ${line}: ${shortMessage}`.slice(0, 300))
    case 'LIMIT':
      return {
        kind: 'problem',
        reason: 'limit',
        message: 'The diagram is too large.',
        ...(beforeLayout && { beforeLayout: true }),
      }
    case 'UNSUPPORTED_DIAGRAM':
      return problem('source', 'The first line has no type of a diagram.')
    default:
      throw error
  }
}

/** Loads the code for a diagram, and gives the function that draws it. */
export async function loadDiagram({
  source,
  colors,
}: JobFor<'mermaid'>): Promise<() => BlockAnswer | Promise<BlockAnswer>> {
  configure(colors)
  let type: string
  try {
    type = mermaid.detectType(source)
  } catch (error) {
    return () => refusalOf(error)
  }
  if (!types.has(type))
    return () => problem('limit', `The preview does not draw the type ${type}.`)
  await mermaid.preload({ types: [type] })
  return async () => {
    let beforeLayout = true
    try {
      const { parse } = await mermaid.prepare(source)
      // A diagram inside a diagram can have each type.
      if (parse.embeds?.length)
        return problem(
          'limit',
          'The preview does not draw a diagram inside a diagram.',
        )
      beforeLayout = false
      return { kind: 'svg', markup: mermaid.renderSync(source).svg }
    } catch (error) {
      return refusalOf(error, beforeLayout)
    }
  }
}
