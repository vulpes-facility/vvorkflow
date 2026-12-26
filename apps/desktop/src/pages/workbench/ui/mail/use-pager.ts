import { createContext, useEffect, useState, useMemo } from 'react'
import { errorText } from '@/shared/lib'
import {
  pagerRooms,
  pagerAgents,
  type MailHistory,
  type MailSnapshot,
  type MailSource,
  type MailHistoryTarget,
} from '../../model/mail'

interface Read {
  snapshot: MailSnapshot
  index?: MailHistory
  unavailable: string
}

export const PagerContext = createContext<
  ReturnType<typeof usePager> | undefined
>(undefined)

/** One subscription and target for the navigation and the panel of this window. */
export function usePager(
  source: MailSource | undefined,
  engine: string,
  engineName: string,
  workspace: string | undefined,
  navigation: boolean,
  open: boolean,
) {
  const scope = JSON.stringify([engine, workspace])
  const [previous, setPrevious] = useState(scope)
  const [visible, setVisible] = useState(false)
  const enabled = !!workspace && (navigation || visible)
  const [target, select] = useState<MailHistoryTarget>()
  const [filter, setFilter] = useState('')
  const [read, setRead] = useState<Read>()
  const [problem, report] = useState('')
  const [retry, refresh] = useState(0)
  // Each read of the live state reads the shown records again.
  const [revision, setRevision] = useState(0)

  if (scope !== previous) {
    setPrevious(scope)
    setRead(undefined)
    report('')
    select(undefined)
    setFilter('')
  }
  useEffect(() => {
    if (!enabled || !source) return
    const mail = source
    let closed = false
    let reading = false
    let dirty = false
    // A change may arrive before a slow first response. Read once more
    // after it resolves instead of racing two snapshots.
    async function load() {
      if (reading) {
        dirty = true
        return
      }
      reading = true
      do {
        dirty = false
        try {
          const [snapshot, index] = await Promise.all([
            mail.read(),
            mail.history({}).then(
              (index) => ({ index, unavailable: '' }),
              (error: unknown) => ({
                index: undefined,
                unavailable: errorText(error),
              }),
            ),
          ])
          if (!closed) {
            setRead({ snapshot, ...index })
            setRevision((value) => value + 1)
            report('')
          }
        } catch (error) {
          if (!closed) report(errorText(error))
        }
      } while (dirty && !closed)
      reading = false
    }
    const stop = source.subscribe(() => void load())
    void load()
    return () => {
      closed = true
      stop()
    }
  }, [source, scope, enabled, retry])

  const rooms = useMemo(
    () => (read ? pagerRooms(read.snapshot, read.index) : []),
    [read],
  )
  const agents = useMemo(
    () => (read ? pagerAgents(read.snapshot, read.index) : []),
    [read],
  )
  const room =
    target?.kind === 'room'
      ? rooms.find((item) => item.id === target.id)
      : undefined
  const agent =
    target?.kind === 'agent'
      ? agents.find((item) => item.id === target.id)
      : undefined
  // Only a complete index can establish that a target no longer exists.
  if (target && (!open || (read?.index && !room && !agent))) select(undefined)
  return {
    scope,
    source,
    engineName,
    workspace,
    current: read?.snapshot.machine || engineName,
    read,
    problem,
    retry: () => refresh(retry + 1),
    revision,
    rooms,
    agents,
    target,
    room,
    agent,
    select,
    filter,
    setFilter,
    visible,
    setVisible,
  }
}
