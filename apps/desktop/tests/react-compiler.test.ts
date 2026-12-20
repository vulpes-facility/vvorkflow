import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { transformSync } from '@babel/core'
import reactCompiler from 'babel-plugin-react-compiler'
import { expect, it } from 'vitest'

const src = join(import.meta.dirname, '../src')

/**
 * The files where the React Compiler skips a component or a hook today, so
 * that it renders again with each render of its parent. The list only
 * shrinks: a file that compiles leaves it, and a new skip fails the test.
 */
const skipped = [
  'pages/android/ui/android-app.tsx',
  'pages/android/ui/computers.tsx',
  'pages/android/ui/file-editor.tsx',
  'pages/android/ui/terminals.tsx',
  'pages/workbench/api/engine-terminals.ts',
  'pages/workbench/api/engine-workspace.ts',
  'pages/workbench/model/source-control.ts',
  'pages/workbench/ui/engines/access-settings.tsx',
  'pages/workbench/ui/engines/add-engine.tsx',
  'pages/workbench/ui/engines/engine-dialog.tsx',
  'pages/workbench/ui/engines/engine-settings.tsx',
  'pages/workbench/ui/explorer/explorer-view.tsx',
  'pages/workbench/ui/mail/mail-records.tsx',
  'pages/workbench/ui/mail/use-mail-history.ts',
  'pages/workbench/ui/media-viewer/media-viewer.tsx',
  'pages/workbench/ui/name-dialog/name-dialog.tsx',
  'pages/workbench/ui/settings/harness-settings.tsx',
  'pages/workbench/ui/settings/settings-view.tsx',
  'pages/workbench/ui/source-control/partial.tsx',
]

/** An event of the logger of the React Compiler. */
interface CompilerEvent {
  kind: string
  data?: string
  detail?: { reason?: string; options?: { reason?: string } }
}

/** The reasons why the React Compiler skips a function of a file. */
function skips(file: string): string[] {
  const reasons: string[] = []
  const logEvent = (_: string | null, event: CompilerEvent) => {
    if (event.kind === 'CompileError' || event.kind === 'PipelineError')
      reasons.push(
        event.detail?.options?.reason ??
          event.detail?.reason ??
          event.data ??
          event.kind,
      )
  }
  transformSync(readFileSync(join(src, file), 'utf8'), {
    filename: file,
    babelrc: false,
    configFile: false,
    parserOpts: {
      plugins: file.endsWith('.tsx') ? ['typescript', 'jsx'] : ['typescript'],
    },
    plugins: [[reactCompiler, { logger: { logEvent } }]],
  })
  return reasons
}

it('compiles each component and hook, except in the known files', () => {
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    .sort()
  const found = Object.fromEntries(
    files.flatMap((file) => {
      const reasons = skips(file)
      return reasons.length > 0 ? [[file, reasons]] : []
    }),
  )
  expect(Object.keys(found), JSON.stringify(found, null, 2)).toEqual(skipped)
}, 120_000)
