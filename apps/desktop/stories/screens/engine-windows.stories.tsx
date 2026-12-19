import type { Meta, StoryObj } from '@storybook/react-vite'
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks'
import { Workbench } from '../../src/pages/workbench'
import { FakeEngine, fakeRoot } from '../../fixtures/fake-engine'

/**
 * The real workbench of the app on a fake engine and app core: a test gives
 * one engine to the pages of two windows, so that the windows share the
 * sessions and the workspaces as the windows of one app do.
 */
const meta = {
  title: 'Screens/Engine windows',
  component: Workbench,
  args: { platform: 'windows' },
  beforeEach: () => {
    const local = new FakeEngine(
      ['atlas-api', 'atlas-web'].map((name) => `${fakeRoot}/${name}`),
    )
    local.startup.set('main', [])
    const label = window.vvWindow ?? 'main'
    mockWindows(label)
    mockIPC(async (command, args) => {
      const answer = await (window.vvEngine?.(label, command, args) ??
        local.answer(label, command, args as Record<string, unknown>))
      if ('refusal' in answer) throw answer.refusal
      return answer.value
    })
  },
  decorators: [
    (Story) => (
      <div className="flex h-dvh min-h-0 flex-col bg-background">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Workbench>

export default meta
type Story = StoryObj<typeof meta>

export const Windows: Story = {}
