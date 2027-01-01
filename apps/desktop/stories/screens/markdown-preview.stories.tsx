import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { diagrams, oneDiagram } from '../../fixtures/diagrams'
import { fakeBlocks, formulas } from '../../fixtures/formulas'
import {
  everything,
  hostileFootnotes,
  hostile,
  longLines,
  missingImagesDocument,
  rawImagesDocument,
  remoteImagesDocument,
} from '../../fixtures/markdown'
import { DrawingDialog, type Drawing } from '../../src/shared/image-viewer'
import {
  type LocalImage,
  MarkdownPreview,
  type MarkdownPreviewProps,
  useMarkdown,
} from '../../src/shared/markdown'

/** The preview of a Markdown text, which the stories give as an arg. */
function TextPreview({
  text,
  ...props
}: Omit<MarkdownPreviewProps, 'markdown'> & { text: string }) {
  const markdown = useMarkdown(text)
  const [drawing, setDrawing] = useState<Drawing>()
  if (!markdown) return null
  return (
    <>
      <MarkdownPreview
        {...props}
        markdown={markdown}
        onOpenDrawing={setDrawing}
      />
      <DrawingDialog drawing={drawing} onClose={() => setDrawing(undefined)} />
    </>
  )
}

/** What the stories record, for the e2e test to read. */
interface Recorded {
  openedLinks?: string[]
  allowCalls?: number
}
const recorded = globalThis as Recorded

/** The sample media of Storybook as the image at a path of the document. */
const sampleImage = (path: string, name: string): LocalImage => ({
  kind: 'url',
  url: `/media/${name}`,
  path,
})

const localImages = new Set(['photo.jpg', 'transparent.png'])

/** Serves a local image of the document from the sample media of Storybook. */
function resolveImage(path: string): LocalImage {
  const name = path.split('/').pop() ?? ''
  return localImages.has(name)
    ? sampleImage(path, name)
    : { kind: 'missing', problem: 'notFound', path }
}

/** Gives a different reason for each image of the missing images. */
function missingImage(written: string): LocalImage {
  if (written.startsWith('../'))
    return { kind: 'missing', problem: 'outside', path: written }
  const path = written.replace('./', 'docs/')
  const name = path.split('/').pop()
  if (name === 'broken.png') return sampleImage(path, 'broken.png')
  const problem =
    name === 'private.png'
      ? 'denied'
      : name === 'folder.png'
        ? 'unreadable'
        : name === 'report.pdf'
          ? 'unsupported'
          : 'notFound'
  return { kind: 'missing', problem, path }
}

