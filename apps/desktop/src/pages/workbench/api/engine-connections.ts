import type { EngineSource } from '../model/engines'
import {
  deviceAccess,
  addEngine,
  authorizeEngine,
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
  access: deviceAccess,
  list: listEngines,
  certificate: deviceCertificate,
  add: addEngine,
  authorize: authorizeEngine,
  remove: removeEngine,
  pick: pickEngine,
}
