/** A node of the HTML tree, as far as this plugin reads and writes it. */
interface HastNode {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

/** The source of a fence with the language `math`, or else undefined. */
function mathFence(node: HastNode): string | undefined {
  const [code, ...rest] = node.children ?? []
  const classes = code?.properties?.className
  if (node.tagName !== 'pre' || code?.tagName !== 'code' || rest.length > 0)
    return undefined
  const isMath =
    Array.isArray(classes) &&
    classes.some((name) => String(name).toLowerCase() === 'language-math')
  // The text of a fence ends with a line end, which is not a part of it.
  return isMath ? code.children?.[0]?.value?.replace(/\n$/, '') : undefined
}

/** The source of a paragraph that is one formula with `$$`. */
function onlyFormula(node: HastNode): string | undefined {
  if (node.tagName !== 'p') return undefined
  const parts = node.children?.filter(
    ({ type, value }) => type !== 'text' || /\S/.test(value ?? ''),
  )
  const [formula] = parts ?? []
  return parts?.length === 1 &&
    formula?.tagName === 'formula' &&
    formula.properties?.display === 'block'
    ? formula.children?.[0]?.value
    : undefined
}

/**
 * A rehype plugin. It puts the element `formula-block` in the place of each
 * formula that stands alone: a paragraph with one formula of two dollar signs,
 * and a fence with the language `math`. The text of the element is the TeX
 * source.
 */
export function blockElements() {
  return (tree: HastNode) => {
    const walk = (parent: HastNode) => {
      parent.children = parent.children?.map((node) => {
        const source = mathFence(node) ?? onlyFormula(node)
        if (source === undefined || !source.trim()) {
          walk(node)
          return node
        }
        return {
          type: 'element',
          tagName: 'formula-block',
          properties: {},
          children: [{ type: 'text', value: source }],
        }
      })
    }
    walk(tree)
  }
}
