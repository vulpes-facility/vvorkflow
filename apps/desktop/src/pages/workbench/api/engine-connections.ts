import type { EngineSource } from '../model/engines'
import {
  deviceAccess,
  localSharing,
  addEngine,
  authorizeEngine,
  deviceCertificate,
  listEngines,
  pickEngine,
  removeEngine,
  engineDrafts,
} from '@/shared/api'

/**
 * The engines of the connection manager, which the app core keeps: the
 * tokens stay there.
 */
export const engineConnections: EngineSource = {
  access: deviceAccess,
  sharing: localSharing,
  list: listEngines,
  certificate: deviceCertificate,
  add: addEngine,
  authorize: authorizeEngine,
  remove: removeEngine,
  drafts: engineDrafts,
  pick: pickEngine,
}
