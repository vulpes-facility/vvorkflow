import type { FileSource } from '@/pages/workbench'
import { EngineRequestError, readFile, writeFile } from '@/shared/api'

/**
 * The text files of the engine. A refusal of a write for a changed file is
 * the conflict of the save, which the user resolves; each other refusal is
 * an error.
 */
export const engineFiles: FileSource = {
  id: 'engine',
  read: readFile,
  async write(worktree, path, text, expected) {
    try {
      return { version: await writeFile(worktree, path, text, expected) }
    } catch (thrown) {
      if (thrown instanceof EngineRequestError && thrown.code === 'conflict')
        return { conflict: true }
      throw thrown
    }
  },
}
