import {
  localImagePaths,
  pathInWorktree,
  MarkdownPreview,
  useMarkdown,
} from '@/shared/markdown'
import { useQueries, useQuery } from '@tanstack/react-query'
import { FileX } from 'lucide-react'
import { ChangesContext } from '../../model/changes'
import { TabActions } from '../../model/tab-actions'
import { documentKey } from '../../model/editor-documents'
import {
  useCallback,
  useContext,
  useSyncExternalStore,
  useMemo,
  useState,
} from 'react'
import { useSettledValue } from '@/shared/lib'
import { EmptyState } from '@/shared/ui'
import type { FileSource } from '../../model/files'
import { mediaKind } from '../../model/media'
import { useViewer } from './use-viewer'

const idle = () => () => {}

/** The pause in typing, in milliseconds, after which the preview reads the draft. */
const previewPause = 300

interface MarkdownFileProps {
  panel: import('dockview-react').DockviewPanelApi
  inPlace?: boolean
  initial?: import('../../model/workspace-tabs').ViewerSnapshot
  source: FileSource
  worktree: string
  /** The path of the document, relative to the worktree. */
  path: string
  /** Opens a file of the worktree, for a link to a relative path. */
  onOpenFile: (path: string) => void
  /** Opens a link with a scheme, such as `https` or `mailto`, outside the app. */
  onOpenLink?: (url: string) => void
}

/**
 * The preview of a Markdown file of a worktree. It shows the live text of
 * the source editor or the disk text when that editor is closed, and a local image of the
 * worktree from the scheme `vvfile`. A link to a relative path opens that
 * file; the remote images wait for the user.
 */
export function MarkdownFile({
  initial,
  inPlace,
  panel,
  source,
  worktree,
  path,
  onOpenFile,
  onOpenLink,
}: MarkdownFileProps) {
  const { remember } = useViewer(panel, initial)
  const changes = useContext(ChangesContext)
  const file = useQuery({
    queryKey: ['file', source.id, worktree, path],
    // An editor in the same panel already watches and reads this query.
    enabled: !inPlace,
    queryFn: async () => {
      await changes?.watch(worktree)
      return source.read(worktree, path)
    },
  })
  const [remoteImages, setRemoteImages] = useState(false)
  const { documents } = useContext(TabActions)
  // A key never waits for a parse: the preview reads the draft after it has
  // stayed the same for a pause, as the preview of VS Code does.
  const live = useSettledValue(
    useSyncExternalStore(documents?.subscribe ?? idle, () =>
      documents?.read(documentKey(worktree, path)),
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
    const paths = localImagePaths(markdown?.images ?? [])
      .map((written) => pathInWorktree(path, written))
      .filter((image): image is string => image !== undefined)
    return [...new Set(paths)].filter((image) => mediaKind(image) === 'image')
  }, [markdown, path])
  const { mediaUrl } = source
  const urls = useQueries({
    queries: images.map((image) => ({
      queryKey: ['media', source.id, worktree, image],
      queryFn: () => mediaUrl!(worktree, image),
      enabled: mediaUrl !== undefined,
    })),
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
        if (target) onOpenFile(target)
      }}
    />
  )
}
