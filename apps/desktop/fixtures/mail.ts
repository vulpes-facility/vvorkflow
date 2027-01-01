import type {
  AgentPort,
  MailHistory,
  MailRecord,
  MailRun,
  MailSnapshot,
  MailSource,
} from '../src/pages/workbench'

type Party = MailRecord['from']

/** The engines have different rooms and independent ledgers of the same run. */
export function samplePager(): NonNullable<AgentPort['pager']> {
  const local = sampleMail()
  const remote = sampleMail()
  const build: MailSource = {
    ...remote,
    async read() {
      const state = await remote.read()
      return {
        ...state,
        rooms: [{ id: 'build', description: '', members: [codex.id] }],
      }
    },
  }
  let connected = true
  return {
    engines: async () => (connected ? ['1'] : []),
    source: (id) => (id === null ? local : build),
    subscribe(changed) {
      const unplug = () => {
        connected = !connected
        changed()
      }
      window.addEventListener('sample-pager-connection', unplug)
      return () => window.removeEventListener('sample-pager-connection', unplug)
    },
  }
}

const codex: MailRun = {
  id: '843de0c5-5138-4785-affd-fcb12ce5b757',
  agent: 'codex',
}
/** An agent that ended and keeps its ledger. */
const ended = 'b8a1f0e2-6c3d-4e9a-9f21-0d7c5b4a3e18'
/** The terminal that the ended agent launched, in which Claude Code runs. */
const launched = 'c0d1e2f3-a4b5-4c6d-8e7f-9a0b1c2d3e4f'
const claude: MailRun = {
  id: 'cf4bac21-f537-4fe1-a85d-82427ad771ab',
  agent: 'claude',
  workspace: 'design.vvorkflow-workspace',
  launchedBy: ended,
  terminal: launched,
  launch: { profile: 'claude', model: 'opus', effort: 'high' },
}
const windows: MailRun = {
  agent: 'agy',
  id: '3125ed36-6f42-46ea-b3d4-2f7fbba538e4',
  remote: {
    engine: '10d2711a-f776-41b6-a232-e6bb23195323',
    platform: 'windows',
    machine: 'Studio-PC',
    workspace: 'desktop-tests.vvorkflow-workspace',
  },
}

const party = (run: MailRun): Party => ({
  id: run.id,
  agent: run.agent,
  workspace: run.remote?.workspace ?? run.workspace ?? 'vvorkflow',
  machine: run.remote?.machine ?? null,
})
const parties = {
  codex: party(codex),
  claude: party(claude),
  windows: party(windows),
  ended: { id: ended, agent: 'claude', workspace: 'docs', machine: null },
} satisfies Record<string, Party>

const check = '18f94934-7db8-488b-8fd9-db5f63e689e2'
const timeMs = new Date(2026, 11, 15, 15, 42).getTime()
const minutes = (n: number) => timeMs - n * 60000

function message(
  id: string,
  from: Party,
  to: Party,
  body: string,
  time: number,
  extra: Partial<MailRecord> & { delivery?: MailRecord['to'][number] } = {},
): MailRecord {
  const { delivery, ...rest } = extra
  return {
    kind: 'message',
    id,
    timeMs: time,
    from,
    to: [
      delivery ?? {
        party: to,
        message: null,
        delivery: 'accepted',
        ackedMs: time + 30000,
      },
    ],
    room: null,
    broadcast: false,
    replyTo: null,
    body,
    description: null,
    ...rest,
  }
}

function change(
  id: string,
  kind: 'join' | 'leave' | 'describe',
  from: Party,
  time: number,
  description: string | null = null,
): MailRecord {
  return {
    kind,
    id,
    timeMs: time,
    from,
    to: [],
    room: null,
    broadcast: false,
    replyTo: null,
    body: null,
    description,
  }
}

