import type { FileSource } from '../model/files'
import {
  EngineRequestError,
  mediaUrl,
  readDocument,
  readFile,
  showFile,
  writeFile,
} from '@/shared/api'

/**
 * The text files of the engine. A refusal of a write for a changed file is
 * the conflict of the save, which the user resolves; each other refusal is
 * an error. A file that is not in `HEAD` has no text there, and its diff
 * shows each line as new.
 */
export const engineFiles: FileSource = {
  id: 'engine',
  read: readFile,
  document: readDocument,
  mediaUrl,
  async write(worktree, path, text, expected) {
    try {
      return { version: await writeFile(worktree, path, text, expected) }
    } catch (thrown) {
      if (thrown instanceof EngineRequestError && thrown.code === 'conflict')
        return { conflict: true }
      throw thrown
    }
  },
  async head(worktree, path) {
    try {
      return await showFile(worktree, path)
    } catch (thrown) {
      if (thrown instanceof EngineRequestError && thrown.code === 'notFound')
        return null
      throw thrown
    }
  },
}
