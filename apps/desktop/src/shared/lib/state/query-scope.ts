import { createContext, useContext } from 'react'

/**
 * The scope that starts each query key (`docs/architecture/workbench.md`,
 * "Query keys"): the base, which is the app core and the base engine of this
 * device, or one engine, so that the data of two engines never shares a key.
 */
export const baseScope = ['base'] as const

/** The scope of the data of one engine, by the id that the page knows it by. */
export function engineScope(engine: string) {
  return ['engine', engine] as const
}

/** The id of an engine of the catalog in a key: its id, or `local`. */
export function engineId(id: string | null | undefined): string {
  return id ?? 'local'
}

/**
 * The engine that supplies the content of the page: the active engine of a
 * desktop window, or the PC of the Android app.
 */
export const ActiveEngine = createContext('local')

/** The id of the engine that supplies the content of the page. */
export function useActiveEngine(): string {
  return useContext(ActiveEngine)
}
