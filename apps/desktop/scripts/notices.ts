// The third-party notices of the web bundle (docs/conventions/release.md,
// "Third-party notices"): each package that the build ships, with its license
// text, in `target/notices/<product>/web.txt`. `third-party/notices.mjs` joins
// it with the notices of the Rust crates into the file of each product.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import { acceptedLicenses } from '../../../third-party/accepted.mjs'

const desktop = join(dirname(fileURLToPath(import.meta.url)), '..')
const repository = join(desktop, '../..')
const require = createRequire(join(desktop, 'package.json'))

export { acceptedLicenses }

/**
 * Whether an SPDX license expression lets a package ship: an accepted license
 * on one side of each OR, and on each side of each AND. An exception counts
 * only as the whole `<license> WITH <exception>` of the list. A missing or
 * malformed expression fails.
 */
export function licenseAllowed(
  expression: string | null | undefined,
  accepted: readonly string[] = acceptedLicenses(),
): boolean {
  const tokens = expression?.match(/\(|\)|[^\s()]+/g) ?? []
  let at = 0
  const word = (value: string) => tokens[at]?.toUpperCase() === value
  const primary = (): boolean => {
    if (tokens[at] === '(') {
      at++
      const value = either()
      if (tokens[at++] !== ')') throw new Error('unbalanced')
      return value
    }
    const id = tokens[at++]
    if (!id || id === ')' || ['AND', 'OR', 'WITH'].includes(id.toUpperCase()))
      throw new Error('no license')
    if (!word('WITH')) return accepted.includes(id)
    at++
    const exception = tokens[at++]
    if (!exception) throw new Error('no exception')
    return accepted.includes(`${id} WITH ${exception}`)
  }
  const both = (): boolean => {
    let value = primary()
    while (word('AND')) {
      at++
      value = primary() && value
    }
    return value
  }
  const either = (): boolean => {
    let value = both()
    while (word('OR')) {
      at++
      value = both() || value
    }
    return value
  }
  try {
    const value = either()
    return at === tokens.length && value
  } catch {
    return false
  }
}

/**
 * The text of the license files and the notice files of a package folder. A
 * notice file can also be about third-party code in the package itself, such
 * as `THIRD_PARTY_NOTICES`.
 */
function packageTexts(folder: string) {
  const files = readdirSync(folder).sort()
  const read = (pattern: RegExp) =>
    files
      .filter((name) => pattern.test(name))
      .map((name) => readFileSync(join(folder, name), 'utf8').trim())
      .join('\n\n') || undefined
  return {
    license: read(/^(licen[cs]e|copying)([.-]|$)/i),
    notice: read(/^(notice|third[ _-]?party)/i),
  }
}

/** The standard text of the first accepted license of an expression. */
function standardText(expression: string, accepted: readonly string[]) {
  const id = expression
    .match(/[^\s()]+/g)
    ?.find((token) => accepted.includes(token))
  if (!id) return undefined
  const text = (
    require(`spdx-license-list/licenses/${id}.json`) as {
      licenseText: string
    }
  ).licenseText
  return `The package has no license file. The standard text of ${id} follows.\n\n${text.trim()}`
}

interface Entry {
  name: string
  version: string
  license: string
  author?: string
  url?: string
  text?: string
  notice?: string
}

function entryText(entry: Entry, accepted: readonly string[]) {
  return [
    '-'.repeat(80),
    `${entry.name} ${entry.version}`,
    `License: ${entry.license}`,
    entry.author && `Author: ${entry.author}`,
    entry.url,
    '',
    entry.text ?? standardText(entry.license, accepted),
    entry.notice && `\n${entry.notice}`,
    '',
  ]
    .filter((line) => line !== undefined)
    .join('\n')
}

interface Person {
  name?: string
  email?: string
  url?: string
}

interface Manifest {
  name?: string
  version?: string
  license?: string
  author?: string | Person
  homepage?: string
  repository?: string | { url?: string }
}

function authorOf(author: Manifest['author']) {
  if (typeof author !== 'object') return author
  const { name, email, url } = author
  return [name, email && `<${email}>`, url && `(${url})`]
    .filter(Boolean)
    .join(' ')
}

/** The notices of a package from its folder. */
function packageEntry(folder: string, manifest: Manifest): Entry {
  const { name = '', version = '', license, homepage, repository } = manifest
  const { license: text, notice } = packageTexts(folder)
  return {
    name,
    version,
    license: license ?? '',
    author: authorOf(manifest.author),
    url:
      homepage ??
      (typeof repository === 'object' ? repository.url : repository),
    text,
    notice,
  }
}

const readManifest = (folder: string) =>
  JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as Manifest

/**
 * The folder of the package of a file: the nearest one with a name and a
 * version, because a folder of a package can have a `package.json` that only
 * gives the type of its modules. None for a file of the app itself.
 */
function packageFolder(file: string): string | undefined {
  for (
    let folder = dirname(file);
    /[\\/]node_modules[\\/]/.test(folder);
    folder = dirname(folder)
  ) {
    if (!existsSync(join(folder, 'package.json'))) continue
    const { name, version } = readManifest(folder)
    if (name && version) return folder
  }
}

/**
 * The packages of the style sheets: an `@import` of a package in the CSS
 * entry ships in the CSS bundle, which names no module of the package.
 */
