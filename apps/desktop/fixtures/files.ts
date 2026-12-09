// Sample text files for the stories and the screen capture. It never goes into `src/`.
import type { FileSource, FileText } from '../src/pages/workbench'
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
  /** Changes each file with this path, as another program does. */
  change: (path: string, text: string) => void
}

declare global {
  interface Window {
    /** The sample files of the story, for a story test. */
    sampleFiles?: SampleFiles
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
  let count = 0
  const version = () => `v${++count}`
  const current = (worktree: string, path: string) => {
    const key = `${worktree}\0${path}`
    let file = files.get(key)
    if (!file) {
      file = { text: sampleText(path), version: version() }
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
      const written = { text, version: version() }
      files.set(`${worktree}\0${path}`, written)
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
    change: (path, text) => {
      for (const key of files.keys())
        if (key.endsWith(`\0${path}`))
          files.set(key, { text, version: version() })
    },
  }
}
