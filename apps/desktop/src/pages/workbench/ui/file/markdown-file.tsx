import { pathInWorktree, MarkdownPreview, useMarkdown } from '@/shared/markdown'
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
import { useActiveEngine, useSettledValue } from '@/shared/lib'
import { EmptyState } from '@/shared/ui'
import { fileQuery, mediaQuery, type TabFile } from '../../model/files'
import {
  imageReads,
  imagesToRead,
  localImage,
} from '../../model/preview-images'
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
   * Another file of the worktree of the document, for a local image; none
   * for a file outside the worktrees, whose token reaches no other file.
   */
  near?: (path: string) => TabFile
  /** Opens a file of the worktree, for a link to a relative path. */
  onOpenFile?: (path: string) => void
  /** Opens a link with a scheme, such as `https` or `mailto`, outside the app. */
  onOpenLink?: (url: string) => void
}

/**
 * The preview of a Markdown file of a worktree. It shows the live text of
 * the source editor or the disk text when that editor is closed, and a local
 * image of the worktree from the scheme `vvfile`, or the reason why it does
 * not show. An image comes back when its file appears or changes. A link to a
 * relative path opens that file; the remote images wait for the user. A file
 * outside the worktrees shows no local image and opens no relative link.
 */
export function MarkdownFile({
  initial,
  inPlace,
  panel,
  file: tabFile,
  path,
  near,
  onOpenFile,
  onOpenLink,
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
    () => live?.toString() ?? file.data?.text,
    [live, file.data],
  )
  // One parse of each change of the text, for the images and the preview.
  const markdown = useMarkdown(text ?? '')
  const local = near !== undefined
  const images = useMemo(
    () => (local ? imagesToRead(path, markdown?.images ?? []) : []),
    [markdown, path, local],
  )
  const reads = useQueries({
    queries: near ? images.map((image) => mediaQuery(engine, near(image))) : [],
    combine: imageReads,
  })
  const resolveImage = useMemo(() => {
    if (!local) return undefined
    const byPath = new Map(images.map((image, index) => [image, reads[index]]))
    return (written: string) => localImage(path, written, byPath)
  }, [local, images, reads, path])
  // The URL names one state of the file, which can be gone when it loads.
  const readAgain = useCallback(
    (written: string) => {
      const image = pathInWorktree(path, written)
      if (image === undefined || !near) return
      const { queryKey } = mediaQuery(engine, near(image))
      void queryClient.invalidateQueries({ queryKey })
    },
    [engine, near, path, queryClient],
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
        const target = pathInWorktree(path, url)
        if (target) onOpenFile?.(target)
      }}
    />
  )
}
