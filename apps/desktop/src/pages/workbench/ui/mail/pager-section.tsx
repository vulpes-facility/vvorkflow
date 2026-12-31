import { FolderOpen } from 'lucide-react'
import type { ComponentProps } from 'react'
import { EmptyState } from '@/shared/ui'
import { MailView } from './mail-view'

/**
 * The Pager view of the side bar, which needs a workspace and the Pager of
 * the engine (`available`).
 */
export function PagerSection({
  workspace,
  available,
  ...view
}: ComponentProps<typeof MailView> & {
  workspace: boolean
  available: boolean
}) {
  return workspace && available ? (
    <>
      <div className="flex min-w-0 items-center gap-2 border-b border-hairline px-3 py-2 text-ui">
        {view.pager.engines.length ? (
          <label className="flex min-w-0 flex-1 items-center gap-2">
            Engine
            <select
              aria-label="Pager engine"
              value={view.pager.engine ?? ''}
              onChange={(event) =>
                view.pager.choose(event.target.value || null)
              }
              className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="">Local engine</option>
              {view.pager.engines.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span
            className="text-muted-foreground"
            title="Remote engines need an open connection with admin access."
          >
            {view.pager.engineName}
          </span>
        )}
      </div>
      <MailView {...view} />
    </>
  ) : (
    <EmptyState
      icon={FolderOpen}
      title={workspace ? 'Pager unavailable' : 'Open a workspace to see Pager'}
    />
  )
}