const reply = message(
  '69497cb0-2442-49f6-a51e-d91e5c42698f',
  parties.windows,
  parties.codex,
  'All 18 checks passed on Windows.\nThe terminal reattached after the update and kept the previous session.',
  timeMs,
  { room: 'win-tests', replyTo: check },
)
const question = message(
  check,
  parties.codex,
  parties.windows,
  'Can you check the Windows installer with a terminal open?',
  minutes(3),
  { room: 'win-tests' },
)
const received = 'a9e1c3d5-7f20-4b8e-9c6a-1d2e3f4a5b6c'
const broadcast = message(
  '830ed872-98ec-461e-ac87-d0814ea69a2c',
  parties.claude,
  parties.codex,
  'The update is ready for testing.',
  minutes(6),
  {
    room: 'release',
    broadcast: true,
    delivery: {
      party: parties.codex,
      message: received,
      delivery: 'accepted',
      ackedMs: null,
    },
  },
)
const failed = message(
  'f1d2c3b4-a596-4877-8695-a4b3c2d1e0f9',
  parties.codex,
  parties.ended,
  'Where are the notes for the docs?',
  minutes(10),
  {
    delivery: {
      party: parties.ended,
      message: null,
      delivery: 'gone',
      ackedMs: null,
    },
  },
)
const notes = message(
  'e2f3a4b5-c6d7-48e9-9f0a-1b2c3d4e5f60',
  parties.ended,
  parties.codex,
  'The docs folder has the notes.',
  minutes(20),
)

/** The ledgers of the local agents and the room logs, newest first. */
function sampleRecords(prompt?: string): Record<string, MailRecord[]> {
  return {
    [`agent:${codex.id}`]: [
      reply,
      question,
      {
        ...broadcast,
        id: received,
        to: [{ ...broadcast.to[0], message: null }],
      },
      failed,
      notes,
    ],
    [`agent:${claude.id}`]: [broadcast],
    [`agent:${ended}`]: [
      {
        kind: 'launch',
        id: '6a7b8c9d-0e1f-4a2b-9c3d-5e6f708192a3',
        timeMs: minutes(15),
        from: parties.ended,
        to: [],
        room: null,
        broadcast: false,
        replyTo: null,
        body: null,
        description: null,
        launch: {
          profile: 'claude',
          session: launched,
          // An agent on a PC on Windows, whose engine gives verbatim paths.
          folder: '\\\\?\\C:\\Users\\dev\\code\\vvorkflow',
          model: 'opus',
          effort: 'high',
          prompt,
          child: claude.id,
        },
      },
      notes,
    ],
    'room:win-tests': [
      reply,
      question,
      change(
        'd1e2f3a4-b5c6-4d7e-8f90-a1b2c3d4e5f6',
        'describe',
        parties.windows,
        minutes(4),
        'Windows installer checks with an active terminal before and after the update.',
      ),
      change(
        '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
        'join',
        parties.windows,
        minutes(5),
      ),
      change(
        '1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e',
        'join',
        parties.codex,
        minutes(6),
      ),
    ],
    'room:release': [
      broadcast,
      change(
        '2c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f',
        'join',
        parties.claude,
        minutes(7),
      ),
      change(
        '3d4e5f6a-7b8c-4d9e-8f0a-2b3c4d5e6f70',
        'join',
        parties.codex,
        minutes(8),
      ),
    ],
    'room:old-plan': [
      change(
        '4e5f6a7b-8c9d-4e0f-9a1b-3c4d5e6f7081',
        'leave',
        parties.ended,
        minutes(21),
      ),
      change(
        '5f6a7b8c-9d0e-4f1a-8b2c-4d5e6f708192',
        'join',
        parties.ended,
        minutes(30),
      ),
    ],
  }
}

/** A clear keeps a message that a recipient has not acknowledged. */
const unacknowledged = (record: MailRecord) =>
  record.kind === 'message' &&
  record.to.some(
    ({ delivery, ackedMs }) =>
      delivery === 'pending' ||
      ((delivery === 'accepted' || delivery === 'duplicate') &&
        ackedMs == null),
  )

