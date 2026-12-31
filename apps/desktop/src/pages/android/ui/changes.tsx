import { useQueries } from '@tanstack/react-query'
import { Folder } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { ChangedPath, WorktreeWatch } from '@/shared/api'
import { useActiveEngine } from '@/shared/lib'
import { sameFile, type FileRef } from '../model/drafts'
import { usePorts, type Checkout } from '../model/ports'
import { statusQuery } from '../model/queries'
import { Failure, Note, Row, Section, TopBar } from './controls'

/**
 * The changed files of the worktrees of a workspace, with the marks of the
 * desktop Explorer. A file opens its diff; a folder that git reports as a
 * whole, such as an untracked folder, opens in the files.
 */
export function Changes({
  title,
  trees,
  watch,
  offline,
  back,
  open,
  current,
  openFolder,
}: {
  title: string
  trees: Checkout[]
  watch: WorktreeWatch
  offline: boolean
  back: () => void
  open: (file: FileRef) => void
  current?: FileRef
  openFolder: (tree: Checkout, path: string) => void
}) {
  const ports = usePorts()
  const pc = useActiveEngine()
  const statuses = useQueries({
    queries: trees.map((tree) => ({
      ...statusQuery(ports, pc, watch, tree.worktree),
      enabled: !offline,
    })),
  })
  // The first lists of all the worktrees show together, so that a list does
  // not move the sections below it when it comes. A failure is an answer.
  const [ready, setReady] = useState(false)
  if (!ready && statuses.every((status) => !status.isPending)) setReady(true)
  return (
    <>
      <TopBar title="Changes" detail={title} back={back} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!ready ? (
          <Note>Reading the changes…</Note>
        ) : (
          trees.map((tree, index) => {
            const status = statuses[index]!
            const body = status.error ? (
              <Failure
                error={status.error}
                retry={() => void status.refetch()}
              />
            ) : !status.data ? (
              <Note>Reading the changes…</Note>
            ) : (
              changeRows(status.data, tree, open, openFolder, current)
            )
            return trees.length > 1 ? (
              <Section
                key={tree.worktree}
                title={[tree.name, tree.branch].filter(Boolean).join(' · ')}
              >
                {body}
              </Section>
            ) : (
              <div key={tree.worktree}>{body}</div>
            )
          })
        )}
      </div>
    </>
  )
}

function changeRows(
  changes: ChangedPath[],
  tree: Checkout,
  open: (file: FileRef) => void,
  openFolder: (tree: Checkout, path: string) => void,
  current?: FileRef,
): ReactNode {
  const shown = changes
    .filter((change) => change.status !== 'ignored')
    .sort((a, b) => a.path.localeCompare(b.path))
  if (shown.length === 0) return <Note>No changes.</Note>
  return shown.map(({ path, status }) => {
    const folder = path.endsWith('/')
    const names = path.replace(/\/$/, '').split('/')
    return (
      <Row
        key={path}
        current={
          !!current && sameFile(current, { worktree: tree.worktree, path })
        }
        icon={folder ? Folder : { file: names.at(-1)! }}
        title={names.at(-1)!}
        detail={names.slice(0, -1).join('/') || undefined}
        status={status}
        folder={folder}
        action={() =>
          folder
            ? openFolder(tree, names.join('/'))
            : open({ worktree: tree.worktree, path })
        }
      />
    )
  })
}
