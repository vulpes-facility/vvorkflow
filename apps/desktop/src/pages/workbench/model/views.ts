import {
  Bot,
  Files,
  GitBranch,
  Mail,
  Search,
  type LucideIcon,
} from 'lucide-react'

/** One view of the side bar, which the activity bar selects. */
export interface Activity {
  id: string
  label: string
  icon: LucideIcon
  /** The keyboard shortcut, for example `mod+shift+e`. */
  shortcut?: string
}

/** The views of the side bar, in the order of the activity bar. */
/** The shortcut of the Explorer, which is also the way out of a terminal. */
export const EXPLORER_SHORTCUT = 'mod+shift+e'

export const views = [
  {
    id: 'explorer',
    label: 'Explorer',
    icon: Files,
    shortcut: EXPLORER_SHORTCUT,
  },
  { id: 'search', label: 'Search', icon: Search, shortcut: 'mod+shift+f' },
  {
    id: 'source-control',
    label: 'Source Control',
    icon: GitBranch,
    shortcut: 'ctrl+shift+g',
  },
  { id: 'agents', label: 'Agents', icon: Bot, shortcut: undefined },
  { id: 'mail', label: 'Pager', icon: Mail, shortcut: undefined },
] as const satisfies readonly Activity[]

export type ViewId = (typeof views)[number]['id']
