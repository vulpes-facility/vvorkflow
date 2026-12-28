import type { ComponentProps } from 'react'
import { Agents } from './agents'

type ViewProps = ComponentProps<typeof Agents>

/**
 * The Agents view of the side bar, which needs the agents of the engine,
 * the settings, and the list of the engines when the window has one
 * (`ready`).
 */
export function AgentsSection({
  ready,
  list,
  settings,
  ...view
}: Omit<ViewProps, 'list' | 'settings'> & {
  ready: boolean
  list?: ViewProps['list']
  settings?: ViewProps['settings']
}) {
  return list && settings && ready ? (
    <Agents key={view.engine} list={list} settings={settings} {...view} />
  ) : (
    <p role="status" className="px-3 py-2 text-ui text-muted-foreground">
      Agent settings unavailable
    </p>
  )
}
