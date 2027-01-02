// Sample text files for the stories and the screen capture. It never goes into `src/`.
import type { ChangeSource, FileSource, FileText } from '../src/pages/workbench'
import { isTextFile } from '../src/pages/workbench/model/documents'
import { EngineRequestError } from '../src/shared/api'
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
              { kind: 'file', id: 'tt/report.pdf', name: 'report.pdf' },
              { kind: 'file', id: 'tt/slides.pptx', name: 'slides.pptx' },
              { kind: 'file', id: 'tt/photo.jpg', name: 'photo.jpg' },
              { kind: 'file', id: 'tt/clip.webm', name: 'clip.webm' },
              { kind: 'file', id: 'tt/report.docx', name: 'report.docx' },
              { kind: 'file', id: 'tt/report.xlsx', name: 'report.xlsx' },
            ],
          }
        : worktree,
    ),
  }),
)

/** The text of a sample file, from its name. */
function sampleText(path: string): string {
  if (path === 'page.HTML')
    return '<!doctype html>\n<title>Page</title>\n<h1>Page</h1>\n'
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
  /** Supply document bytes before opening or replace a document under watch. */
  setDocument: (path: string, data: Uint8Array) => void
  /**
   * Writes an image or removes it, as another program does, and tells the
   * change. Each write gives the image a new URL.
   */
  setImage: (worktree: string, path: string, present: boolean) => void
  gitChanged: (worktree: string) => void
  /** The changes of the files and the Git data of each worktree. */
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
 * the version of the file. Document and media samples have no text read. In
 * `HEAD`, a TypeScript file has an older text, and an untracked Markdown file
 * is not there. No image is at a path in the folder `missing`, until
 * `setImage` puts it there.
 */
export function sampleFiles(): SampleFiles {
  const files = new Map<string, FileText>()
  const documents = new Map<string, Uint8Array>()
  const listeners = new Set<Parameters<ChangeSource['subscribe']>[0]>()
  const tell = (worktree: string, path: string) => {
    // The watch of the engine tells a change after a moment.
    setTimeout(() => {
      for (const listener of listeners) listener({ worktree, paths: [path] })
    }, 100)
  }
  // The revision of each image that a story wrote, or 0 for a removed one.
  const images = new Map<string, number>()
  let writes = 0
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
    document: async (worktree, path) => {
      current(worktree, path)
      const replacement = documents.get(path)
      if (replacement) return replacement.slice()
      const file = path.split('/').at(-1)!
      if (['slides.pptx', 'report.docx', 'report.xlsx'].includes(file)) {
        const response = await fetch('/media/' + file)
        return new Uint8Array(await response.arrayBuffer())
      }
      return samplePdf()
    },
    convertOffice: async (worktree, path) => {
      current(worktree, path)
      return samplePdf()
    },
    read: (worktree, path) =>
      isTextFile(path)
        ? Promise.resolve(current(worktree, path))
        : Promise.reject(new Error(`${path} is not a text file.`)),
    write: (worktree, path, text, expected) => {
      if (current(worktree, path).version !== expected)
        return Promise.resolve({ conflict: true })
      const written = snapshot(text)
      files.set(`${worktree}\0${path}`, written)
      tell(worktree, path)
      return Promise.resolve({ version: written.version })
    },
    // A new file, never over a file that a read or a write made.
    create: (worktree, path, text) => {
      const key = `${worktree}\0${path}`
      if (files.has(key))
        return Promise.reject(new Error(`${path} is there already.`))
      const written = snapshot(text)
      files.set(key, written)
      tell(worktree, path)
      return Promise.resolve(written.version)
    },
    mediaUrl: async (_worktree, path) => {
      const revision = images.get(path)
      if (revision === 0 || (!revision && path.startsWith('missing/')))
        throw new EngineRequestError('notFound', `${path} does not exist.`)
      const url = `/media/${path.split('/').at(-1)}`
      return revision ? `${url}?revision=${revision}` : url
    },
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
    setDocument: (path, data) => {
      documents.set(path, data)
      for (const key of files.keys())
        if (key.endsWith(`\0${path}`))
          tell(key.slice(0, key.indexOf('\0')), path)
    },
    setImage: (worktree, path, present) => {
      images.set(path, present ? ++writes : 0)
      tell(worktree, path)
    },
    gitChanged: (worktree) => {
      for (const listener of listeners) listener({ worktree, paths: null })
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

/** Two pages with searchable text. All bytes are ASCII, including the offsets. */
function samplePdf() {
  const page = (id: number) =>
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 600] /Resources << /Font << /F1 5 0 R >> >> /Contents ' +
    id +
    ' 0 R >>'
  const content = (text: string) => {
    const line = 'BT /F1 22 Tf 40 500 Td (' + text + ') Tj ET'
    return '<< /Length ' + line.length + ' >>\nstream\n' + line + '\nendstream'
  }
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    page(6),
    page(7),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    content('Field report'),
    content('Overview of results'),
  ]
  let pdf = '%PDF-1.4\n'
  let table = 'xref\n0 8\n0000000000 65535 f \n'
  objects.forEach((body, index) => {
    table += String(pdf.length).padStart(10, '0') + ' 00000 n \n'
    pdf += index + 1 + ' 0 obj\n' + body + '\nendobj\n'
  })
  return new TextEncoder().encode(
    pdf +
      table +
      'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n' +
      pdf.length +
      '\n%%EOF\n',
  )
}
