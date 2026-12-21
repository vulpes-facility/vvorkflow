import { z } from 'zod'
import { saveWorkspaceState } from '@/shared/api'
import { errorText } from '@/shared/lib'

const draft = z.object({
  worktree: z.string(),
  path: z.string(),
  text: z.string(),
  version: z.string(),
})
const state = z.object({ android: z.literal(1), drafts: draft.array() })
export type Draft = z.infer<typeof draft>
export type FileRef = Pick<Draft, 'path' | 'worktree'>

export function sameFile(a: FileRef, b: FileRef) {
  return a.worktree === b.worktree && a.path === b.path
}

/** Write only to the app's private workspace backup. A slow write must never
 * overwrite edits made while the device was saving the previous snapshot. */
export class DraftBook {
  private drafts: Draft[]
  private pending?: Promise<void>
  private dirty = false
  private timer?: ReturnType<typeof setTimeout>
  private error?: string
  private listeners = new Set<() => void>()

  constructor(key: string, saved: unknown, save = saveWorkspaceState) {
    this.key = key
    this.save = save
    this.drafts = saved == null ? [] : state.parse(saved).drafts
  }
  private readonly key: string
  private readonly save: typeof saveWorkspaceState
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  snapshot = () => this.drafts
  failure = () => this.error

  update(file: FileRef, edit?: Pick<Draft, 'version' | 'text'>) {
    this.drafts = this.drafts.filter((d) => !sameFile(file, d))
    if (edit) this.drafts.push({ ...file, ...edit })
    this.dirty = true
    this.notify()
    if (!this.timer && !this.pending)
      this.timer = setTimeout(() => void this.flush().catch(() => {}), 400)
  }
  /** A save can finish after another edit. Keep that edit against the
   * version that was actually written to the PC. */
  saved(file: FileRef, saved: Pick<Draft, 'version' | 'text'>) {
    const current = this.drafts.find((draft) => sameFile(draft, file))
    this.update(
      file,
      current && current.text !== saved.text
        ? { version: saved.version, text: current.text }
        : undefined,
    )
  }

  private notify() {
    for (const listener of this.listeners) listener()
  }
  flush = (): Promise<void> => {
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.pending) return this.pending
    if (!this.dirty) return Promise.resolve()
    this.pending = Promise.resolve().then(async () => {
      try {
        while (this.dirty) {
          this.dirty = false
          await this.save(this.key, { android: 1, drafts: this.drafts })
        }
        this.error = undefined
      } catch (e) {
        this.dirty = true
        this.error = errorText(e)
        throw e
      } finally {
        this.pending = undefined
        this.notify()
      }
    })
    return this.pending
  }
}
