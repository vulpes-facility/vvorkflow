import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createContext, useEffect, useState, useMemo } from 'react'
import { errorText } from '@/shared/lib'
import {
  pagerQuery,
  pagerRooms,
  pagerAgents,
  type PagerState,
  type MailSource,
  type MailHistoryTarget,
} from '../../model/mail'
import { engineKeys } from '../../model/query-keys'

export const PagerContext = createContext<PagerState | undefined>(undefined)

/** One subscription and target for the navigation and the panel of this window. */
export function usePager(
  source: MailSource | undefined,
  engine: string,
  engineName: string,
  workspace: string | undefined,
  navigation: boolean,
  open: boolean,
): PagerState {
  const scope = JSON.stringify([engine, workspace])
  const [previous, setPrevious] = useState(scope)
  const [visible, setVisible] = useState(false)
  const enabled = !!workspace && (navigation || visible)
  const [target, select] = useState<MailHistoryTarget>()
  const [filter, setFilter] = useState('')

  if (scope !== previous) {
    setPrevious(scope)
    select(undefined)
    setFilter('')
  }
  const client = useQueryClient()
  const live = useQuery({ ...pagerQuery(engine, workspace, source), enabled })
  useEffect(() => {
    if (enabled)
      return source?.subscribe(
        () =>
          void client.invalidateQueries({
            queryKey: engineKeys.pager(engine, workspace),
          }),
      )
  }, [client, source, engine, workspace, enabled])
  const read = live.data
  const problem = live.error ? errorText(live.error) : ''
  // Each read of the live state reads the shown records again.
  const revision = live.dataUpdatedAt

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
    retry: () => void live.refetch(),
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
