import { harnessNames, type TerminalStart } from '../../model/harnesses'
import { useId, useState } from 'react'
import { Button, Input } from '@/shared/ui'
import {
  argumentLine,
  draftLaunch,
  harnessCommand,
  type HarnessDraft,
} from '../../model/harness-command'
import type { Settings } from '../../model/settings'

type Launch = NonNullable<Settings['agentCommands']>[string]

export function HarnessSettings({
  command,
  shell,
  path,
  value,
  onSave,
  startTerminal,
}: {
  command: string
  shell: string
  path?: string | null
  value?: Launch
  startTerminal?: (start: TerminalStart) => void
  onSave: (launch?: Launch) => Promise<boolean>
}) {
  const pathId = useId()
  const argsId = useId()
  const [draft, setDraft] = useState<HarnessDraft>()
  const [busy, setBusy] = useState(false)
  const fields = {
    program: draft?.program ?? value?.program ?? '',
    args: draft?.args ?? argumentLine(value?.args ?? '', shell),
  }
  const program = value?.program || path || (value && command)
  const line =
    shell &&
    program &&
    harnessCommand(program, value?.args ?? '', shell, command)
  // The words of old settings keep their checks until the user edits them.
  const next = draft && draftLaunch(draft, value)
  const current = draft ? next : value
  const valid =
    harnessCommand(
      current?.program || path || command,
      current?.args ?? '',
      shell,
      command,
    ) !== undefined
  function discard() {
    setDraft(undefined)
  }
  async function save(launch?: Launch) {
    if (busy) return
    setBusy(true)
    await Promise.resolve()
      .then(() => onSave(launch))
      .then((saved) => {
        if (saved) discard()
      })
      .finally(() => setBusy(false))
  }
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- The keys of its fields bubble to the form.
    <form
      className="grid min-w-0 gap-3 text-ui"
      onSubmit={(event) => {
        event.preventDefault()
        if (!draft || !valid) return
        void save(next)
      }}
      onKeyDown={(event) => {
        if (
          event.key === 'Escape' &&
          draft &&
          !busy &&
          !event.nativeEvent.isComposing
        ) {
          event.stopPropagation()
          event.preventDefault()
          discard()
        }
      }}
    >
      <div className="grid min-w-0 grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-3 gap-y-2">
        <label htmlFor={pathId}>Path</label>
        <Input
          id={pathId}
          className="font-mono"
          placeholder={path ?? command}
          title={path ?? command}
          value={fields.program}
          disabled={busy}
          onChange={(event) =>
            setDraft({ ...draft, program: event.target.value })
          }
        />
        <label htmlFor={argsId}>Arguments</label>
        <Input
          id={argsId}
          className="font-mono"
          spellCheck={false}
          value={fields.args}
          disabled={busy}
          onChange={(event) =>
            setDraft({ program: fields.program, args: event.target.value })
          }
        />
      </div>
      {!valid && (
        <p role="alert" className="text-destructive">
          Use a single line and a valid executable path for this shell.
        </p>
      )}
      {(draft || value || (line && startTerminal)) && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {line && startTerminal && (
            <Button
              size="sm"
              variant="outline"
              type="button"
              aria-label={'Start ' + harnessNames[command]}
              disabled={busy || !!draft}
              onClick={() =>
                startTerminal({ command: line, inWorkspace: true })
              }
            >
              Start
            </Button>
          )}
          {value && (
            <Button
              size="sm"
              variant="outline"
              type="button"
              className="mr-auto"
              disabled={busy}
              onClick={() => void save()}
            >
              Reset
            </Button>
          )}
          {draft && (
            <>
              <Button
                size="sm"
                variant="ghost"
                type="button"
                disabled={busy}
                onClick={discard}
              >
                Cancel
              </Button>
              <Button size="sm" type="submit" disabled={busy || !valid}>
                Save
              </Button>
            </>
          )}
        </div>
      )}
    </form>
  )
}
