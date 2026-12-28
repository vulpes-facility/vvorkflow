import {
  CircleArrowUp,
  Download,
  Laptop,
  Layers,
  Server,
  type LucideIcon,
} from 'lucide-react'
import type { StatusEntry, StatusIcon } from '../../model/status-items'
import type { StatusItem } from './status-bar'

const icons: Record<StatusIcon, LucideIcon> = {
  'server-update': CircleArrowUp,
  'remote-engine': Server,
  'local-engine': Laptop,
  workspace: Layers,
  update: Download,
}

/**
 * The item of the status bar with its glyph: an entry of the window draws
 * the icon that it names, and an item of the app keeps its own.
 */
export function withStatusIcon(item: StatusEntry | StatusItem): StatusItem {
  const { icon } = item
  return { ...item, icon: typeof icon === 'string' ? icons[icon] : icon }
}