const meta = {
  title: 'Screens/MarkdownPreview',
  component: TextPreview,
  decorators: [
    (Story) => (
      <div style={{ height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
  args: {
    text: everything,
    remoteImages: false,
    resolveImage,
    onAllowRemoteImages: () => {
      recorded.allowCalls = (recorded.allowCalls ?? 0) + 1
    },
    onOpenLink: (url) => {
      recorded.openedLinks = [...(recorded.openedLinks ?? []), url]
    },
  },
} satisfies Meta<typeof TextPreview>

export default meta
type Story = StoryObj<typeof meta>

/** A document with every element, in the dark theme. */
export const Document: Story = {}

/** The same document in the light theme. */
export const DocumentLight: Story = { globals: { colorScheme: 'light' } }

/**
 * Remote images with `remoteImages` false: each one is a placeholder with its
 * host, no request goes out, and the button at the top allows them.
 */
export const RemoteBlocked: Story = {
  args: { text: remoteImagesDocument('https://images.example.com') },
}

/**
 * The same document with the remote images allowed. The images come from the
 * origin of Storybook, so that the screen capture needs no network.
 */
export const RemoteAllowed: Story = {
  args: { remoteImages: true },
  render: (args) => (
    <TextPreview
      {...args}
      text={remoteImagesDocument(globalThis.location.origin)}
    />
  ),
}

/** The place of each image that does not show tells the reason and the path. */
export const MissingImages: Story = {
  args: { text: missingImagesDocument, resolveImage: missingImage },
}

/** The same document in the light theme. */
export const MissingImagesLight: Story = {
  ...MissingImages,
  globals: { colorScheme: 'light' },
}

/** The reasons at 320 CSS pixels wide: a long path wraps in its place. */
export const MissingImages320: Story = { ...MissingImages }

/** The images of raw HTML, with the sizes and the dark image that it gives. */
export const RawImages: Story = { args: { text: rawImagesDocument } }

/** The same document in the light theme, with the other image of the logo. */
export const RawImagesLight: Story = {
  ...RawImages,
  globals: { colorScheme: 'light' },
}

/** The same document at 320 CSS pixels wide: each image shrinks to its line. */
export const RawImages320: Story = { ...RawImages }

/** The formulas in lines, alone, in a fence and in a table, and two errors. */
export const Formulas: Story = { args: { text: formulas } }

/** The same document in the light theme. */
export const FormulasLight: Story = {
  ...Formulas,
  globals: { colorScheme: 'light' },
}

/** The formulas at 320 CSS pixels wide: a wide one scrolls inside itself. */
export const Formulas320: Story = { ...Formulas }

/** A formula whose worker gives the MathML text of `markup`. */
export const FormulaMarkup: StoryObj<{ markup: string }> = {
  args: { markup: '<math><mi>x</mi></math>' },
  render: ({ markup }) => (
    <TextPreview
      text={'In a line $x$ of text.\n\n$$x$$'}
      remoteImages={false}
      blocks={fakeBlocks({ kind: 'mathml', markup, weight: 1 })}
    />
  ),
}

/** Diagrams of some types, a type with no picture, and a mistake. */
export const Diagrams: Story = { args: { text: diagrams } }

/** The same document in the light theme. */
export const DiagramsLight: Story = {
  ...Diagrams,
  globals: { colorScheme: 'light' },
}

/** The diagrams at 320 CSS pixels wide: each one shrinks to its line. */
export const Diagrams320: Story = { ...Diagrams }

/** A diagram whose worker gives the SVG text of `markup`. */
export const DiagramMarkup: StoryObj<{ markup: string }> = {
  args: {
    markup:
      '<svg viewBox="0 0 2000 1000"><title>Two boxes</title><rect width="900" height="1000" fill="#888"/><rect x="1100" width="900" height="1000" fill="#888"/></svg>',
  },
  render: ({ markup }) => (
    <TextPreview
      // A new text starts with no earlier picture.
      key={markup}
      text={oneDiagram('flowchart LR')}
      remoteImages={false}
      blocks={fakeBlocks({ kind: 'svg', markup })}
    />
  ),
}

/** A hostile document: raw HTML, scripts, and unsafe schemes have no effect. */
export const Hostile: Story = { args: { text: hostile } }

/** The document at 320 CSS pixels wide (WCAG 2.2 SC 1.4.10). */
export const Reflow320: Story = {}

/** Long lines at 320 CSS pixels wide: text wraps, and tables and code scroll inside themselves. */
export const LongLines320: Story = { args: { text: longLines } }

/**
 * Two previews with the same footnote labels on one page: their ids do not
 * collide, and a footnote link moves only its own preview.
 */
export const TwoPreviews: Story = {
  args: { text: hostileFootnotes },
  render: (args) => (
    <div
      style={{ display: 'grid', gridTemplateRows: '1fr 1fr', height: '100vh' }}
    >
      <div style={{ minHeight: 0 }}>
        <TextPreview {...args} />
      </div>
      <div style={{ minHeight: 0 }}>
        <TextPreview {...args} />
      </div>
    </div>
  ),
}

function ImageUrlChangeDemo(args: React.ComponentProps<typeof TextPreview>) {
  const [good, setGood] = useState(false)
  return (
    <div style={{ height: '100vh' }}>
      <button type="button" onClick={() => setGood(true)}>
        Fix the image
      </button>
      <div style={{ height: '80vh' }}>
        <TextPreview
          {...args}
          resolveImage={(path) =>
            sampleImage(path, good ? 'photo.jpg' : 'broken.png')
          }
        />
      </div>
    </div>
  )
}

/**
 * The URL of an image changes after it failed: the new URL gets a new try.
 * The button gives the preview a working URL.
 */
export const ImageUrlChange: Story = {
  args: { text: '![A photo](./photo.jpg)' },
  render: (args) => <ImageUrlChangeDemo {...args} />,
}
