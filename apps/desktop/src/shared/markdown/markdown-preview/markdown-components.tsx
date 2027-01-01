import { Fence } from './fence'
import type { Components } from 'hast-util-to-jsx-runtime'
import { Diagram } from './diagram/diagram'
import { Formula, FormulaBlock } from './formula'
import { cn } from '@/shared/lib'
import { Checkbox, Heading, Link } from './markdown-elements'
import { MarkdownImage } from './markdown-image'

/**
 * The elements of a document, in the design tokens. `formula`,
 * `formula-block`, `diagram` and `dot-diagram` are the elements of `mathSyntax` and
 * `blockElements`.
 */
export const markdownComponents: Partial<Components> = {
  formula: Formula,
  'formula-block': FormulaBlock,
  diagram: Diagram,
  'dot-diagram': ({ children }) => <Diagram kind="dot">{children}</Diagram>,
  h1: (props) => <Heading level={1} {...props} />,
  h2: (props) => <Heading level={2} {...props} />,
  h3: (props) => <Heading level={3} {...props} />,
  h4: (props) => <Heading level={4} {...props} />,
  h5: (props) => <Heading level={5} {...props} />,
  h6: (props) => <Heading level={6} {...props} />,
  p: ({ node: _node, ...props }) => <p {...props} className="my-3" />,
  a: Link,
  img: MarkdownImage,
  input: Checkbox,
  ul: ({ node: _node, className, ...props }) => (
    <ul
      {...props}
      className={cn(
        'my-3 list-disc pl-6 marker:text-subtle-foreground',
        className?.includes('contains-task-list') && 'list-none pl-1',
      )}
    />
  ),
  ol: ({ node: _node, ...props }) => (
    <ol
      {...props}
      className="my-3 list-decimal pl-6 marker:text-muted-foreground"
    />
  ),
  li: ({ node: _node, ...props }) => (
    <li
      {...props}
      className="my-1 rounded-sm pl-1 outline-none focus:ring-1 focus:ring-ring [&>ol]:my-1 [&>ul]:my-1"
    />
  ),
  blockquote: ({ node: _node, ...props }) => (
    <blockquote
      {...props}
      className="my-4 border-l-2 border-input pl-4 text-muted-foreground"
    />
  ),
  hr: ({ node: _node }) => <hr className="my-8 border-border" />,
  pre: ({ node: _node, ...props }) => (
    <pre
      {...props}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- The block scrolls inside itself, and the keyboard can reach it (SC 2.1.1).
      tabIndex={0}
      className="my-4 overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs leading-normal outline-none focus-visible:ring-1 focus-visible:ring-ring [&_code]:bg-transparent [&_code]:p-0 [&_code]:[font-size:inherit]"
    />
  ),
  code: ({ children, className }) => (
    <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-[length:var(--vv-code-size)]">
      {className?.startsWith('language-') && typeof children === 'string' ? (
        <Fence language={className.slice(9)} text={children} />
      ) : (
        children
      )}
    </code>
  ),
  table: ({ node: _node, ...props }) => (
    <div
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- The table scrolls inside itself, so that the page does not (SC 1.4.10), and the keyboard can reach it.
      tabIndex={0}
      className="my-4 overflow-x-auto rounded-md outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <table {...props} className="w-max min-w-full border-collapse text-sm" />
    </div>
  ),
  th: ({ node: _node, ...props }) => (
    <th
      {...props}
      className="border border-border bg-muted px-3 py-1.5 text-left font-semibold"
    />
  ),
  td: ({ node: _node, ...props }) => (
    <td {...props} className="border border-border px-3 py-1.5 align-top" />
  ),
  section: ({ node: _node, ...props }) => (
    <section
      {...props}
      className={cn(
        'data-footnotes' in props && 'mt-10 border-t border-border pt-2',
      )}
    />
  ),
}
