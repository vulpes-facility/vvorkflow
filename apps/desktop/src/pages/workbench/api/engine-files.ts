import type { FileSource, LooseFileSource } from '../model/files'
import { remoteLooseFiles } from '../model/remote-loose-files'
import {
  EngineRequestError,
  locateLinks,
  looseFiles,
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
  convertOffice: (worktree, path) => readDocument(worktree, path, true),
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
  create: (worktree, path, text) => writeFile(worktree, path, text),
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

/**
 * The files outside the open worktrees of the local engine, by the tokens
 * of the terminal links. A refusal of a write for a changed file is the
 * conflict of the save, as for a file of a worktree.
 */
export const engineLooseFiles: LooseFileSource = {
  open: looseFiles.open,
  close: looseFiles.close,
  read: looseFiles.read,
  mediaUrl: looseFiles.mediaUrl,
  local: {
    resolve: looseFiles.resolve,
    create: looseFiles.create,
    async write(token, text, expected) {
      try {
        return { version: await looseFiles.write(token, text, expected) }
      } catch (thrown) {
        if (thrown instanceof EngineRequestError && thrown.code === 'conflict')
          return { conflict: true }
        throw thrown
      }
    },
  },
}

/** The files outside the open worktrees of a remote engine, only to read. */
export const engineRemoteLooseFiles = remoteLooseFiles({
  open: looseFiles.open,
  close: looseFiles.close,
  read: looseFiles.read,
  mediaUrl: looseFiles.mediaUrl,
  locate: locateLinks,
  gone: (error) =>
    error instanceof EngineRequestError && error.code === 'notFound',
})
