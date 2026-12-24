import {
  Bot,
  Files,
  GitBranch,
  Layers,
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

/** The views of the side bar, in the order of the activity bar. The names
 * and the keys of their commands are in the table of the commands, as
 * `show-<id>`. */
export const views = [
  {
    id: 'explorer',
    label: 'Explorer',
    icon: Files,
  },
  { id: 'workspaces', label: 'Workspaces', icon: Layers },
  { id: 'search', label: 'Search', icon: Search },
  { id: 'source-control', label: 'Source Control', icon: GitBranch },
  { id: 'agents', label: 'Agents', icon: Bot },
  { id: 'mail', label: 'Pager', icon: Mail },
] as const satisfies readonly Activity[]

export type ViewId = (typeof views)[number]['id']
