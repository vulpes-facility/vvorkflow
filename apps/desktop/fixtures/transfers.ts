// The remote transfer port of the workbench story. The tests advance the
// native queue without file dialogs or access to the host file system.
import type {
  TransferAnswer,
  TransferProgress,
  TransferReport,
  TransferRequest,
  TransferSource,
} from '../src/pages/workbench/model/remote-transfers'

declare global {
  interface Window {
    transfers?: {
      requests: TransferRequest[]
      answers: TransferAnswer[]
      ask: (expired?: boolean) => void
      finish: (report?: Partial<TransferReport>) => void
    }
  }
}

export function sampleTransfers(): TransferSource {
  const requests: TransferRequest[] = []
  const answers: TransferAnswer[] = []
  const jobs: {
    progress: TransferProgress
    resolve: (report: TransferReport) => void
  }[] = []
  const handlers = new Set<() => void>()
  const change = () => {
    for (const handler of handlers) handler()
  }
  let keys = 0
  function finish(report: Partial<TransferReport> = {}) {
    const job = jobs.shift()
    if (!job) throw new Error('There is no transfer.')
    const { files, folders } = job.progress
    job.resolve({
      files,
      folders,
      skipped: 0,
      failed: 0,
      cancelled: false,
      issues: [],
      error: null,
      ...report,
    })
    change()
  }
  function ask(expired = false) {
    const active = jobs[0]!.progress
    active.question = {
      key: String(++keys),
      name: '그림.png',
      suggestion: '그림 (2).png',
      expired,
      reason: expired
        ? 'The finished upload is no longer available. Transfer the file again?'
        : '그림.png is there already.',
    }
    change()
  }
  return {
    watch(changed) {
      window.transfers = { requests, answers, ask, finish }
      handlers.add(changed)
      changed()
      return () => {
        handlers.delete(changed)
      }
    },
    async state() {
      return jobs.length
        ? { ...jobs[0]!.progress, queued: jobs.length - 1 }
        : null
    },
    start(request) {
      requests.push(request)
      return new Promise((resolve) => {
        jobs.push({
          resolve,
          progress: {
            id: String(requests.length),
            direction: request.kind === 'download' ? 'download' : 'upload',
            files: 12,
            folders: 2,
            bytes: '2400000000',
            file: { done: '1200000000', total: '5000000000' },
            name: 'assets/그림.png',
            queued: 0,
            question: null,
          },
        })
        change()
      })
    },
    async cancel(id) {
      if (jobs[0]?.progress.id === id) finish({ cancelled: true })
    },
    async answer(id, key, choice) {
      const job = jobs[0]
      if (!job || job.progress.id !== id || job.progress.question?.key !== key)
        throw new Error('This question is closed.')
      answers.push(choice)
      job.progress.question = null
      if (choice.kind === 'cancel') finish({ cancelled: true })
      else change()
    },
  }
}