function stylePackages(): string[] {
  const css = readFileSync(join(desktop, 'src/app/styles/index.css'), 'utf8')
  return [...css.matchAll(/^@import\s+['"]([^'"./][^'"]*)['"]/gm)].map(
    ([, specifier]) => {
      const parts = specifier.split('/')
      const name = parts.slice(0, specifier.startsWith('@') ? 2 : 1).join('/')
      return realpathSync(join(desktop, 'node_modules', name))
    },
  )
}

/**
 * Licenses that are not on the list, as the third-party notices of a package
 * name them. A text has no expression to check, so this finds the families
 * that a package is known to include, and the build then needs a person.
 */
const refusedNames =
  /\b(?:Affero |Lesser |Library )?General Public License\b|\bEclipse Public License\b|\b(?:[AL]?GPL|EPL|CDDL|SSPL)[ -]?v?\d|\bCC[ -]BY[ -](?:NC|ND|SA)\b/i

/**
 * What a shipped file or a notice file of a package says against the list,
 * when it differs from the `package.json` of the package.
 */
function refusedParts(
  files: readonly string[],
  entry: Entry,
  accepted: readonly string[],
): string[] {
  const parts = files.flatMap((file) =>
    [
      ...readFileSync(file, 'utf8').matchAll(
        /SPDX-License-Identifier:[ \t]*([\w.+() -]*[\w.+)])/g,
      ),
    ]
      .map(([, expression]) => expression)
      .filter((expression) => !licenseAllowed(expression, accepted)),
  )
  const named = refusedNames.exec(entry.notice ?? '')?.[0]
  return [...new Set(named ? [...parts, named] : parts)]
}

/**
 * The third-party files that the app keeps in its own source with their
 * license beside them, such as generated icon shapes: each bundled module of
 * `src/` whose folder has a `*.LICENSE` file.
 */
function embeddedEntries(files: Iterable<string>): string[] {
  // Each license file, with the `@license` line of a module beside it.
  const titles = new Map<string, string | undefined>()
  for (const file of files) {
    const path = resolve(file)
    if (!path.startsWith(join(desktop, 'src'))) continue
    const folder = dirname(path)
    const title = /@license\s+(.+)/.exec(readFileSync(path, 'utf8'))?.[1]
    for (const name of readdirSync(folder).filter((file) =>
      file.endsWith('.LICENSE'),
    ))
      if (!titles.get(join(folder, name))) titles.set(join(folder, name), title)
  }
  return [...titles].map(([file, title]) =>
    [
      '-'.repeat(80),
      title ?? basename(file).replace(/\.LICENSE$/, ''),
      '',
      readFileSync(file, 'utf8').trim(),
      '',
    ].join('\n'),
  )
}

/** The product of a build, from its output folder; none for other builds. */
function productOf(outDir: string) {
  return { dist: 'desktop', 'dist-android': 'android' }[basename(outDir)]
}

/**
 * The notices of the packages of a build.
 *
 * @param files The files that ship, with a part of a package or a whole one.
 * @throws For a package with a license outside the list, in its manifest, in
 *   a shipped file, or in its notices of third-party code.
 */
function packageNotices(files: Iterable<string>): string[] {
  const accepted = acceptedLicenses()
  const folders = new Map<string, string[]>(
    stylePackages().map((folder) => [folder, []]),
  )
  for (const file of files) {
    const folder = packageFolder(file)
    if (folder) folders.set(folder, [...(folders.get(folder) ?? []), file])
  }
  const entries = new Map<string, Entry>()
  const refused = new Set<string>()
  for (const [folder, shipped] of folders) {
    const entry = packageEntry(folder, readManifest(folder))
    const id = `${entry.name} ${entry.version}`
    entries.set(id, entry)
    if (!licenseAllowed(entry.license, accepted))
      refused.add(`${id} (${entry.license || 'none'})`)
    for (const part of refusedParts(shipped, entry, accepted))
      refused.add(`${id} (a part with ${part})`)
  }
  if (refused.size > 0)
    throw new Error(
      `These packages have a license outside third-party/about.toml: ${[...refused].join(', ')}`,
    )
  return [...entries.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => entryText(entry, accepted))
}

/**
 * Writes the web notices of a build of the app, and fails the build on a
 * package whose license is not on the accepted list.
 *
 * @param output The folder of the notices of each product.
 * @returns The plugin of the build, and the plugin of its workers: Vite gives
 *   each worker a bundle of its own, before the bundle of the page is ready.
 */
export function webNotices(output = join(repository, 'target/notices')): {
  page: Plugin
  worker: Plugin
} {
  let product: string | undefined
  let root = desktop
  /** The files that ship, of the page and of its workers. */
  const files = new Set<string>()
  const collect = (name: string): Plugin => ({
    name,
    apply: 'build',
    generateBundle(_options, bundle) {
      for (const item of Object.values(bundle)) {
        // A file that ships as it is, such as the worker of PDF.js.
        const ids =
          item.type === 'asset'
            ? item.originalFileNames.map((file) => resolve(root, file))
            : Object.entries(item.modules)
                .filter(([, module]) => module.renderedLength > 0)
                .map(([id]) => id)
        for (const id of ids) {
          const file = id.split('?')[0]
          if (!id.startsWith('\0') && existsSync(file)) files.add(file)
        }
      }
    },
  })
  const page = collect('vvorkflow-notices')
  return {
    worker: collect('vvorkflow-notices-worker'),
    page: {
      ...page,
      configResolved(config) {
        product = productOf(config.build.outDir)
        root = config.root
      },
      writeBundle() {
        if (!product) return
        const text = [...packageNotices(files), ...embeddedEntries(files)].join(
          '\n',
        )
        const folder = join(output, product)
        mkdirSync(folder, { recursive: true })
        writeFileSync(join(folder, 'web.txt'), text)
      },
    },
  }
}
