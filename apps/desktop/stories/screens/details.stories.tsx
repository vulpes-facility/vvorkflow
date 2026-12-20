import type { Meta, StoryObj } from '@storybook/react-vite'
import { SampleDetails } from '../../fixtures/details'

const meta = {
  title: 'Screens/Details',
  // A side bar view with a popover and a modal for its details, next to a
  // browser page (docs/conventions/design.md, "Side bar views").
  component: SampleDetails,
} satisfies Meta<typeof SampleDetails>

export default meta
type Story = StoryObj<typeof meta>

export const Dark: Story = {}

export const Light: Story = { globals: { colorScheme: 'light' } }

/** The screen test captures it at 320 by 640 CSS pixels. */
export const Reflow320: Story = {}
