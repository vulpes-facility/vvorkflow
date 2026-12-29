import { describe, expect, it } from 'vitest'
import { NoticeHistory } from '../src/pages/workbench/model/notices'
import {
  dropHint,
  type DropContext,
} from '../src/pages/workbench/model/os-drop'
import {
  transferAccess,
  transferResult,
  progressText,
  watchTransfers,
  type TransferReport,
} from '../src/pages/workbench/model/remote-transfers'

const request = {
  kind: 'uploadFolder' as const,
  destination: { worktree: 'repo', path: 'assets' },
}
const report: TransferReport = {
  files: 2,
  folders: 1,
  failed: 0,
  skipped: 0,
  issues: [],
  cancelled: false,
  error: null,
}

describe('remote Explorer transfers', () => {
  it('requires a current greeting and the grant for the direction', () => {
    expect(transferAccess(22, null)).toEqual({
      uploadReason: undefined,
      downloadReason: undefined,
    })
    expect(transferAccess(22).uploadReason).toMatch(/connect/)
    expect(transferAccess(21, null).downloadReason).toMatch(/Update/)
    expect(transferAccess(21, ['files.write']).uploadReason).toMatch(/Update/)
    expect(transferAccess(22, ['files.read']).downloadReason).toBeUndefined()
    expect(transferAccess(22, ['files.read']).uploadReason).toMatch(
      /permission to change/,
    )
    expect(transferAccess(22, ['files.write']).downloadReason).toMatch(
      /permission to read/,
    )
    expect(transferAccess(22, ['files.write']).uploadReason).toBeUndefined()
  })
  it('highlights only writable remote rows and keeps the local behavior', () => {
    const context: DropContext = {
      local: false,
      worktrees: ['repo'],
      platform: 'linux',
      workspace: true,
      upload: true,
    }
    const zone = {
      kind: 'explorer' as const,
      folder: { worktree: 'repo', path: 'apps/desktop' },
    }
    expect(dropHint(zone, context)).toBe('Upload into desktop')
    expect(dropHint(zone, { ...context, local: true })).toBe(
      'Copy into desktop',
    )
    expect(dropHint(zone, { ...context, upload: false })).toBeUndefined()
    for (const kind of ['explorer', 'terminal', 'editor'] as const)
      expect(dropHint({ kind }, context)).toBeUndefined()
  })
  it('preserves integer byte counts beyond the number precision limit', () => {
    const label = progressText({
      id: '1',
      direction: 'download',
      files: 1,
      folders: 0,
      bytes: '9007199254740993',
      name: '그림/파일.png',
      queued: 2,
      question: null,
    })
    expect(label).toContain(9007199254740993n.toLocaleString())
    expect(label).toContain('2 waiting')
    expect(label).toContain('그림/파일.png')
  })
  it('lists all relative paths and reasons independently of a live notice', () => {
    const history = new NoticeHistory()
    const issues = Array.from({ length: 150 }, (_, n) => ({
      path: 'assets/' + n,
      reason: n ? 'Link' : 'Access denied',
      skipped: !!n,
    }))
    const notice = transferResult(request, {
      ...report,
      issues,
      failed: 1,
      skipped: 149,
    })
    expect(notice.message).toContain(
      '2 files and 1 folder saved. 149 skipped. 1 failed.',
    )
    expect(notice.tone).toBe('error')
    history.add({ ...notice, dismiss: () => {} })
    const [result] = history.read()
    expect(result).not.toHaveProperty('dismiss')
    expect(result?.details).toHaveLength(150)
    expect(result?.details?.[0]).toContain('assets/0 — Access denied')
    expect(result?.details?.[149]).toContain('assets/149 — Link')
  })
  it('distinguishes cancellation, a lost connection and completed transfers', () => {
    const cancel = transferResult(request, { ...report, cancelled: true })
    expect(cancel.message).toContain('Completed items were kept.')
    expect(cancel.tone).toBe('info')
    const lost = transferResult(
      { kind: 'download', entries: [] },
      { ...report, error: 'The connection closed.' },
    )
    expect(lost.message).toContain('Download stopped.')
    expect(lost.message).toContain('The connection closed.')
    expect(lost.tone).toBe('error')
    expect(transferResult(request, report).tone).toBe('info')
  })
})

it('coalesces status changes during a read and ignores the last answer after close', async () => {
  let signal = () => {}
  let closed = false
  const calls: {
    resolve: (value: null) => void
    reject: (reason: unknown) => void
  }[] = []
  const received: unknown[] = []
  const stop = watchTransfers(
    {
      watch(listener) {
        signal = listener
        listener()
        return () => {
          closed = true
        }
      },
      state() {
        return new Promise<null>((resolve, reject) =>
          calls.push({ resolve, reject }),
        )
      },
    },
    (next) => received.push(next),
    (failure) => received.push(failure),
  )
  signal()
  signal()
  expect(calls).toHaveLength(1)
  calls[0]!.reject('temporary failure')
  await Promise.resolve()
  expect(calls).toHaveLength(2)
  expect(received).toEqual(['temporary failure'])
  calls[1]!.resolve(null)
  await Promise.resolve()
  expect(received).toEqual(['temporary failure', null])
  signal()
  stop()
  expect(closed).toBe(true)
  calls[2]!.resolve(null)
  await Promise.resolve()
  expect(received).toHaveLength(2)
})
