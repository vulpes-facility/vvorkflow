import type {
  AgentCatalog,
  AgentLaunchPolicy,
  LaunchSource,
} from '../src/pages/workbench'

declare global {
  interface Window {
    /** The policies that the sample engine kept, in their order. */
    launchPolicies?: AgentLaunchPolicy[]
    /**
     * While a test sets it, the sample engine keeps each change at once,
     * and holds its answer here until the test calls it, as the answers of a
     * remote engine can come in another order.
     */
    launchAnswers?: (() => void)[]
  }
}

const none = { enabled: false, models: [], efforts: [] }

/** The policy of an engine without a policy file: off. */
export const launchesOff: AgentLaunchPolicy = {
  enabled: false,
  maxConcurrent: 2,
  profiles: { claude: none, codex: none, agy: none, shell: { enabled: false } },
}

/**
 * A policy that lets agents launch Codex and a shell. Codex allows a model
 * and an effort that its program no longer lists.
 */
export const launchesOn: AgentLaunchPolicy = {
  enabled: true,
  maxConcurrent: 2,
  profiles: {
    ...launchesOff.profiles,
    codex: {
      enabled: true,
      models: ['gpt-5.5', 'gpt-5.2-codex'],
      defaultModel: 'gpt-5.5',
      efforts: ['medium', 'high', 'max'],
      defaultEffort: 'medium',
    },
    shell: { enabled: true },
  },
}

const readAt = new Date(2026, 11, 15, 15, 30).getTime()

/**
 * The catalog of the programs. A refresh finds a new Codex model, and the
 * read of Antigravity fails, so it keeps its last good read.
 */
function catalogs(refreshed: boolean): AgentCatalog[] {
  const at = refreshed ? readAt + 10 * 60000 : readAt
  return [
    {
      agent: 'claude',
      cliVersion: '2.1.4 (Claude Code)',
      updatedAt: at,
      source: 'aliases',
      models: [
        { id: 'opus', label: 'Opus', isDefault: false },
        { id: 'sonnet', label: 'Sonnet', isDefault: true },
        { id: 'haiku', label: 'Haiku', isDefault: false },
      ],
      efforts: ['low', 'medium', 'high', 'max'],
      stale: false,
    },
    {
      agent: 'codex',
      cliVersion: 'codex-cli 0.98.0',
      updatedAt: at,
      source: 'cli',
      models: [
        {
          id: 'gpt-5.5',
          label: 'GPT-5.5',
          isDefault: true,
          efforts: ['low', 'medium', 'high', 'xhigh'],
          defaultEffort: 'medium',
        },
        ...(refreshed
          ? [{ id: 'gpt-5.5-mini', label: 'GPT-5.5 mini', isDefault: false }]
          : []),
      ],
      efforts: [],
      stale: false,
    },
    {
      agent: 'agy',
      cliVersion: '1.4.0',
      updatedAt: readAt,
      source: 'cli',
      models: [{ id: 'gemini-3-pro', label: 'Gemini 3 Pro', isDefault: true }],
      efforts: ['low', 'high'],
      stale: false,
      error: refreshed ? 'agy models did not answer in 10 seconds.' : null,
    },
  ]
}

/**
 * The launch policy and the catalog of a sample engine. The arguments of
 * Claude Code in its Settings set the model with `--model`, so this engine
 * refuses a policy that approves Claude Code with models, as a real engine
 * does; it keeps each other policy.
 */
export function sampleLaunches(
  policy: AgentLaunchPolicy = launchesOff,
): LaunchSource {
  let current = policy
  let refreshed = false
  const listeners = new Set<() => void>()
  return {
    read: async () => current,
    async save(next) {
      const claude = next.profiles.claude
      const problems =
        next.enabled && claude.enabled && claude.models.length
          ? [
              {
                profile: 'claude' as const,
                field: 'models' as const,
                message:
                  'The arguments of claude in Settings > Agents set the model with --model, so a launch cannot set it. Remove the models of this profile, or remove --model from those arguments.',
              },
            ]
          : []
      if (!problems.length) {
        current = next
        ;(window.launchPolicies ??= []).push(next)
        listeners.forEach((notify) => notify())
      }
      const answer = { policy: current, problems }
      const held = window.launchAnswers
      if (held) await new Promise<void>((answer) => held.push(answer))
      return answer
    },
    async catalog(refresh) {
      if (refresh) refreshed = true
      return catalogs(refreshed)
    },
    subscribe(notify) {
      listeners.add(notify)
      return () => listeners.delete(notify)
    },
  }
}
