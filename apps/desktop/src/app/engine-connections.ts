import type { EngineSource } from '@/pages/workbench'
import { addEngine, listEngines, pickEngine, removeEngine } from '@/shared/api'

/**
 * The engines of the connection manager, which the app core keeps: the
 * tokens stay there.
 */
export const engineConnections: EngineSource = {
  list: listEngines,
  add: addEngine,
  remove: removeEngine,
  pick: pickEngine,
}
