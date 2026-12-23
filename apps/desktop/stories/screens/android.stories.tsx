import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import { AndroidApp, AndroidTerminal } from '../../src/pages/android'
import {
  phoneIPC,
  phoneSession,
  phoneTerminal,
  phoneWindowsSession,
} from '../../fixtures/android'

const meta = {
  title: 'Screens/Android',
  component: AndroidApp,
  beforeEach: (context) =>
    phoneIPC(
      context.parameters.saved !== false,
      context.parameters.readOnly === true,
      context.parameters.release as string | null | undefined,
    ),
  decorators: [
    (Story) => (
      <div className="flex h-dvh min-h-0 flex-col bg-background">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AndroidApp>

export default meta
type Story = StoryObj<typeof meta>

export const Pair: Story = {
  parameters: { saved: false },
  globals: { colorScheme: 'light' },
}
export const Computers: Story = {}
/** The question before Studio Mac goes, with its unsaved drafts. */
export const ComputersForget: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      await canvas.findByRole('button', { name: 'Forget Studio Mac' }),
    )
    await canvas.findByText(/unsaved drafts/)
  },
}
/** A newer release, in the row below the PCs. */
export const ComputersUpdate: Story = { parameters: { release: 'v0.17.0' } }
/** A PC of a newer protocol refuses the connection. */
export const ComputersOldApp: Story = {
  parameters: { release: null },
  play: async ({ canvas, userEvent }) => {
    window.phoneLink!.refusal =
      'The protocols differ: client 18, engine 19. Update the older one.'
    await userEvent.click(
      await canvas.findByRole('button', { name: /^Studio Mac / }),
    )
    await canvas.findByText('Update this app')
  },
}
export const Workspaces: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      await canvas.findByRole('button', { name: /Studio Mac 100/ }),
    )
    await canvas.findByText('atlas-api')
  },
}
export const Files: Story = {
  globals: { colorScheme: 'light' },
  play: async (context) => {
    await Workspaces.play!(context)
    await context.userEvent.click(await context.canvas.findByText('atlas-api'))
    await context.canvas.findByText('README.md')
  },
}
/** Quick Open lists the files of the workspace before a text. */
export const QuickOpen: Story = {
  play: async (context) => {
    await Files.play!(context)
    await context.userEvent.click(
      await context.canvas.findByRole('button', { name: 'Quick Open' }),
    )
    await context.canvas.findByText('한국어-안내.md')
  },
}
/** Quick Open of a workspace with two worktrees, which it can take one of. */
export const QuickOpenWorktrees: Story = {
  play: async (context) => {
    await Files.play!(context)
    window.phoneLink!.projects([
      '/home/alex/projects/atlas-api',
      '/home/alex/projects/atlas-web',
    ])
    await context.userEvent.click(
      await context.canvas.findByRole('button', { name: 'Quick Open' }),
    )
    await context.canvas.findByRole('combobox', { name: 'Worktree' })
  },
}
/** The text search of the workspace, with the matches of two files. */
export const Search: Story = {
  play: async (context) => {
    await Files.play!(context)
    const { canvas, userEvent } = context
    await userEvent.click(
      await canvas.findByRole('button', { name: /^Search$/ }),
    )
    await userEvent.type(
      await canvas.findByRole('searchbox', { name: 'Text to find' }),
      'RETRY_DELAY_MS{Enter}',
    )
    await canvas.findByText('3 results in 2 files.')
  },
}
/** The changed files of the workspace, with the marks of the Explorer. */
export const Changes: Story = {
  play: async (context) => {
    await Files.play!(context)
    await context.userEvent.click(
      await context.canvas.findByRole('button', { name: 'Changes' }),
    )
    await context.canvas.findByText('old-guide.md')
  },
}
/** The unified diff of a changed file, read-only. */
export const Diff: Story = {
  play: async (context) => {
    await Changes.play!(context)
    await context.userEvent.click(
      await context.canvas.findByText('job-queue.ts'),
    )
    await context.canvas.findByRole('textbox', {
      name: 'Changes of job-queue.ts',
    })
  },
}
export const Markdown: Story = {
  play: async (context) => {
    await Files.play!(context)
    const { canvas, userEvent } = context
    await userEvent.click(await canvas.findByText('README.md'))
    await canvas.findByRole('textbox', { name: 'README.md' })
    await userEvent.click(
      await canvas.findByRole('button', { name: 'Preview' }),
    )
    await canvas.findByRole('heading', { name: 'Atlas API' })
  },
}
export const Editor: Story = {
  play: async (context) => {
    await Files.play!(context)
    await context.userEvent.click(await context.canvas.findByText('src'))
    await context.userEvent.click(
      await context.canvas.findByText('job-queue.ts'),
    )
    await context.canvas.findByRole('textbox', { name: 'job-queue.ts' })
  },
}
export const ReadOnly: Story = {
  ...Editor,
  parameters: { readOnly: true },
  globals: { colorScheme: 'light' },
}
export const Terminal: Story = {
  render: () => (
    <AndroidTerminal
      session={phoneSession}
      info={phoneTerminal}
      back={fn()}
      offline={false}
    />
  ),
}
/** A terminal of a PC on Windows, whose shell asks for win32 input records. */
export const TerminalWindows: Story = {
  render: () => (
    <AndroidTerminal
      session={phoneWindowsSession}
      info={{ ...phoneTerminal, folder: 'C:\\Users\\alex\\atlas-api' }}
      back={fn()}
      offline={false}
    />
  ),
}

// The same screens in landscape (`docs/conventions/design.md`, "Android"),
// which the screen capture shows at the size of a phone on its side.
export const PairLandscape: Story = { ...Pair }
export const ComputersLandscape: Story = { ...Computers }
export const ComputersForgetLandscape: Story = { ...ComputersForget }
export const ComputersUpdateLandscape: Story = { ...ComputersUpdate }
export const WorkspacesLandscape: Story = { ...Workspaces }
export const FilesLandscape: Story = { ...Files }
export const QuickOpenLandscape: Story = { ...QuickOpen }
export const SearchLandscape: Story = { ...Search }
export const ChangesLandscape: Story = { ...Changes }
export const DiffLandscape: Story = { ...Diff }
export const MarkdownLandscape: Story = { ...Markdown }
export const EditorLandscape: Story = { ...Editor }
export const ReadOnlyLandscape: Story = { ...ReadOnly }
export const TerminalLandscape: Story = { ...Terminal }
