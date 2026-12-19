import { useRef, useState } from 'react'
import { usageFreshFor, type UsageSource } from '../../model/agent-usage'
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, DialogDescription, ErrorMark } from '@/shared/ui'
import type { Home } from '../../model/plugin-notices'
import { EngineDialog } from '../engines/engine-dialog'

export function StatusLine({
  home,
  usage,
}: {
  home: Home
  usage?: UsageSource
}) {
  const report = useQuery({
    queryKey: ['agent-usage', 'local', 'claude'],
    queryFn: usage ? () => usage.read('claude') : skipToken,
    staleTime: ({ state }) => usageFreshFor(state.data, state.dataUpdatedAt),
    gcTime: Infinity,
    retry: false,
  })
  const [open, setOpen] = useState(false)
  // Keep the question of the open dialog while it saves and closes.
  const [removing, setRemoving] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const client = useQueryClient()
  const queryKey = ['claude-status-line']
  const query = useQuery({
    queryKey,
    queryFn: () => home.statusLine(),
    retry: false,
  })
  const status = query.data
  const managed = status?.state === 'managed'
  const action = managed ? 'Remove status line' : 'Enable status line'
  return (
    <section className="grid min-w-0 gap-2 text-ui">
      <h3 className="font-medium">Claude Code status line</h3>
      <span role="status" className="text-xs text-muted-foreground">
        {!usage || report.isError
          ? 'Report unavailable'
          : report.isPending
            ? 'Checking reports…'
            : report.data.updatedAt
              ? (report.isStale ? 'Stale. Last report ' : 'Last report ') +
                new Date(report.data.updatedAt * 1000).toLocaleString()
              : 'No report received'}
      </span>
      {query.isError ? (
        <ErrorMark
          label="Status line unavailable"
          message={String(query.error)}
        />
      ) : status ? (
        <>
          <span className="text-xs wrap-anywhere text-muted-foreground select-text">
            {status.path}
          </span>
          {status.state === 'custom' ? (
            <>
              <span>
                Existing status line. To keep it, pass its input through this
                command first.
              </span>
              <code className="text-xs wrap-anywhere select-text">
                {status.passthrough}
              </code>
            </>
          ) : (
            <>
              <div>
                <Button
                  ref={trigger}
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setRemoving(managed)
                    setOpen(true)
                  }}
                >
                  {action}
                </Button>
              </div>
              <EngineDialog
                open={open}
                title={
                  (removing ? 'Remove status line' : 'Enable status line') + '?'
                }
                action={removing ? 'Remove' : 'Enable'}
                destructive={removing}
                onSubmit={async () => {
                  client.setQueryData(
                    queryKey,
                    await home.statusLine(!removing),
                  )
                }}
                onClose={() => setOpen(false)}
                finalFocus={() => trigger.current}
              >
                <DialogDescription className="wrap-anywhere">
                  {removing
                    ? 'Remove only the unchanged status line added by vvorkflow.'
                    : 'Show the model, context and available limits in all Claude Code terminals. Only vvorkflow workspace terminals send numeric usage to the local engine.'}
                </DialogDescription>
                <span className="wrap-anywhere select-text">{status.path}</span>
                <code className="text-xs wrap-anywhere select-text">
                  {status.command}
                </code>
              </EngineDialog>
            </>
          )}
        </>
      ) : (
        <span role="status">Checking status line…</span>
      )}
    </section>
  )
}