/**
 * The Pager of a Mac with two local agents, an agent of a Windows PC, and an
 * agent that ended. The history pages three records at a time, so that the
 * view shows "Show older". The event `sample-mail` delivers a new message and
 * ends the run of the Windows PC, and the event `sample-room` opens or ends
 * the live room `standup`, which has no history.
 */
export function sampleMail(prompt?: string): MailSource {
  let snapshot: MailSnapshot = {
    machine: 'MacBook-Pro',
    runs: [codex, claude, windows],
    rooms: [
      {
        id: 'win-tests',
        description:
          'Windows installer checks with an active terminal before and after the update.',
        members: [codex.id, windows.id],
      },
      { id: 'release', description: '', members: [codex.id, claude.id] },
    ],
  }
  const records = sampleRecords(prompt)
  // The engine could not save two changes of the ended agent.
  const unsaved: Record<string, number> = { [ended]: 2 }
  const listeners = new Set<() => void>()
  const changed = () => listeners.forEach((notify) => notify())
  const index = (): MailHistory => ({
    agents: Object.entries(records)
      .filter(([key]) => key.startsWith('agent:'))
      .map(([key, list]) => {
        const id = key.slice('agent:'.length)
        const known =
          id === ended ? parties.ended : party(id === codex.id ? codex : claude)
        return {
          id,
          agent: known.agent,
          workspace: known.workspace,
          updatedMs: list[0]?.timeMs ?? 0,
          lost: false,
          messages: list.length,
          unsaved: unsaved[id] ?? 0,
        }
      }),
    rooms: Object.entries(records)
      .filter(([key]) => key.startsWith('room:'))
      .map(([key, list]) => ({
        id: key.slice('room:'.length),
        updatedMs: list[0]?.timeMs ?? 0,
        records: list.length,
        unsaved: 0,
      })),
    records: [],
    nextCursor: null,
  })
  function deliver() {
    snapshot = { ...snapshot, runs: [codex, claude] }
    records[`agent:${codex.id}`].unshift(
      message(
        '2ae435c1-ec1c-4fe1-b8cf-86246d7d0ce9',
        parties.codex,
        parties.claude,
        '<b>Results</b> are ready.',
        timeMs + 60000,
        {
          delivery: {
            party: parties.claude,
            message: null,
            delivery: 'pending',
            ackedMs: null,
          },
        },
      ),
    )
    changed()
  }
  function toggleRoom() {
    const rooms = snapshot.rooms ?? []
    snapshot = {
      ...snapshot,
      rooms: rooms.some(({ id }) => id === 'standup')
        ? rooms.filter(({ id }) => id !== 'standup')
        : [...rooms, { id: 'standup', description: '', members: [codex.id] }],
    }
    changed()
  }
  return {
    read: async () => snapshot,
    async history({ target, cursor }) {
      if (!target) return index()
      const list = records[`${target.kind}:${target.id}`] ?? []
      const start = cursor ? list.findIndex((r) => r.id === cursor) + 1 : 0
      const page = list.slice(start, start + 3)
      return {
        agents: [],
        rooms: [],
        records: page,
        nextCursor: start + page.length < list.length ? page.at(-1)!.id : null,
      }
    },
    async clear(target) {
      for (const key of Object.keys(records))
        if (!target || key === `${target.kind}:${target.id}`)
          records[key] = records[key].filter(unacknowledged)
      // A clear drops the gaps of its records too.
      for (const id of Object.keys(unsaved))
        if (!target || target.id === id) delete unsaved[id]
      changed()
    },
    subscribe(notify) {
      // One delivery for each event, whatever the number of subscribers.
      if (listeners.size === 0) {
        window.addEventListener('sample-mail', deliver)
        window.addEventListener('sample-room', toggleRoom)
      }
      listeners.add(notify)
      return () => {
        listeners.delete(notify)
        if (listeners.size === 0) {
          window.removeEventListener('sample-mail', deliver)
          window.removeEventListener('sample-room', toggleRoom)
        }
      }
    },
  }
}
