import { z } from 'zod'
import { command, onWindowEvent } from '@/shared/api'
import type { TransferSource } from '../model/remote-transfers'

const total = z.int().nonnegative()
const bytes = z.string().regex(/^\d+$/)
const progress = z.object({
  id: z.string(),
  direction: z.enum(['upload', 'download']),
  files: total,
  folders: total,
  name: z.string(),
  bytes,
  file: z.object({ done: bytes, total: bytes }).nullable(),
  queued: total,
  question: z
    .object({
      key: z.string(),
      name: z.string(),
      suggestion: z.string(),
      reason: z.string(),
      expired: z.boolean(),
    })
    .nullable(),
})
const report = z.object({
  files: total,
  folders: total,
  failed: total,
  skipped: total,
  cancelled: z.boolean(),
  error: z.string().nullable(),
  issues: z.array(
    z.object({
      path: z.string(),
      reason: z.string(),
      skipped: z.boolean(),
    }),
  ),
})

export const remoteTransfers: TransferSource = {
  start: (request) => command('start_transfer', { request }, report.nullable()),
  watch: (changed) =>
    onWindowEvent('explorer-transfer-changed', changed, changed),
  state: () => command('transfer_state', {}, progress.nullable()),
  answer: (id, key, answer) =>
    command('answer_transfer', { id, key, answer }, z.null()).then(() => {}),
  cancel: (id) => command('cancel_transfer', { id }, z.null()).then(() => {}),
}
