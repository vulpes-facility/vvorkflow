import type { EngineSource } from '../model/engines'
import {
  addEngine,
  deviceCertificate,
  listEngines,
  pickEngine,
  removeEngine,
} from '@/shared/api'

/**
 * The engines of the connection manager, which the app core keeps: the
 * tokens stay there.
 */
export const engineConnections: EngineSource = {
  list: listEngines,
  certificate: deviceCertificate,
  add: addEngine,
  remove: removeEngine,
  pick: pickEngine,
}
