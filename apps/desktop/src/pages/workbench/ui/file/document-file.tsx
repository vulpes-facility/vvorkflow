import { useState, useEffect, lazy, Suspense } from 'react'
import type { DockviewPanelApi } from 'dockview-react'
import { useQuery } from '@tanstack/react-query'
import { FileX } from 'lucide-react'
import { Button, EmptyState } from '@/shared/ui'
import type { FileSource } from '../../model/files'
import type { ViewerSnapshot } from '../../model/workspace-tabs'

const Reader = lazy(() => import('./pdf-reader'))
export function DocumentFile({
  source,
  worktree,
  path,
  panel,
  initial,
}: {
  source: FileSource
  worktree: string
  path: string
  panel: DockviewPanelApi
  initial?: ViewerSnapshot
}) {
  const [visible, setVisible] = useState(panel.isVisible)
  useEffect(() => {
    const subscription = panel.onDidVisibilityChange(({ isVisible }) =>
      setVisible(isVisible),
    )
    return () => subscription.dispose()
  }, [panel])
  const document = useQuery({
    queryKey: ['document', source.id, worktree, path],
    queryFn: async () => {
      if (!source.document)
        throw new Error('Document previews are unavailable.')
      return source.document(worktree, path)
    },
    enabled: visible,
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
  })
  if (!visible) return null
  const waiting = (
    <p role="status" className="p-4 text-ui text-muted-foreground">
      Opening document…
    </p>
  )
  if (document.error)
    return (
      <EmptyState icon={FileX} title={document.error.message}>
        <Button variant="outline" onClick={() => void document.refetch()}>
          Try again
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
