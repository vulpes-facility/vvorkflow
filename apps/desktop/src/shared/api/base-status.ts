import { createStore } from '../lib/state/emitter'
import type { BaseStatus } from './engine'

/**
 * The state of the connection of the app core to the base engine
 * (`docs/architecture/engine.md`, "Desktop base engine"), which the
 * bootstrap of the page gives and then follows; none before it answers.
 */
export const baseStatus = createStore<BaseStatus | undefined>(undefined)
