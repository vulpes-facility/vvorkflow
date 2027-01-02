import {
  useState,
  useEffect,
  useLayoutEffect,
  useContext,
  useRef,
  lazy,
  Suspense,
} from 'react'
import type { DockviewPanelApi } from 'dockview-react'
import { useQuery, useMutation } from '@tanstack/react-query'
import { FileX } from 'lucide-react'
import { Button, EmptyState } from '@/shared/ui'
import { useActiveEngine } from '@/shared/lib'
import { isOffice } from '../../model/documents'
import { ChangesContext } from '../../model/changes'
import { documentQuery, type FileSource } from '../../model/files'
import { engineKeys, readsAgain } from '../../model/query-keys'
import type { ViewerSnapshot } from '../../model/workspace-tabs'

const PdfReader = lazy(() => import('./pdf-reader'))
const OfficeReader = lazy(() => import('./office-reader'))
const waiting = (
  <p
    role="status"
    data-await-editor
    className="p-4 text-ui text-muted-foreground"
  >
    Opening document…
  </p>
)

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
  // A sheet and a printed page use different coordinates. Keep the
  // conversion's position only for the lifetime of this tab.
  const [print, setPrint] = useState<ViewerSnapshot>()
  const workbook = /\.xlsx?$/i.test(path)
  const changes = useContext(ChangesContext)
  const engine = useActiveEngine()
  // Conversion is a user action. A watch, restore or query refetch must
  // never run an external program or reuse PDF bytes as the original.
  const conversion = useMutation({
    mutationFn: async () => {
      if (!office || !source.convertOffice)
        throw new Error('Conversion is unavailable.')
      await changes?.watch(worktree)
      return source.convertOffice(worktree, path)
    },
    gcTime: 0,
    retry: false,
  })
  const { reset, isIdle } = conversion
  useEffect(() => {
    if (isIdle) return
    const key = engineKeys.document(engine, source.id, worktree, path)
    return changes?.subscribe((change) => {
      if (readsAgain(engine, change, key)) reset()
    })
  }, [isIdle, reset, changes, engine, source.id, worktree, path])

  const trigger = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const button = trigger.current
    if (!button) return
    trigger.current = null
    // Hand focus to the replacement after the old reader goes away.
    if (
      document.activeElement === button ||
      document.activeElement === document.body
    )
      onPreview(button)
  }, [onPreview, isIdle, conversion.isPending])

  if (!visible && !isIdle) return null
  const props = { panel, initial }
  const original = (
    <Snapshot
      visible={visible}
      {...props}
      source={source}
      path={path}
      worktree={worktree}
      onPreview={onPreview}
    />
  )
  if (!office) return original
  if (conversion.isPending) return waiting
  return (
    <div
      hidden={!visible}
      className="flex h-full min-w-0 flex-col bg-editor text-ui text-foreground"
    >
      <div className="min-h-0 flex-1">
        {isIdle ? (
          original
        ) : conversion.data ? (
          <Suspense fallback={waiting}>
            <PdfReader
              panel={panel}
              initial={workbook ? print : initial}
              onPosition={workbook ? setPrint : undefined}
              data={conversion.data}
            />
          </Suspense>
        ) : (
          <EmptyState
            icon={FileX}
            title={conversion.error?.message ?? 'Conversion failed.'}
          />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-hairline px-3 py-1 text-xs text-muted-foreground">
        <span className="mr-auto">
          {isIdle
            ? 'Read-only preview. Some formatting or objects may be missing.'
            : 'LibreOffice conversion'}
        </span>
        {source.convertOffice && (
          <Button
            variant="ghost"
            size="sm"
            onClick={(event) => {
              trigger.current = event.currentTarget
              if (isIdle) conversion.mutate()
              else reset()
            }}
          >
            {isIdle ? 'Preview with LibreOffice' : 'Use built-in preview'}
          </Button>
        )}
      </div>
    </div>
  )
}

/** The snapshot lives only while the original view is open. */
function Snapshot({
  visible,
  source,
  worktree,
  path,
  onPreview,
  ...reader
}: Parameters<typeof DocumentFile>[0] & { visible: boolean }) {
  const engine = useActiveEngine()
  const changes = useContext(ChangesContext)
  const file = useQuery({
    ...documentQuery(engine, source, changes, worktree, path),
    enabled: visible,
  })
  if (!visible) return null
  if (file.error)
    return (
      <EmptyState icon={FileX} title={file.error.message}>
        <Button
          variant="outline"
          onClick={(event) => {
            onPreview(event.currentTarget)
            void file.refetch()
          }}
        >
          Try again
        </Button>
      </EmptyState>
    )
  if (!file.data) return waiting
  return (
    <Suspense fallback={waiting}>
      {isOffice(path) ? (
        <OfficeReader {...reader} path={path} data={file.data} />
      ) : (
        <PdfReader {...reader} data={file.data} />
      )}
    </Suspense>
  )
}
