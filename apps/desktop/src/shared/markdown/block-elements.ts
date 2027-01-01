/** A node of the HTML tree, as far as this plugin reads and writes it. */
interface HastNode {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

/** The element of each language of a fence that shows as a picture. */
const pictures = new Map([
  ['language-math', 'formula-block'],
  ['language-mermaid', 'diagram'],
  ['language-dot', 'dot-diagram'],
])

/** The element and the source of a block that shows as a picture. */
interface Picture {
  tagName: string
  source: string
}

/** A fence whose language has a picture. */
function pictureFence(node: HastNode): Picture | undefined {
  const [code, ...rest] = node.children ?? []
  const classes = code?.properties?.className
  if (node.tagName !== 'pre' || code?.tagName !== 'code' || rest.length > 0)
    return undefined
  const [tagName] = Array.isArray(classes)
    ? classes.flatMap((name) => pictures.get(String(name).toLowerCase()) ?? [])
    : []
  // The text of a fence ends with a line end, which is not a part of it.
  const source = code.children?.[0]?.value?.replace(/\n$/, '')
  return tagName && source !== undefined ? { tagName, source } : undefined
}

/** A paragraph that is one formula with `$$`. */
function onlyFormula(node: HastNode): Picture | undefined {
  if (node.tagName !== 'p') return undefined
  const parts = node.children?.filter(
    ({ type, value }) => type !== 'text' || /\S/.test(value ?? ''),
  )
  const [formula] = parts ?? []
  const source = formula?.children?.[0]?.value
  return parts?.length === 1 &&
    formula?.tagName === 'formula' &&
    formula.properties?.display === 'block' &&
    source !== undefined
    ? { tagName: 'formula-block', source }
    : undefined
}

/**
 * A rehype plugin. It puts the element `formula-block` in the place of each
 * formula that stands alone: a paragraph with one formula of two dollar signs,
 * and a fence with the language `math`. The other picture fences become
 * diagrams. The text of each element is its source.
 */
export function blockElements() {
  return (tree: HastNode) => {
    const walk = (parent: HastNode) => {
      parent.children = parent.children?.map((node) => {
        const picture = pictureFence(node) ?? onlyFormula(node)
        if (!picture?.source.trim()) {
          walk(node)
          return node
        }
        return {
          type: 'element',
          tagName: picture.tagName,
          properties: {},
          children: [{ type: 'text', value: picture.source }],
        }
      })
    }
    walk(tree)
  }
}
