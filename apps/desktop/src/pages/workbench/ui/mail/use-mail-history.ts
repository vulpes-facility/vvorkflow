import { useEffect, useState } from 'react'
import type {
  MailHistoryTarget,
  MailRecord,
  MailSource,
} from '../../model/mail'

interface Pages {
  /** The ledger or room log that the pages are of. */
  key: string
  records: MailRecord[]
  next: string | null
  /** The number of pages that the view shows. */
  count: number
  problem: string
}

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

/**
 * The records of one agent or room, newest first. A change of the history
 * reads the same number of pages again, so that the list keeps its length;
 * only "Show older" adds a page.
 */
export function useMailHistory(
  source: MailSource,
  target: MailHistoryTarget | undefined,
  revision: number,
) {
  // A new object for the same target reads nothing again.
  const kind = target?.kind
  const id = target?.id
  const key = kind && id ? `${kind}:${id}` : ''
  const [pages, setPages] = useState<Pages>()
  const shown = pages?.key === key ? pages : undefined
  const count = shown?.count ?? 1

  useEffect(() => {
    if (!kind || !id) return
    const target = { kind, id }
    let closed = false
    // The pages read so far stay when a later page fails.
    const read: { records: MailRecord[]; next: string | null } = {
      records: [],
      next: null,
    }
    const readPages = async () => {
      for (let page = 0; page < count; page++) {
        const result = await source.history({
          target,
          cursor: read.next ?? undefined,
        })
        read.records = [...read.records, ...result.records]
        read.next = result.nextCursor ?? null
        if (!read.next) break
      }
    }
    const show = (problem: string) => {
      if (!closed)
        setPages({
          key,
          records: read.records,
          next: read.next,
          count,
          problem,
        })
    }
    void readPages().then(
      () => show(''),
      (error: unknown) => show(messageOf(error)),
    )
    return () => {
      closed = true
    }
  }, [source, kind, id, key, revision, count])

  return {
    records: shown?.records,
    problem: shown?.problem ?? '',
    /** Reads one more page, older than the last record. */
    older: shown?.next
      ? () => setPages({ ...shown, count: shown.count + 1 })
      : undefined,
  }
}
