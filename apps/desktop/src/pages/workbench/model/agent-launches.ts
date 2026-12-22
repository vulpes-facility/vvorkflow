import type {
  AgentCatalog,
  AgentLaunchPolicy,
  LaunchPolicySaved,
} from '@/shared/api'

export type { AgentCatalog, AgentLaunchPolicy, LaunchPolicySaved }
export type LaunchProblem = LaunchPolicySaved['problems'][number]
export type LaunchField = LaunchProblem['field']
export type ProfileName = NonNullable<LaunchProblem['profile']>
export type AgentProfileName = Exclude<ProfileName, 'shell'>
export type AgentProfile = AgentLaunchPolicy['profiles'][AgentProfileName]
export type CatalogModel = AgentCatalog['models'][number]

/**
 * The launch policy and the catalog of the models of one engine
 * (`docs/architecture/workbench.md`, "Settings"). The engine checks each
 * policy; the app only shows its answer.
 */
export interface LaunchSource {
  read(): Promise<AgentLaunchPolicy>
  save(policy: AgentLaunchPolicy): Promise<LaunchPolicySaved>
  /** Reads the programs again first with `refresh`. */
  catalog(refresh?: boolean): Promise<AgentCatalog[]>
  /** Calls `notify` after a change of the policy or of the catalog. */
  subscribe(notify: () => void): () => void
}

export const agentProfiles: readonly AgentProfileName[] = [
  'claude',
  'codex',
  'agy',
]

/** The problems at one field of one profile, or with no profile, of the whole policy. */
export function problemsAt(
  problems: readonly LaunchProblem[],
  profile: ProfileName | undefined,
  field?: LaunchField,
) {
  return problems.filter(
    (problem) =>
      (problem.profile ?? undefined) === profile &&
      (!field || problem.field === field),
  )
}

/**
 * Whether the program listed its models in its last read, which is still
 * current, and left out `id`. Aliases from the documentation, a stale read
 * or no read prove nothing.
 */
export function notListed(catalog: AgentCatalog | undefined, id: string) {
  return (
    catalog?.source === 'cli' &&
    !catalog.stale &&
    !catalog.models.some((model) => model.id === id)
  )
}

/** The models of the catalog that the profile does not allow yet, in its order. */
export function modelChoices(
  catalog: AgentCatalog | undefined,
  allowed: readonly string[],
): CatalogModel[] {
  return (catalog?.models ?? []).filter((model) => !allowed.includes(model.id))
}

/**
 * The efforts of the catalog, of the program and then of each model, once
 * each, that the profile does not allow yet.
 */
export function effortChoices(
  catalog: AgentCatalog | undefined,
  allowed: readonly string[],
): string[] {
  const all = [
    ...(catalog?.efforts ?? []),
    ...(catalog?.models ?? []).flatMap((model) => model.efforts ?? []),
  ]
  return [...new Set(all)].filter((effort) => !allowed.includes(effort))
}
