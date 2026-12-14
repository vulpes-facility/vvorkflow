// Sample text files for the stories and the screen capture. It never goes into `src/`.
import type { ChangeSource, FileSource, FileText } from '../src/pages/workbench'
import { markdownFile, typeScriptFile, typeScriptOriginal } from './editor'
import { repositories, type SampleRepository } from './repositories'

/**
 * The sample repositories with an image and a video in the root of the
 * current worktree, which the stories serve from `fixtures/media`.
 */
export const fileRepositories: SampleRepository[] = repositories.map(
  (repository) => ({
    ...repository,
    worktrees: repository.worktrees.map((worktree) =>
      worktree.current
        ? {
            ...worktree,
            children: [
              ...worktree.children,
              { kind: 'file', id: 'tt/photo.jpg', name: 'photo.jpg' },
              { kind: 'file', id: 'tt/clip.webm', name: 'clip.webm' },
            ],
          }
        : worktree,
    ),
  }),
)

/** The text of a sample file, from its name. */
function sampleText(path: string): string {
  if (path.endsWith('.md')) return markdownFile.text
  if (path.endsWith('.json'))
    return '{\n  "name": "@vvorkflow/desktop",\n  "private": true\n}\n'
  return typeScriptFile.text
}

/** Sample files, with a change of another program for a story test. */
export type SampleFiles = FileSource & {
  /**
   * Changes each file with this path, as another program does, and tells
   * the change, as the watch of the engine does. With `watched` as false, as
   * in a folder that git ignores, the change comes without a word.
   */
  change: (path: string, text: string, watched?: boolean) => void
  /** The changes of the files: each change and each save. */
  changes: ChangeSource
}

declare global {
  interface Window {
    /** The sample files of the story, for a story test. */
    sampleFiles?: SampleFiles
    /** The links that the previews of the story opened outside the app. */
    openedLinks?: string[]
  }
}

/**
 * Sample text files that keep their saves, as the engine does: a write needs
 * the version of the file. A path that ends with `.png` is not text. In
 * `HEAD`, a TypeScript file has an older text, and an untracked Markdown file
 * is not there.
 */
export function sampleFiles(): SampleFiles {
  const files = new Map<string, FileText>()
  const listeners = new Set<Parameters<ChangeSource['subscribe']>[0]>()
  const tell = (worktree: string, path: string) => {
    // The watch of the engine tells a change after a moment.
    setTimeout(() => {
      for (const listener of listeners) listener({ worktree, paths: [path] })
    }, 100)
  }
  // Like a content hash, the same bytes always give the same version.
  const versions = new Map<string, string>()
  const snapshot = (text: string) => {
    const version = versions.get(text) ?? `v${versions.size + 1}`
    versions.set(text, version)
    return { text, version }
  }
  const current = (worktree: string, path: string) => {
    const key = `${worktree}\0${path}`
    let file = files.get(key)
    if (!file) {
      file = snapshot(sampleText(path))
      files.set(key, file)
    }
    return file
  }
  return {
    id: 'sample',
    read: (worktree, path) =>
      path.endsWith('.png')
        ? Promise.reject(new Error(`${path} is not a text file.`))
        : Promise.resolve(current(worktree, path)),
    write: (worktree, path, text, expected) => {
      if (current(worktree, path).version !== expected)
        return Promise.resolve({ conflict: true })
      const written = snapshot(text)
      files.set(`${worktree}\0${path}`, written)
      tell(worktree, path)
      return Promise.resolve({ version: written.version })
    },
    mediaUrl: (_worktree, path) =>
      Promise.resolve(`/media/${path.split('/').at(-1)}`),
    head: (_worktree, path) => {
      if (path.endsWith('.md')) return Promise.resolve(null)
      const text = path.endsWith('.json')
        ? sampleText(path)
        : typeScriptOriginal
      return Promise.resolve({ text, version: 'head' })
    },
    change: (path, text, watched = true) => {
      for (const key of files.keys())
        if (key.endsWith(`\0${path}`)) {
          files.set(key, snapshot(text))
          if (watched) tell(key.slice(0, key.indexOf('\0')), path)
        }
    },
    changes: {
      watch: () => Promise.resolve(),
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
  }
}
