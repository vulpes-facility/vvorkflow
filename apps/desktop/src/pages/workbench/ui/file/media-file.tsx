import { useQuery } from '@tanstack/react-query'
import type { DockviewPanelApi } from 'dockview-react'
import { FileX } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button, EmptyState } from '@/shared/ui'
import { mediaQuery, type TabFile } from '../../model/files'
import type { MediaKind } from '../../model/media'
import { MediaViewer } from '../media-viewer/media-viewer'
import { absoluteName, useActiveEngine } from '@/shared/lib'

interface MediaFileProps {
  /** The file, which makes its URLs. */
  file: TabFile & Required<Pick<TabFile, 'mediaUrl'>>
  /** The path of the file, relative to its worktree, or its full path. */
  path: string
  kind: MediaKind
  panel: DockviewPanelApi
  /** The keys of macOS for the zoom of an image. */
  mac: boolean
}

/**
 * An image, a video, or a sound of a worktree in a panel of the editor
 * area. The URL names one state of the file, and a new URL comes when the
 * window gets the focus or the tab shows again and the file changed, and for
 * an image also with the watch of its worktree (`docs/architecture.md`,
 * "Files", "Ranges", rule 3).
 */
export function MediaFile({ file, path, kind, panel, mac }: MediaFileProps) {
  const name = absoluteName(path)
  const url = useQuery(mediaQuery(useActiveEngine(), file))
  const { refetch } = url
  const [active, setActive] = useState(panel.isVisible)
  useEffect(() => {
    const visibility = panel.onDidVisibilityChange(({ isVisible }) => {
      setActive(isVisible)
      if (isVisible) void refetch()
    })
    return () => visibility.dispose()
  }, [panel, refetch])

  if (url.data === undefined && url.error)
    return (
      <div className="flex h-full items-center justify-center bg-editor">
        <EmptyState icon={FileX} title={url.error.message}>
          <Button variant="outline" onClick={() => void refetch()}>
            Try again
          </Button>
        </EmptyState>
      </div>
    )
  if (url.data === undefined) return <div className="h-full bg-editor" />
  return (
    <MediaViewer
      kind={kind}
      src={url.data}
      name={name}
      active={active}
      mac={mac}
    />
  )
}
