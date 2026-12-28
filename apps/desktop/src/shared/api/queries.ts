import { queryOptions } from '@tanstack/react-query'
import { baseScope } from '../lib/state/query-scope'
import type { AppSettings, EngineList } from './engine'

/** The settings of the app, which the app core keeps. */
export const settingsKey = [...baseScope, 'settings'] as const

/** The engine catalog with the active engine of the window. */
export const enginesKey = [...baseScope, 'engines'] as const

/** The third-party notices of this build. */
export const noticesKey = [...baseScope, 'third-party-notices'] as const

export const settingsQuery = (read: () => Promise<AppSettings>) =>
  queryOptions({ queryKey: settingsKey, queryFn: read })

export const enginesQuery = (list: () => Promise<EngineList>) =>
  queryOptions({ queryKey: enginesKey, queryFn: list })
