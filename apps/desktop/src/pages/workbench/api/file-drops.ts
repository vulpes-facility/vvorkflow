import {
  importDroppedEntries,
  inspectDroppedPaths,
  watchFileDrop,
} from '@/shared/api'
import type { FileDropSource } from '../model/os-drop'

/** The drops of the system on this window, through the app core. */
export const fileDrops: FileDropSource = {
  watch: watchFileDrop,
  inspect: inspectDroppedPaths,
  finishCopy: importDroppedEntries,
}
