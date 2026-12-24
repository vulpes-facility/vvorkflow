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
import license, { type Dependency } from 'rollup-plugin-license'
import type { Plugin } from 'vite'

const desktop = join(dirname(fileURLToPath(import.meta.url)), '..')
const repository = join(desktop, '../..')
const require = createRequire(join(desktop, 'package.json'))

/** The licenses that may ship, from the list that cargo-about also reads. */
export function acceptedLicenses(): string[] {
  const toml = readFileSync(join(repository, 'third-party/about.toml'), 'utf8')
  const list = /^accepted\s*=\s*\[([\s\S]*?)^\]/m.exec(toml)?.[1] ?? ''
  return [...list.matchAll(/^\s*"([^"]+)"/gm)].map(([, id]) => id)
}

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

/** The text of the license files and the notice files of a package folder. */
function packageTexts(folder: string) {
  const files = readdirSync(folder).sort()
  const read = (pattern: RegExp) =>
    files
      .filter((name) => pattern.test(name))
      .map((name) => readFileSync(join(folder, name), 'utf8').trim())
      .join('\n\n') || undefined
  return {
    license: read(/^(licen[cs]e|copying)([.-]|$)/i),
    notice: read(/^notice([.-]|$)/i),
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

/**
 * The packages of the style sheets: an `@import` of a package in the CSS
 * entry ships in the CSS bundle, which the license plugin does not see.
 */
function styleEntries(): Entry[] {
  const css = readFileSync(join(desktop, 'src/app/styles/index.css'), 'utf8')
  return [...css.matchAll(/^@import\s+['"]([^'"./][^'"]*)['"]/gm)].map(
    ([, specifier]) => {
      const parts = specifier.split('/')
      const name = parts.slice(0, specifier.startsWith('@') ? 2 : 1).join('/')
      const folder = realpathSync(join(desktop, 'node_modules', name))
      const manifest = JSON.parse(
        readFileSync(join(folder, 'package.json'), 'utf8'),
      ) as {
        version: string
        license?: string
        author?: string | { name?: string }
        homepage?: string
      }
      const texts = packageTexts(folder)
      return {
        name,
        version: manifest.version,
        license: manifest.license ?? '',
        author:
          typeof manifest.author === 'string'
            ? manifest.author
            : manifest.author?.name,
        url: manifest.homepage,
        text: texts.license,
        notice: texts.notice,
      }
    },
  )
}

/**
 * The third-party files that the app keeps in its own source with their
 * license beside them, such as generated icon shapes: each bundled module of
 * `src/` whose folder has a `*.LICENSE` file.
 */
function embeddedEntries(modules: Iterable<string>): string[] {
  const folders = new Map<string, string>()
  for (const id of modules) {
    if (id.startsWith('\0')) continue
    const path = resolve(id.split('?')[0])
    if (!path.startsWith(join(desktop, 'src')) || !existsSync(path)) continue
    const folder = dirname(path)
    for (const name of readdirSync(folder).filter((file) =>
      file.endsWith('.LICENSE'),
    )) {
      const title =
        /@license\s+(.+)/.exec(readFileSync(path, 'utf8'))?.[1] ??
        name.replace(/\.LICENSE$/, '')
      folders.set(
        join(folder, name),
        [
          '-'.repeat(80),
          title,
          '',
          readFileSync(join(folder, name), 'utf8').trim(),
          '',
        ].join('\n'),
      )
    }
  }
  return [...folders.values()]
}

/** The product of a build, from its output folder; none for other builds. */
function productOf(outDir: string) {
  return { dist: 'desktop', 'dist-android': 'android' }[basename(outDir)]
}

/**
 * Writes the web notices of a build of the app, and fails the build on a
 * package whose license is not on the accepted list.
 */
export function webNotices(): Plugin[] {
  let product: string | undefined
  const modules = new Set<string>()
  const collect: Plugin = {
    name: 'vvorkflow-notices-modules',
    apply: 'build',
    configResolved(config) {
      product = productOf(config.build.outDir)
    },
    renderChunk(_code, chunk) {
      for (const [id, module] of Object.entries(chunk.modules))
        if (module.renderedLength > 0) modules.add(id)
      return null
    },
  }
  const scan = license({
    thirdParty(dependencies: Dependency[]) {
      if (!product) return
      const accepted = acceptedLicenses()
      const entries = new Map<string, Entry>()
      for (const dependency of dependencies) {
        entries.set(`${dependency.name}@${dependency.version}`, {
          name: dependency.name ?? '',
          version: dependency.version ?? '',
          license: dependency.license ?? '',
          author: dependency.author?.text(),
          url:
            dependency.homepage ??
            (typeof dependency.repository === 'string'
              ? dependency.repository
              : dependency.repository?.url),
          text: dependency.licenseText ?? undefined,
          notice: dependency.noticeText ?? undefined,
        })
      }
      for (const entry of styleEntries())
        entries.set(`${entry.name}@${entry.version}`, entry)
      const refused = [...entries.values()].filter(
        (entry) => !licenseAllowed(entry.license, accepted),
      )
      if (refused.length > 0)
        throw new Error(
          `These packages have a license outside third-party/about.toml: ${refused
            .map(
              (entry) =>
                `${entry.name} ${entry.version} (${entry.license || 'none'})`,
            )
            .join(', ')}`,
        )
      const text = [
        ...[...entries.values()]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((entry) => entryText(entry, accepted)),
        ...embeddedEntries(modules),
      ].join('\n')
      const folder = join(repository, 'target/notices', product)
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, 'web.txt'), text)
    },
  }) as Plugin
  scan.apply = 'build'
  return [collect, scan]
}
