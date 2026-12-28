import type { Meta, StoryObj } from '@storybook/react-vite'
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { seedDesktop } from '../../src/app/bootstrap'
import { baseStatus, readBootstrap } from '../../src/shared/api'
import { Workbench, useLayout } from '../../src/pages/workbench'
import { FakeEngine, fakeRoot } from '../../fixtures/fake-engine'

/**
 * The real workbench of the app on a fake engine and app core: a test gives
 * one engine to the pages of two windows, so that the windows share the
 * sessions and the workspaces as the windows of one app do.
 */
let cache: QueryClient
const meta = {
  title: 'Screens/Engine windows',
  component: Workbench,
  args: { platform: 'windows' },
  beforeEach: async () => {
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
    cache = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    await seedDesktop(
      cache,
      document.createElement('div'),
      readBootstrap,
      baseStatus,
      useLayout,
    )
  },
  decorators: [
    (Story) => (
      <div className="flex h-dvh min-h-0 flex-col bg-background">
        <QueryClientProvider client={cache}>
          <Story />
        </QueryClientProvider>
      </div>
    ),
  ],
} satisfies Meta<typeof Workbench>

export default meta
type Story = StoryObj<typeof meta>

export const Windows: Story = {}
