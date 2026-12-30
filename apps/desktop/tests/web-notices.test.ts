import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { build, type UserConfig } from 'vite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { webNotices } from '../scripts/notices.ts'
import config from '../vite.config.ts'

const mit = 'MIT License\n\nCopyright (c) A person'
let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vvorkflow-notices-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

/** Writes files in the root of the sample app. */
function write(files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    const file = join(root, name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
}

/** Builds an app with one package, which only `importer` uses. */
async function notices(
  importer: 'page' | 'worker' | 'asset',
  license: string,
  files: Record<string, string> = {},
) {
  const use = `import { value } from 'sample'\nself.value = value\n`
  write({
    'index.html': '<script type="module" src="/page.js"></script>',
    'page.js': {
      page: use,
      worker: `new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })`,
      asset: `import url from 'sample/index.js?url&no-inline'\nself.url = url`,
    }[importer],
    'worker.js': use,
    'node_modules/sample/package.json': JSON.stringify({
      name: 'sample',
      version: '1.2.3',
      type: 'module',
      main: 'index.js',
      license,
    }),
    'node_modules/sample/index.js': 'export const value = Math.random()\n',
    ...Object.fromEntries(
      Object.entries(files).map(([name, text]) => [
        `node_modules/sample/${name}`,
        text,
      ]),
    ),
  })
  const { page, worker } = webNotices(join(root, 'notices'))
  await build({
    root,
    configFile: false,
    logLevel: 'silent',
    plugins: [page],
    worker: { format: 'es', plugins: () => [worker] },
    build: { outDir: join(root, 'dist') },
  })
  return readFileSync(join(root, 'notices/desktop/web.txt'), 'utf8')
}

describe('the notices of a web build', () => {
  it.each(['page', 'worker', 'asset'] as const)(
    'have a package that only the %s ships, with its texts',
    async (importer) => {
      const text = await notices(importer, 'MIT', {
        LICENSE: mit,
        THIRD_PARTY_NOTICES: 'A part is from other-package (ISC).',
      })
      expect(text).toContain('sample 1.2.3\nLicense: MIT')
      expect(text).toContain(mit)
      expect(text).toContain('A part is from other-package (ISC).')
    },
  )

  it.each(['page', 'worker', 'asset'] as const)(
    'stop a package with a refused license that only the %s ships',
    async (importer) => {
      await expect(notices(importer, 'EPL-2.0')).rejects.toThrow(
        'sample 1.2.3 (EPL-2.0)',
      )
    },
  )

  it('stop a shipped file that names a refused license', async () => {
    const text =
      '/* SPDX-License-Identifier: EPL-2.0 OR GPL-3.0-or-later */\nexport const value = Math.random()\n'
    await expect(
      notices('worker', 'MIT', { 'index.js': text }),
    ).rejects.toThrow('sample 1.2.3 (a part with EPL-2.0 OR GPL-3.0-or-later)')
  })

  it.each([
    'Eclipse Public License - v 2.0',
    'GNU Lesser General Public License',
    'GPLv3',
    'LGPL-2.1-or-later',
    'EPL 2.0',
    'CC-BY-NC-SA-4.0',
  ])('stop a package whose third-party notices name %s', async (name) => {
    await expect(
      notices('worker', 'MIT', {
        'ThirdPartyNotices.txt': `elkjs\n\n${name}`,
      }),
    ).rejects.toThrow('sample 1.2.3 (a part with ')
  })

  it('come from the page and the workers of the app', () => {
    const app = (config as (env: { mode: string }) => UserConfig)({
      mode: 'production',
    })
    expect(app.plugins?.flat()).toContainEqual(
      expect.objectContaining({ name: 'vvorkflow-notices' }),
    )
    expect(app.worker?.plugins?.()).toContainEqual(
      expect.objectContaining({ name: 'vvorkflow-notices-worker' }),
    )
  })
})

// The legacy build of PDF.js has core-js in it, and its package has no notice
// of that. The license is in `src/`, beside the reader that loads PDF.js.
it('have the license of the core-js that PDF.js includes', () => {
  const folder = join(import.meta.dirname, '../src/pages/workbench/ui/file')
  const license = readFileSync(join(folder, 'core-js.LICENSE'), 'utf8')
  const require = createRequire(import.meta.url)
  for (const name of ['pdf.mjs', 'pdf.worker.mjs']) {
    const source = readFileSync(
      require.resolve(`pdfjs-dist/legacy/build/${name}`),
      'utf8',
    )
    const copyright = /copyright: '© (.+?)\. All rights reserved/.exec(source)
    const holders = copyright?.[1].split(', ') ?? []
    expect(holders.length).toBeGreaterThan(0)
    for (const holder of holders) expect(license).toContain(holder)
  }
})
