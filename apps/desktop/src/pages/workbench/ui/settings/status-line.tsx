import { useState } from 'react'
import { usageFreshFor, type UsageSource } from '../../model/agent-usage'
import {
  skipToken,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogFooter,
  DialogTrigger,
  ErrorMark,
} from '@/shared/ui'
import type { Home } from '../../model/plugin-notices'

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
  const client = useQueryClient()
  const queryKey = ['claude-status-line']
  const query = useQuery({
    queryKey,
    queryFn: () => home.statusLine(),
    retry: false,
  })
  const edit = useMutation({
    mutationFn: (enable: boolean) => home.statusLine(enable),
    onSuccess: (result) => {
      client.setQueryData(queryKey, result)
      setOpen(false)
    },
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
            <Dialog
              open={open}
              onOpenChange={(value) => {
                if (edit.isPending) return
                edit.reset()
                setOpen(value)
              }}
            >
              <div>
                <DialogTrigger render={<Button variant="outline" size="sm" />}>
                  {action}
                </DialogTrigger>
              </div>
              <DialogContent showCloseButton={!edit.isPending}>
                <DialogTitle>{action}?</DialogTitle>
                <DialogDescription className="wrap-anywhere">
                  {managed
                    ? 'Remove only the unchanged status line added by vvorkflow.'
                    : 'Show the model, context and available limits in all Claude Code terminals. Only vvorkflow workspace terminals send numeric usage to the local engine.'}
                </DialogDescription>
                <span className="wrap-anywhere select-text">{status.path}</span>
                <code className="text-xs wrap-anywhere select-text">
                  {status.command}
                </code>
                {edit.isError && (
                  <p role="alert" className="wrap-anywhere text-destructive">
                    {String(edit.error)}
                  </p>
                )}
                <DialogFooter>
                  <Button
                    variant="ghost"
                    disabled={edit.isPending}
                    onClick={() => setOpen(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    disabled={edit.isPending}
                    onClick={() => edit.mutate(!managed)}
                  >
                    {edit.isPending ? 'Saving…' : managed ? 'Remove' : 'Enable'}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          )}
        </>
      ) : (
        <span role="status">Checking status line…</span>
      )}
    </section>
  )
}
