import { describe, expect, it } from 'vitest'
import {
  deliveryState,
  agentGroups,
  pagerAgents,
  pagerRooms,
  type MailHistory,
  type MailRecord,
  type MailSnapshot,
} from '../src/pages/workbench/model/mail'

const live = 'cf4bac21-f537-4fe1-a85d-82427ad771ab'
const ended = 'b8a1f0e2-6c3d-4e9a-9f21-0d7c5b4a3e18'
const snapshot: MailSnapshot = {
  machine: 'MacBook-Pro',
  runs: [{ id: live, agent: 'claude', workspace: 'design' }],
  rooms: [{ id: 'release', description: 'Ship it', members: [live] }],
}
const index: MailHistory = {
  agents: [
    {
      id: live,
      agent: 'claude',
      workspace: 'design',
      updatedMs: 2,
      lost: false,
      messages: 3,
      unsaved: 1,
    },
    {
      id: ended,
      agent: null,
      workspace: 'docs',
      updatedMs: 1,
      lost: false,
      messages: 1,
      unsaved: 0,
    },
  ],
  rooms: [
    { id: 'release', updatedMs: 2, records: 4, unsaved: 0 },
    { id: 'old-plan', updatedMs: 1, records: 2, unsaved: 2 },
  ],
  records: [],
  nextCursor: null,
}

// The Pager shows who is there now and who keeps a history
// (docs/architecture/workbench.md, "Pager view").
describe('the Pager merges the live state with the index of the history', () => {
  // Each keeps the count of its changes that the engine could not save,
  // also a live run with a ledger.
  it('lists each live run once, then the agents that ended', () => {
    expect(pagerAgents(snapshot, index)).toEqual([
      { id: live, agent: 'claude', run: snapshot.runs[0], unsaved: 1 },
      { id: ended, agent: null, workspace: 'docs', unsaved: 0 },
    ])
    expect(pagerAgents(snapshot)).toHaveLength(1)
  })

  it('lists each live room once, then the rooms that ended', () => {
    expect(pagerRooms(snapshot, index)).toEqual([
      {
        id: 'release',
        description: 'Ship it',
        members: [live],
        live: true,
        unsaved: 0,
      },
      { id: 'old-plan', description: '', members: [], live: false, unsaved: 2 },
    ])
  })
})

describe('the state of the deliveries of a message is the worst one', () => {
  const to = (
    delivery: MailRecord['to'][number]['delivery'],
    ackedMs: number | null = null,
  ): MailRecord['to'][number] => ({
    party: { id: live, agent: 'claude', workspace: 'design', machine: null },
    message: null,
    delivery,
    ackedMs,
  })
  const record = (...deliveries: MailRecord['to']): MailRecord => ({
    kind: 'message',
    id: 'm',
    timeMs: 1,
    from: deliveries[0]?.party ?? to('accepted').party,
    to: deliveries,
    room: null,
    broadcast: false,
    replyTo: null,
    body: 'text',
    description: null,
  })

  it('orders a failure, a pending receipt and a missing acknowledgment', () => {
    expect(deliveryState(record(to('accepted', 5), to('gone')))).toBe('failed')
    expect(deliveryState(record(to('accepted', 5), to('pending')))).toBe(
      'pending',
    )
    expect(deliveryState(record(to('duplicate', 5), to('accepted')))).toBe(
      'delivered',
    )
    expect(deliveryState(record(to('accepted', 5), to('duplicate', 6)))).toBe(
      'acknowledged',
    )
    for (const delivery of ['full', 'absent', 'failed'] as const)
      expect(deliveryState(record(to(delivery)))).toBe('failed')
  })
})

describe('Pager navigation', () => {
  const agents = pagerAgents(
    {
      runs: [
        { id: 'other', agent: 'codex', workspace: 'alpha' },
        { id: live, agent: 'claude', workspace: 'design.vvorkflow-workspace' },
        ...['abcd-a', 'bcde-b'].map((engine) => ({
          id: engine,
          agent: 'agy' as const,
          remote: {
            engine,
            platform: 'windows',
            machine: 'PC',
            workspace: 'design.vvorkflow-workspace',
          },
        })),
      ],
      machine: 'Mac',
    },
    index,
  )
  const groups = (by: 'workspace' | 'machine' | 'none', filter = '') =>
    agentGroups(agents, by, filter, '/dev/design.vvorkflow-workspace', 'Mac')

  it('puts the current workspace first and distinguishes peers with the same labels', () => {
    expect(groups('workspace').map(({ title }) => title)).toEqual([
      'design · Mac',
      'alpha',
      'design · PC · abcd',
      'design · PC · bcde',
      'Ended',
    ])
    expect(
      groups('machine').map(({ title, agents }) => [title, agents.length]),
    ).toEqual([
      ['Mac', 2],
      ['PC · abcd', 1],
      ['PC · bcde', 1],
      ['Ended', 1],
    ])
  })
  it('keeps ended agents last with no live groups and filters by display name', () => {
    expect(
      groups('none').map(({ title, agents }) => [title, agents.length]),
    ).toEqual([
      ['', 4],
      ['Ended', 1],
    ])
    expect(
      groups('workspace', '  AnTiGrAvItY ').map(({ agents }) => agents[0].id),
    ).toEqual(['abcd-a', 'bcde-b'])
    expect(groups('none', 'agent').map(({ title }) => title)).toEqual(['Ended'])
    expect(groups('machine', 'nothing')).toEqual([])
  })
})
