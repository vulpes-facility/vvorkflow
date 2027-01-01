import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createContext, useEffect, useState, useMemo } from 'react'
import { engineId, errorText } from '@/shared/lib'
import {
  pagerQuery,
  pagerEnginesQuery,
  pagerRooms,
  pagerAgents,
  type PagerState,
  type MailHistoryTarget,
} from '../../model/mail'
import { baseKeys, engineKeys } from '../../model/query-keys'
import type { AgentPort } from '../ports'

export const PagerContext = createContext<PagerState | undefined>(undefined)

/** One subscription and target for the navigation and the panel of this window. */
export function usePager(
  { mail, pager }: AgentPort,
  nameOfEngine: (id: string | null) => string,
  workspace: string | undefined,
  navigation: boolean,
  open: boolean,
): PagerState {
  const [visible, setVisible] = useState(false)
  const enabled = !!workspace && (navigation || visible)
  const client = useQueryClient()
  const [picked, pick] = useState<{ workspace?: string; id: string }>()
  // A hidden panel can still have a selected remote and an open dialog.
  const listening = enabled || !!picked
  const eligible = useQuery({
    ...pagerEnginesQuery(pager),
    enabled: !!pager && listening,
  })
  useEffect(() => {
    if (listening)
      return pager?.subscribe(() => {
        void client.invalidateQueries({ queryKey: baseKeys.pagerEngines })
      })
  }, [client, pager, listening])
  const engines = eligible.isError ? [] : (eligible.data ?? [])
  const id =
    picked && picked.workspace === workspace && engines.includes(picked.id)
      ? picked.id
      : null
  if (picked && id === null) pick(undefined)
  const engine = engineId(id)
  const engineName = nameOfEngine(id)
  const source = useMemo(
    () => (pager ? pager.source(id) : mail),
    [pager, id, mail],
  )
  const scope = JSON.stringify([engine, workspace])
  const [previous, setPrevious] = useState(scope)
  const [target, select] = useState<MailHistoryTarget>()
  const [filter, setFilter] = useState('')

  if (scope !== previous) {
    setPrevious(scope)
    select(undefined)
    setFilter('')
  }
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
  const read = live.isError ? undefined : live.data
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
    engine: id,
    engines: engines.map((id) => ({ id, name: nameOfEngine(id) })),
    choose: (id) => pick(id ? { workspace, id } : undefined),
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
