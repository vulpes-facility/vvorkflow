import { useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import {
  agentUsageQuery,
  usageForDisplay,
  type AgentUsage,
  type UsageSource,
} from '../../model/agent-usage'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, DialogDescription, ErrorMark } from '@/shared/ui'
import { errorText, useActiveEngine, useClipboardCopy } from '@/shared/lib'
import { statusLineQuery, type Home } from '../../model/plugin-notices'
import { statusLinePrompt } from '../../model/status-line'
import { EngineDialog } from '../engines/engine-dialog'

export function StatusLine({
  home,
  usage,
  last,
}: {
  home: Home
  usage?: UsageSource
  last?: AgentUsage | null
}) {
  const live = useQuery(agentUsageQuery(useActiveEngine(), 'claude', usage))
  const { report, stale } = usageForDisplay('claude', live, last)
  const [open, setOpen] = useState(false)
  // Keep the question of the open dialog while it saves and closes.
  const [removing, setRemoving] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const client = useQueryClient()
  const statusLine = statusLineQuery(home)
  const query = useQuery(statusLine)
  const status = query.data
  const managed = status?.state === 'managed'
  const action = managed ? 'Remove status line' : 'Enable status line'
  return (
    <section className="grid min-w-0 gap-2 text-ui">
      <h3 className="font-medium">Claude Code status line</h3>
      <span role="status" className="text-xs text-muted-foreground">
        {!usage || (live.isError && !report?.updatedAt)
          ? 'Report unavailable'
          : report?.updatedAt
            ? (stale ? 'Stale. Last report ' : 'Last report ') +
              new Date(report.updatedAt * 1000).toLocaleString()
            : live.isPending
              ? 'Checking reports…'
              : 'No report received'}
      </span>
      {query.isError ? (
        <ErrorMark
          label="Status line unavailable"
          message={errorText(query.error)}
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
                    statusLine.queryKey,
                    await home.statusLine(!removing),
                  )
                }}
                onClose={() => setOpen(false)}
                finalFocus={() => trigger.current}
              >
                <DialogDescription>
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
  const { copied, failed, copy } = useClipboardCopy()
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
          onClick={() => copy(prompt)}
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
