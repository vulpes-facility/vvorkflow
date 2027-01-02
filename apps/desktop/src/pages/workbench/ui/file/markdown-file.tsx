import { MarkdownPreview, pathOfUrl, useMarkdown } from '@/shared/markdown'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { FileX } from 'lucide-react'
import { TabActions } from '../../model/tab-actions'
import {
  useCallback,
  useContext,
  useSyncExternalStore,
  useMemo,
  useState,
} from 'react'
import { DrawingDialog, type Drawing } from '@/shared/image-viewer'
import { useActiveEngine, useSettledValue } from '@/shared/lib'
import { EmptyState } from '@/shared/ui'
import { fileQuery, mediaQuery, type TabFile } from '../../model/files'
import { LargeTextReader } from './large-text-reader'
import {
  imagePlacesQuery,
  imageReads,
  imagesToFind,
  imagesToRead,
  localImage,
} from '../../model/preview-images'
import type { LocateLinks } from '@/shared/api'
import { useViewer } from './use-viewer'

const idle = () => () => {}

/** The pause in typing, in milliseconds, after which the preview reads the draft. */
const previewPause = 300

interface MarkdownFileProps {
  panel: import('dockview-react').DockviewPanelApi
  inPlace?: boolean
  initial?: import('../../model/workspace-tabs').ViewerSnapshot
  /** The reads of the document. */
  file: TabFile
  /** The path of the document, relative to the worktree, or its full path. */
  path: string
  /**
   * The worktree of the document, for its local images; none for a file
   * outside the worktrees, whose token reaches no other file.
   */
  near?: {
    worktree: string
    locate: LocateLinks
    file: (path: string) => TabFile
  }
  /** Follows the path of a link with no scheme and no host. */
  onOpenPath?: (path: string) => void
  /** Opens a link with a scheme, such as `https` or `mailto`, outside the app. */
  onOpenLink?: (url: string) => void
  /** The keys of macOS for the zoom of a diagram. */
  mac: boolean
}

/**
 * The preview of a Markdown file of a worktree. It shows the live text of
 * the source editor or the disk text when that editor is closed, and a local
 * image of the worktree from the scheme `vvfile`, or the reason why it does
 * not show. An image comes back when its file appears or changes. A link to a
 * path opens the file that the engine finds; the remote images wait for the
 * user. A file outside the worktrees shows no local image and opens no such
 * link.
 */
export function MarkdownFile({
  initial,
  inPlace,
  panel,
  file: tabFile,
  path,
  near,
  onOpenPath,
  onOpenLink,
  mac,
}: MarkdownFileProps) {
  const { remember } = useViewer(panel, initial)
  const engine = useActiveEngine()
  const queryClient = useQueryClient()
  const file = useQuery({
    ...fileQuery(engine, tabFile),
    // An editor in the same panel already watches and reads this query.
    enabled: !inPlace,
  })
  const [remoteImages, setRemoteImages] = useState(false)
  const [drawing, setDrawing] = useState<Drawing>()
  const { documents } = useContext(TabActions)
  // A key never waits for a parse: the preview reads the draft after it has
  // stayed the same for a pause, as the preview of VS Code does.
  const live = useSettledValue(
    useSyncExternalStore(documents?.subscribe ?? idle, () =>
      documents?.read(tabFile.document),
    ),
    previewPause,
  )
  const text = useMemo(
    () =>
      live?.toString() ??
      (file.data && 'text' in file.data ? file.data.text : undefined),
    [live, file.data],
  )
  // One parse of each change of the text, for the images and the preview.
  const markdown = useMarkdown(text ?? '')
  const local = near !== undefined
  const written = useMemo(
    () => (local ? imagesToFind(markdown?.images ?? []) : []),
    [markdown, local],
  )
  const found = useQuery(imagePlacesQuery(engine, near, path, written))
  const places = found.data
  const images = useMemo(() => imagesToRead(places ?? []), [places])
  const reads = useQueries({
    queries: near
      ? images.map((image) => mediaQuery(engine, near.file(image)))
      : [],
    combine: imageReads,
  })
  const searchError = found.error
  const resolveImage = useMemo(() => {
    if (!local) return undefined
    const byPath = new Map(images.map((image, index) => [image, reads[index]]))
    const byUrl = new Map(places?.map(({ written, place }) => [written, place]))
    return (written: string) =>
      localImage(
        written,
        { place: byUrl.get(written), error: searchError },
        byPath,
      )
  }, [local, images, reads, places, searchError])
  // The URL names one state of the file, which can be gone when it loads.
  const readAgain = useCallback(
    (written: string) => {
      const image = resolveImage?.(written)
      if (image?.kind !== 'url' || !near) return
      const { queryKey } = mediaQuery(engine, near.file(image.path))
      void queryClient.invalidateQueries({ queryKey })
    },
    [engine, near, resolveImage, queryClient],
  )

  if (
    !inPlace &&
    text === undefined &&
    file.data &&
    'tooLarge' in file.data &&
    tabFile.readRange
  )
    return (
      <LargeTextReader
        key={tabFile.document}
        message={file.data.tooLarge}
        read={tabFile.readRange}
        revision={file.data.revision}
        refreshError={file.error?.message}
      />
    )
  if (text === undefined && file.error)
    return (
      <div className="flex h-full items-center justify-center bg-editor">
        <EmptyState icon={FileX} title={file.error.message} />
      </div>
    )
  // The first document of the text comes from the worker.
  if (text === undefined || markdown === undefined)
    return <div className="h-full bg-editor" />
  return (
    <>
      <MarkdownPreview
        initialTop={initial?.top}
        onScroll={remember}
        markdown={markdown}
        resolveImage={resolveImage}
        onImageError={readAgain}
        remoteImages={remoteImages}
        onAllowRemoteImages={() => setRemoteImages(true)}
        onOpenLink={(url) => {
          // A link with a scheme, such as https or mailto, opens outside the
          // app; a link with no scheme, as `//host/path`, is a web link.
          if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return onOpenLink?.(url)
          if (url.startsWith('//')) return onOpenLink?.(`https:${url}`)
          const target = pathOfUrl(url)
          if (target) onOpenPath?.(target)
        }}
        onOpenDrawing={setDrawing}
      />
      <DrawingDialog
        drawing={drawing}
        onClose={() => setDrawing(undefined)}
        mac={mac}
      />
    </>
  )
}
