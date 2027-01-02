import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseAst, type Plugin } from 'vite'

const guard = readFileSync(
  new URL('./office-worker-guard.js', import.meta.url),
  'utf8',
)
const marker = 'URL.revokeObjectURL(import.meta.url);'

/** @silurus/ooxml 0.91.2 has no worker URL option. Emit its worker code
 * as static scripts so each response gets its own policy. Keep the app's
 * ban on blob and data workers and fail the build if the factories change. */
export function officeWorkers(): Plugin {
  const assets = new Map<string, string>()
  let dev = false
  return {
    name: 'vvorkflow-office-workers',
    enforce: 'pre',
    config: () => ({
      optimizeDeps: {
        exclude: ['@silurus/ooxml', '@silurus/ooxml-legacy-office'],
      },
    }),
    configureServer(server) {
      dev = true
      server.middlewares.use((request, response, next) => {
        const script = assets.get(request.url?.split('?')[0] ?? '')
        if (!script) return next()
        response.setHeader('Content-Type', 'text/javascript')
        response.end(script)
      })
    },
    transform(code, id) {
      if (!id.includes('/@silurus/ooxml/dist/') || !id.endsWith('.js')) return
      const emit = (body: string) => {
        const source = guard + '\n' + body
        const hash = createHash('sha256')
          .update(source)
          .digest('hex')
          .slice(0, 16)
        const fileName = 'assets/office-worker-' + hash + '.js'
        if (!dev) this.emitFile({ type: 'asset', fileName, source })
        assets.set('/' + fileName, source)
        return JSON.stringify('/' + fileName)
      }
      // Render workers are already separate files, each with one host.
      const external =
        /new URL\("\.\/assets\/(render-worker-[\w-]+\.js)",import.meta.url\)\.href/.exec(
          code,
        )
      if (external)
        return code.replace(
          external[0],
          emit(readFileSync(join(dirname(id), 'assets', external[1]!), 'utf8')),
        )
      if (!code.includes(marker)) return
      // Vite inlined the parser in a string followed by a blob and its
      // constructor. Read the literal, never evaluate package source.
      const { body } = parseAst(code)
      const index = body.findIndex(
        (part) =>
          part.type === 'VariableDeclaration' &&
          code.slice(part.start, part.end).includes(marker),
      )
      const entry = body[index],
        factory = body[index + 1]
      const script =
        entry?.type === 'VariableDeclaration' && entry.declarations.length === 2
          ? entry.declarations[0]?.init
          : undefined
      if (
        script?.type !== 'Literal' ||
        typeof script.value !== 'string' ||
        factory?.type !== 'FunctionDeclaration' ||
        !factory.id ||
        !code.slice(factory.start, factory.end).includes('new Worker(')
      )
        throw new Error('Unrecognized Office worker factory in ' + id)
      return (
        code.slice(0, entry!.start) +
        'function ' +
        factory.id.name +
        '(){return new Worker(' +
        emit(script.value) +
        ',{type:"module"})}' +
        code.slice(factory.end)
      )
    },
    generateBundle() {
      // Zero also means the package shape or its path changed.
      if (assets.size !== 10)
        throw new Error(
          'Review the Office worker factories before bundling this version.',
        )
    },
  }
}
