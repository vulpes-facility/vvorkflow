import { useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { usageFreshFor, type UsageSource } from '../../model/agent-usage'
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, DialogDescription, ErrorMark } from '@/shared/ui'
import { errorText } from '@/shared/lib'
import type { Home } from '../../model/plugin-notices'
import { statusLinePrompt } from '../../model/status-line'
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
            <KeepPrompt prompt={statusLinePrompt(status.passthrough)} />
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

/**
 * The prompt that keeps an existing status line and reports the usage, with
 * a button that copies it.
 */
function KeepPrompt({ prompt }: { prompt: string }) {
  const [copied, setCopied] = useState(false)
  const [failed, setFailed] = useState<string>()
  return (
    <>
      <p>
        Paste this into Claude Code to keep your status line and report usage to
        vvorkflow.
      </p>
      <code className="block rounded-md border bg-muted px-2 py-1 text-xs wrap-anywhere select-text">
        {prompt}
      </code>
      <div className="flex items-center gap-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            setFailed(undefined)
            navigator.clipboard.writeText(prompt).then(
              () => setCopied(true),
              (error: unknown) => {
                setCopied(false)
                setFailed(errorText(error))
              },
            )
          }}
        >
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          Copy prompt
        </Button>
        <span role="status" className="sr-only">
          {copied ? 'Copied' : ''}
        </span>
        {failed && <ErrorMark label="Copy error" message={failed} />}
      </div>
    </>
  )
}
