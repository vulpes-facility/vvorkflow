import { readColorToken, type ColorScheme } from '@/shared/lib'
import type { DiagramColors } from '../../blocks/block-renderer'

/** The colors of a diagram, from the design tokens of the page. */
export const diagramColors = (scheme: ColorScheme): DiagramColors => ({
  dark: scheme === 'dark',
  background: readColorToken('--editor'),
  text: readColorToken('--foreground'),
  line: readColorToken('--muted-foreground'),
})
