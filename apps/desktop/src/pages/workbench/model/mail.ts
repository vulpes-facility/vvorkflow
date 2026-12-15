import type { readMail } from '@/shared/api'

export type MailSnapshot = Awaited<ReturnType<typeof readMail>>
export type MailRun = MailSnapshot['runs'][number]
export type MailMessage = MailSnapshot['messages'][number]

export interface MailSource {
  read: typeof readMail
  subscribe: (changed: () => void) => () => void
}
