import { queryOptions } from '@tanstack/react-query'
import type {
  AgentCatalog,
  AgentLaunchPolicy,
  LaunchPolicySaved,
} from '@/shared/api'
import { engineKeys } from './query-keys'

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

/** The launch policy of the engine `engine`. */
export const launchPolicyQuery = (engine: string, source: LaunchSource) =>
  queryOptions({
    queryKey: engineKeys.launchPolicy(engine),
    queryFn: () => source.read(),
    retry: false,
  })

/** The catalog of the agent programs of the engine `engine`. */
export const agentCatalogQuery = (engine: string, source: LaunchSource) =>
  queryOptions({
    queryKey: engineKeys.agentCatalog(engine),
    queryFn: () => source.catalog(),
    retry: false,
  })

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
export function modelNotListed(catalog: AgentCatalog | undefined, id: string) {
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
 * The efforts that the program lists, which come from the program even when
 * its models are aliases: those of the program, then those of each model,
 * as Codex lists them, once each.
 */
function listedEfforts(catalog: AgentCatalog | undefined) {
  return [
    ...new Set([
      ...(catalog?.efforts ?? []),
      ...(catalog?.models ?? []).flatMap((model) => model.efforts ?? []),
    ]),
  ]
}

/**
 * Whether the last read of the program, which is still current, listed
 * efforts and left out `effort`. A read with no effort proves nothing.
 */
export function effortNotListed(
  catalog: AgentCatalog | undefined,
  effort: string,
) {
  const listed = listedEfforts(catalog)
  return (
    !!catalog && !catalog.stale && listed.length > 0 && !listed.includes(effort)
  )
}

/** The efforts of the catalog that the profile does not allow yet. */
export function effortChoices(
  catalog: AgentCatalog | undefined,
  allowed: readonly string[],
): string[] {
  return listedEfforts(catalog).filter((effort) => !allowed.includes(effort))
}

/** A list of an agent profile, and the field of its default. */
const defaultOf = { models: 'defaultModel', efforts: 'defaultEffort' } as const
export type ProfileList = keyof typeof defaultOf

/** The profile with `entry` at the end of a list, once. */
export function withEntry(
  profile: AgentProfile,
  list: ProfileList,
  entry: string,
): AgentProfile {
  return profile[list].includes(entry)
    ? profile
    : { ...profile, [list]: [...profile[list], entry] }
}

/**
 * The profile without `entry` in a list, and with no default of that list
 * when `entry` was its default, so that one save sends a policy that the
 * engine keeps.
 */
export function withoutEntry(
  profile: AgentProfile,
  list: ProfileList,
  entry: string,
): AgentProfile {
  const field = defaultOf[list]
  return {
    ...profile,
    [list]: profile[list].filter((item) => item !== entry),
    [field]: profile[field] === entry ? null : profile[field],
  }
}
