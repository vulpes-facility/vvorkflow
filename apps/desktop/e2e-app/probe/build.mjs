// Builds the check once, and copies it into the web files of each app.
import { cpSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'vite'
const here = import.meta.dirname
const out = join(here, 'dist')
await build({
  root: here,
  configFile: false,
  logLevel: 'warn',
  base: '/probe/',
  worker: { format: 'es' },
  build: {
    outDir: out,
    emptyOutDir: true,
    rolldownOptions: {
      input: join(here, 'main.js'),
      preserveEntrySignatures: 'exports-only',
      output: { entryFileNames: 'probe.js' },
    },
  },
})
for (const target of ['../../public/probe', '../macos-page/probe']) {
  rmSync(join(here, target), { recursive: true, force: true })
  cpSync(out, join(here, target), { recursive: true })
}
