import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cn } from '../src/shared/lib/utils'

// `cn` merges the classes of a component with the classes of its caller: a
// later class of a group replaces an earlier one. It has to know the names of
// the theme of the app, or it reads a name of the theme as a class of
// another group (docs/conventions/design.md, "Tokens").
const css = readFileSync(
  join(import.meta.dirname, '../src/app/styles/index.css'),
  'utf8',
)
const theme = /@theme inline \{([^}]*)\}/.exec(css)?.[1] ?? ''

/** The names of a namespace of the theme, such as `ui` of `--text-ui`. */
function names(namespace: string) {
  return [
    ...theme.matchAll(new RegExp(`--${namespace}-([\\w-]+?)\\s*:`, 'g')),
  ].flatMap(([, name]) => (name.includes('--') ? [] : [name]))
}

/**
 * Each namespace of the theme, with a standard class of the same group, and
 * a class of another group with the same prefix, which stays.
 */
const groups = [
  {
    namespace: 'text',
    prefix: 'text',
    standard: 'text-sm',
    other: 'text-red-500',
  },
  // A color of the theme, such as the tone of a file icon, replaces the
  // color of a component, and keeps its font size.
  {
    namespace: 'color',
    prefix: 'text',
    standard: 'text-black',
    other: 'text-sm',
  },
  {
    namespace: 'shadow',
    prefix: 'shadow',
    standard: 'shadow-sm',
    other: 'shadow-red-500',
  },
  { namespace: 'spacing', prefix: 'h', standard: 'h-4' },
  { namespace: 'container', prefix: 'max-w', standard: 'max-w-sm' },
  { namespace: 'tracking', prefix: 'tracking', standard: 'tracking-wide' },
  { namespace: 'radius', prefix: 'rounded', standard: 'rounded-full' },
  {
    namespace: 'font',
    prefix: 'font',
    standard: 'font-serif',
    other: 'font-bold',
  },
]

describe('cn', () => {
  it('reads the theme of the app', () => {
    expect(names('text')).toContain('ui')
  })

  it.each(groups)(
    'merges each name of the $namespace theme in its group',
    ({ namespace, prefix, standard, other }) => {
      for (const name of names(namespace)) {
        const custom = `${prefix}-${name}`
        expect(cn(standard, custom)).toBe(custom)
        expect(cn(custom, standard)).toBe(standard)
        if (other) expect(cn(other, custom)).toBe(`${other} ${custom}`)
      }
    },
  )
})
