import { useState, useEffect, useContext, lazy, Suspense } from 'react'
import type { DockviewPanelApi } from 'dockview-react'
import { useQuery } from '@tanstack/react-query'
import { FileX, FileText } from 'lucide-react'
import { Button, EmptyState } from '@/shared/ui'
import { useActiveEngine } from '@/shared/lib'
import { isOffice } from '../../model/documents'
import { ChangesContext } from '../../model/changes'
import { documentQuery, type FileSource } from '../../model/files'
import { engineKeys, readsAgain } from '../../model/query-keys'
import type { ViewerSnapshot } from '../../model/workspace-tabs'

const Reader = lazy(() => import('./pdf-reader'))
export function DocumentFile({
  source,
  worktree,
  path,
  panel,
  initial,
  onPreview,
}: {
  source: FileSource
  worktree: string
  path: string
  panel: DockviewPanelApi
  initial?: ViewerSnapshot
  onPreview: (trigger: HTMLElement) => void
}) {
  const [visible, setVisible] = useState(panel.isVisible)
  useEffect(() => {
    const subscription = panel.onDidVisibilityChange(({ isVisible }) =>
      setVisible(isVisible),
    )
    return () => subscription.dispose()
  }, [panel])
  const office = isOffice(path)
  const changes = useContext(ChangesContext)
  const engine = useActiveEngine()
  const [changed, setChanged] = useState(false)
  const { id } = source
  useEffect(() => {
    if (!office) return
    const key = engineKeys.document(engine, id, worktree, path)
    return changes?.subscribe((change) => {
      if (readsAgain(engine, change, key)) setChanged(true)
    })
  }, [office, changes, engine, id, worktree, path])

  // Workspace restore and watch events must never launch an external app.
  const document = useQuery({
    ...documentQuery(engine, source, changes, worktree, path),
    enabled: visible && !office,
  })
  if (!visible) return null
  const waiting = (
    <p role="status" className="p-4 text-ui text-muted-foreground">
      Opening document…
    </p>
  )
  const preview = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (document.isFetching) return
    onPreview(event.currentTarget)
    setChanged(false)
    void document.refetch()
  }
  if (office && document.isFetching) return waiting
  if (document.error)
    return (
      <EmptyState icon={FileX} title={document.error.message}>
        <Button variant="outline" onClick={preview}>
          Try again
        </Button>
      </EmptyState>
    )
  if (office && (!document.data || changed))
    return (
      <EmptyState
        icon={FileText}
        title={changed ? 'The document changed' : 'Read-only document'}
      >
        <p>LibreOffice will convert a temporary copy on this computer.</p>
        <Button variant="outline" onClick={preview}>
          Preview with LibreOffice
        </Button>
      </EmptyState>
    )
  if (!document.data) return waiting
  return (
    <Suspense fallback={waiting}>
      <Reader
        key={document.dataUpdatedAt}
        data={document.data}
        panel={panel}
        initial={initial}
      />
    </Suspense>
  )
}
