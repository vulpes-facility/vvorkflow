import { counted, errorText } from '@/shared/lib'
import type { Notice } from './notices'

/** A path relative to an open remote worktree. Local paths never go into a request. */
export interface RemoteEntry {
  worktree: string
  path: string
}

export type TransferRequest =
  | { kind: 'download'; entries: RemoteEntry[]; singleFile: boolean }
  | { kind: 'uploadFiles' | 'uploadFolder'; destination: RemoteEntry }
  | { kind: 'drop'; destination: RemoteEntry; token: string }

export type TransferAnswer =
  { kind: 'rename'; name: string } | { kind: 'retry' | 'skip' | 'cancel' }

export interface TransferQuestion {
  key: string
  name: string
  suggestion: string
  reason: string
  expired: boolean
}

export interface TransferProgress {
  id: string
  direction: 'download' | 'upload'
  files: number
  folders: number
  bytes: string
  file: { done: string; total: string } | null
  name: string
  queued: number
  question: TransferQuestion | null
}

export interface TransferReport {
  files: number
  folders: number
  skipped: number
  failed: number
  issues: { path: string; reason: string; skipped: boolean }[]
  cancelled: boolean
  error: string | null
}

export interface TransferSource {
  /** A dismissed native picker has no job and no report. */
  start(request: TransferRequest): Promise<TransferReport | null>
  /** Subscribe to the current job and its questions. Read again on registration. */
  watch(changed: () => void): () => void
  state(): Promise<TransferProgress | null>
  answer(id: string, key: string, answer: TransferAnswer): Promise<void>
  cancel(id: string): Promise<void>
}

export interface RemoteTransfers {
  uploadReason?: string
  downloadReason?: string
  run(request: TransferRequest): void
}

/** Null is an unrestricted connection. Undefined has no current greeting. */
export function transferAccess(
  protocol?: number,
  permissions?: readonly string[] | null,
) {
  const unavailable =
    protocol !== undefined && protocol < 22
      ? 'Update the remote engine to transfer files.'
      : permissions === undefined || !protocol
        ? 'Wait for the remote engine to connect.'
        : undefined
  return {
    uploadReason:
      unavailable ??
      (permissions && !permissions.includes('files.write')
        ? 'Uploads need permission to change files on this engine.'
        : undefined),
    downloadReason:
      unavailable ??
      (permissions && !permissions.includes('files.read')
        ? 'Downloads need permission to read files on this engine.'
        : undefined),
  }
}

export function transferResult(
  request: TransferRequest,
  report: TransferReport,
): Notice {
  const action = request.kind === 'download' ? 'Download' : 'Upload'
  const state = report.cancelled
    ? 'cancelled'
    : report.error
      ? 'stopped'
      : 'finished'
  const counts = [
    counted(report.files, 'file'),
    counted(report.folders, 'folder'),
  ]
  const saved = counts.join(' and ') + ' saved.'
  const message = [
    `${action} ${state}. ${saved}`,
    report.skipped ? `${report.skipped} skipped.` : '',
    report.failed ? `${report.failed} failed.` : '',
    report.error,
    (report.cancelled || report.error) && (report.files || report.folders)
      ? 'Completed items were kept.'
      : '',
  ]
    .filter(Boolean)
    .join(' ')
  return {
    source: 'Files',
    level: 'action',
    message,
    tone: report.failed || report.error ? 'error' : 'info',
    details: report.issues.map(
      ({ path, reason, skipped }) =>
        `${skipped ? 'Skipped' : 'Failed'} · ${path} — ${errorText(reason)}`,
    ),
  }
}

const units = ['B', 'kB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB']

/** Keep the exact byte count through rounding, including values above 2^53. */
export function transferSize(bytes: string) {
  const amount = BigInt(bytes)
  if (amount < 1000n) return `${amount} B`
  let index = 1
  let unit = 1000n
  // Switch units when rounding to one decimal would give 1000.0.
  while (index < units.length - 1 && amount >= unit * 1000n - unit / 20n) {
    unit *= 1000n
    index++
  }
  const tenths = (amount * 10n + unit / 2n) / unit
  return `${tenths / 10n}.${tenths % 10n} ${units[index]}`
}

export function progressText(progress: TransferProgress) {
  const { files, folders, bytes, file, queued, name } = progress
  const parts = [
    progress.direction === 'download' ? 'Downloading' : 'Uploading',
  ]
  if (file)
    parts.push(`${transferSize(file.done)} of ${transferSize(file.total)}`)
  parts.push(counted(files, 'file'), counted(folders, 'folder'))
  if (!file) parts.push(transferSize(bytes))
  else if (bytes !== file.done) parts.push(`${transferSize(bytes)} total`)
  if (queued) parts.push(`${queued} waiting`)
  if (name) parts.push(name)
  return parts.join(' · ')
}

/** Native events announce changes. A read already in flight cannot
 * hide a later change or publish an old state after the window closes. */
export function watchTransfers(
  port: Pick<TransferSource, 'watch' | 'state'>,
  receive: (current: TransferProgress | null) => void,
  failure: (reason: unknown) => void,
) {
  let ended = false
  let reading = false
  let pending = false
  async function refresh() {
    pending = true
    if (reading) return
    reading = true
    try {
      while (pending && !ended) {
        pending = false
        try {
          const next = await port.state()
          if (!ended) receive(next)
        } catch (error) {
          if (!ended) failure(error)
        }
      }
    } finally {
      reading = false
    }
  }
  const stop = port.watch(() => void refresh())
  return () => {
    ended = true
    stop()
  }
}
