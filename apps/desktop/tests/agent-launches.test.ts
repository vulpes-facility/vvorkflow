import { describe, expect, it, vi } from 'vitest'
import type { AgentCatalog } from '@/shared/api'
import {
  effortChoices,
  effortNotListed,
  modelChoices,
  modelNotListed,
  problemsAt,
  withEntry,
  withoutEntry,
  type AgentProfile,
  type LaunchProblem,
} from '../src/pages/workbench/model/agent-launches'
import { launchLine } from '../src/pages/workbench/ui/mail/mail-labels'

// The process boundary: the IPC of Tauri, which the route does not reach here.
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }))
const { Recovery, routeStream, SessionHub, WorktreeWatch } =
  await import('@/shared/api')

const codex: AgentCatalog = {
  agent: 'codex',
  cliVersion: 'codex-cli 0.98.0',
  updatedAt: 1,
  source: 'cli',
  models: [
    { id: 'gpt-5.5', label: 'GPT-5.5', isDefault: true, efforts: ['xhigh'] },
    { id: 'gpt-5.5-mini', isDefault: false, efforts: ['low', 'high'] },
  ],
  efforts: ['low', 'medium'],
  stale: false,
}

describe('agent launches', () => {
  it('marks only a model that a current read of the program left out', () => {
    expect(modelNotListed(codex, 'gpt-4.1')).toBe(true)
    expect(modelNotListed(codex, 'gpt-5.5')).toBe(false)
    // A stale read, aliases of the documentation, or no read prove nothing.
    expect(modelNotListed({ ...codex, stale: true }, 'gpt-4.1')).toBe(false)
    expect(modelNotListed({ ...codex, source: 'aliases' }, 'gpt-4.1')).toBe(
      false,
    )
    expect(modelNotListed({ ...codex, source: null }, 'gpt-4.1')).toBe(false)
    expect(modelNotListed(undefined, 'gpt-4.1')).toBe(false)
  })

  it('marks an effort that a current read with efforts left out, also with aliases for models', () => {
    // The efforts of the program and of each of its models, as Codex lists them.
    expect(effortNotListed(codex, 'xhigh')).toBe(false)
    expect(effortNotListed(codex, 'medium')).toBe(false)
    expect(effortNotListed(codex, 'max')).toBe(true)
    const claude: AgentCatalog = {
      ...codex,
      agent: 'claude',
      source: 'aliases',
      models: [{ id: 'opus', isDefault: false }],
      efforts: ['low', 'high'],
    }
    expect(effortNotListed(claude, 'max')).toBe(true)
    // A stale read, a read with no effort, or no read prove nothing.
    expect(effortNotListed({ ...claude, stale: true }, 'max')).toBe(false)
    expect(effortNotListed({ ...claude, efforts: [] }, 'max')).toBe(false)
    expect(effortNotListed(undefined, 'max')).toBe(false)
  })

  it('removes the default with its entry, in one consistent profile', () => {
    const profile: AgentProfile = {
      enabled: true,
      models: ['opus', 'sonnet'],
      defaultModel: 'opus',
      efforts: ['high'],
      defaultEffort: 'high',
    }
    expect(withoutEntry(profile, 'models', 'opus')).toEqual({
      ...profile,
      models: ['sonnet'],
      defaultModel: null,
    })
    expect(withoutEntry(profile, 'models', 'sonnet')).toEqual({
      ...profile,
      models: ['opus'],
    })
    expect(withoutEntry(profile, 'efforts', 'high')).toEqual({
      ...profile,
      efforts: [],
      defaultEffort: null,
    })
    expect(withEntry(profile, 'efforts', 'max').efforts).toEqual([
      'high',
      'max',
    ])
    expect(withEntry(profile, 'models', 'opus')).toBe(profile)
  })

  it('offers the models and the efforts of the catalog that the profile does not allow yet', () => {
    expect(modelChoices(codex, ['gpt-5.5']).map(({ id }) => id)).toEqual([
      'gpt-5.5-mini',
    ])
    expect(modelChoices(undefined, [])).toEqual([])
    // The efforts of the program first, then those of each model, once each.
    expect(effortChoices(codex, ['medium'])).toEqual(['low', 'xhigh', 'high'])
    expect(effortChoices(undefined, [])).toEqual([])
  })

  it('finds the refusals of one field, or of the whole policy', () => {
    const problems: LaunchProblem[] = [
      { field: 'maxConcurrent', message: 'count' },
      { profile: 'claude', field: 'models', message: 'flag' },
      { profile: 'claude', field: 'defaultEffort', message: 'default' },
      { profile: 'codex', field: 'models', message: 'id' },
    ]
    const messages = (found: LaunchProblem[]) => found.map((p) => p.message)
    expect(messages(problemsAt(problems, undefined, 'maxConcurrent'))).toEqual([
      'count',
    ])
    expect(messages(problemsAt(problems, 'claude'))).toEqual([
      'flag',
      'default',
    ])
    expect(messages(problemsAt(problems, 'codex', 'models'))).toEqual(['id'])
    expect(problemsAt(problems, 'agy')).toEqual([])
  })

  it('names who launched the terminal of a run, and how', () => {
    const parent = 'b8a1f0e2-6c3d-4e9a-9f21-0d7c5b4a3e18'
    const run = {
      id: 'cf4bac21-f537-4fe1-a85d-82427ad771ab',
      agent: 'claude' as const,
      launchedBy: parent,
      launch: { profile: 'claude', model: 'opus', effort: 'high' },
    }
    expect(launchLine(run, { agent: 'codex', id: parent })).toBe(
      'Launched by Codex b8a1 · claude, opus, high',
    )
    // A launcher that the view no longer shows, and a launch with no model.
    expect(launchLine({ ...run, launch: { profile: 'shell' } })).toBe(
      'Launched by Agent b8a1 · shell',
    )
    expect(launchLine({ ...run, launchedBy: null })).toBe(
      'Launched by an agent · claude, opus, high',
    )
    // A terminal of the user.
    expect(launchLine({ id: run.id, agent: 'claude' })).toBeUndefined()
  })

  it('sends each change of the policy or of the catalog to the page', () => {
    const changes: number[] = []
    const taken: number[] = []
    const route = routeStream({
      hub: new SessionHub(),
      watch: new WorktreeWatch({ watch: async () => {} }),
      recovery: new Recovery(async () => {}, []),
      launchChanged: () => changes.push(changes.length),
      taken: (bytes) => void taken.push(bytes),
    })
    route({
      event: { event: 'agent.launchPolicyChanged', params: {} },
      size: 9,
    })
    route({ event: { event: 'agent.catalogChanged', params: {} }, size: 8 })
    expect(changes).toEqual([0, 1])
    expect(taken).toEqual([9, 8])
  })
})
