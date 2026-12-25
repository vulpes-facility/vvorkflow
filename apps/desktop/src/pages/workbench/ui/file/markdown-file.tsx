import {
  localImagePaths,
  pathInWorktree,
  MarkdownPreview,
  useMarkdown,
} from '@/shared/markdown'
import { useQueries, useQuery } from '@tanstack/react-query'
import { FileX } from 'lucide-react'
import { TabActions } from '../../model/tab-actions'
import {
  useCallback,
  useContext,
  useSyncExternalStore,
  useMemo,
  useState,
} from 'react'
import { useSettledValue } from '@/shared/lib'
import { EmptyState } from '@/shared/ui'
import type { TabFile } from '../../model/files'
import { mediaKind } from '../../model/media'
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
 * the source editor or the disk text when that editor is closed, and a local image of the
 * worktree from the scheme `vvfile`. A link to a relative path opens that
 * file; the remote images wait for the user. A file outside the worktrees
 * shows no local image and opens no relative link.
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
  const file = useQuery({
    queryKey: ['file', ...tabFile.key],
    // An editor in the same panel already watches and reads this query.
    enabled: !inPlace,
    queryFn: async () => {
      await tabFile.watch?.()
      return tabFile.read()
    },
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
  const images = useMemo(() => {
    if (!near) return []
    const paths = localImagePaths(markdown?.images ?? [])
      .map((written) => pathInWorktree(path, written))
      .filter((image): image is string => image !== undefined)
    return [...new Set(paths)].filter((image) => mediaKind(image) === 'image')
  }, [markdown, path, near])
  const urls = useQueries({
    queries: images.map((image) => {
      const other = near!(image)
      return {
        queryKey: ['media', ...other.key],
        queryFn: () => other.mediaUrl!(),
        enabled: other.mediaUrl !== undefined,
      }
    }),
  })
  const found = urls.map((url) => url.data ?? '').join('\n')
  const resolved = useMemo(() => {
    const byPath = new Map<string, string>()
    found.split('\n').forEach((url, index) => {
      const image = images[index]
      if (url && image) byPath.set(image, url)
    })
    return byPath
  }, [found, images])
  const resolveImage = useCallback(
    (written: string) => {
      const image = pathInWorktree(path, written)
      return image === undefined ? undefined : resolved.get(image)
    },
    [path, resolved],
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
