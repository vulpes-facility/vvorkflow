import type { MailParty, MailRun } from '../../model/mail'

const names = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity' }
const platforms: Record<string, string> = {
  windows: 'Windows',
  macos: 'macOS',
  linux: 'Linux',
}

export const clock = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric',
  minute: '2-digit',
})

/** A row of a list of the view: a button of at least 24 px, with the focus ring inside. */
export const row =
  'hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-pressed:bg-accent aria-pressed:font-medium aria-pressed:text-accent-foreground'

/** The name of a harness. A ledger of an earlier engine can lack it. */
export function nameOf(agent: MailRun['agent'] | null | undefined) {
  return agent ? names[agent] : 'Agent'
}

/** The harness and the start of the public ID of an agent. */
export function identity(
  agent: MailRun['agent'] | null | undefined,
  id: string,
) {
  return `${nameOf(agent)} ${id.slice(0, 8)}`
}

/** An agent as a row names it: the harness and the start of its public ID. */
export function shortName(
  agent: MailRun['agent'] | null | undefined,
  id: string,
) {
  return `${nameOf(agent)} ${id.slice(0, 4)}`
}

/** The profile, the model and the effort of a launch, as one line. */
export function launchedWith(launch: {
  profile: string
  model?: string | null
  effort?: string | null
}) {
  return [launch.profile, launch.model, launch.effort]
    .filter(Boolean)
    .join(', ')
}

/**
 * Who launched the terminal of a run, and how, as one line, or nothing for
 * a terminal of the user. `launcher` is the agent of `run.launchedBy`, when
 * the view still shows it.
 */
export function launchLine(
  run: MailRun,
  launcher?: { agent: MailRun['agent'] | null; id: string },
) {
  if (!run.launch) return undefined
  const who = launcher
    ? shortName(launcher.agent, launcher.id)
    : run.launchedBy
      ? shortName(null, run.launchedBy)
      : 'an agent'
  return `Launched by ${who} · ${launchedWith(run.launch)}`
}

/** The machine and the workspace of an agent, as one line. */
export function place(machine: string | undefined, workspace?: string | null) {
  const name = workspace?.split(/[\\/]/).at(-1)
  return [machine, name?.replace(/\.vvorkflow-workspace$/, '')]
    .filter(Boolean)
    .join(' / ')
}

export function runPlace(run: MailRun, current: string, workspace: string) {
  const remote = run.remote
  const machine = remote
    ? remote.machine ||
      (platforms[remote.platform] ?? remote.platform) +
        ' ' +
        remote.engine.slice(0, 4)
    : current
  return place(machine, remote?.workspace ?? run.workspace ?? workspace)
}

/** The place of a party of a record: a local party has no machine. */
export function partyPlace(party: MailParty, current: string) {
  return place(party.machine || current, party.workspace)
}
