import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { typeScriptFile } from './editor'
import { terminals } from './terminals'

const path = '/home/alex/projects/atlas-api'
export const phoneSession = terminals[1]
export const phoneTerminal = {
  ...phoneSession,
  columns: 48,
  rows: 32,
  folder: path,
  workspace: path,
}

export function phoneIPC(saved: boolean, readOnly: boolean) {
  let text = typeScriptFile.text
  let version = 1
  let pcs = saved
    ? [
        { id: 'studio', name: 'Studio Mac', address: '100.64.0.2:7879' },
        { id: 'desktop', name: 'Windows desktop', address: '100.64.0.3:7879' },
      ]
    : []
  // Studio Mac has unsaved drafts in the local backups.
  const drafts: Record<string, number> = { studio: 3 }
  mockIPC((command, args) => {
    if (command === 'pc_list') return pcs
    if (command === 'pc_drafts') return drafts[(args as { id: string }).id] ?? 0
    if (command === 'pc_forget') {
      const { id } = args as { id: string }
      delete drafts[id]
      pcs = pcs.filter((pc) => pc.id !== id)
      return null
    }
    if (command === 'pc_connect' || command === 'pc_resume')
      return {
        protocol: 12,
        root: '/home/alex/projects',
        permissions: readOnly
          ? ['files.read']
          : ['files.read', 'files.write', 'terminal'],
      }
    if (command === 'pc_pair')
      throw new Error('Pair with a PC in the Android app.')
    if (command !== 'request') return
    const { request } = args as {
      request: { method: string; params: { text?: string; path?: string } }
    }
    switch (request.method) {
      case 'workspace.recent':
        return [{ key: path, name: 'atlas-api', file: null }]
      case 'project.list':
        return ['atlas-api', 'atlas-web', 'client-android'].map((name) => ({
          path: '/home/alex/projects/' + name,
          name,
          git: true,
        }))
      case 'workspace.open':
        return {
          key: path,
          name: 'atlas-api',
          projects: [path],
          settings: {},
          file: null,
        }
      case 'folder.open':
        return {
          git: true,
          name: 'atlas-api',
          worktrees: [{ path, branch: 'develop', current: true }],
        }
      case 'directory.list':
        return request.params.path
          ? [
              { kind: 'file', name: 'job-queue.ts' },
              { kind: 'file', name: 'worker.ts' },
            ]
          : [
              ...['docs', 'src', 'tests'].map((name) => ({
                kind: 'folder',
                name,
              })),
              ...[
                '.editorconfig',
                '.gitignore',
                'LICENSE',
                'package.json',
                'README.md',
                'tsconfig.json',
              ].map((name) => ({ kind: 'file', name })),
            ]
      case 'file.read':
        return { text, version: String(version) }
      case 'file.write':
        text = request.params.text ?? text
        return { version: String(++version) }
      case 'session.list':
        return [phoneTerminal]
      default:
        return {}
    }
  })
  return clearMocks
}
