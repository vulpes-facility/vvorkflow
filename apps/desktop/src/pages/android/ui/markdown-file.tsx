import { MarkdownPreview, pathInWorktree, useMarkdown } from '@/shared/markdown'

export function MarkdownFile({
  path,
  text,
  openFile,
  confirmLink,
  zoom,
}: {
  path: string
  text: string
  /** The scale of the text (docs/architecture/android.md, "Text size"). */
  zoom: number
  openFile: (path: string) => void
  confirmLink: (url: string) => void
}) {
  const markdown = useMarkdown(text)
  if (!markdown) return null
  return (
    <MarkdownPreview
      touch
      zoom={zoom}
      markdown={markdown}
      remoteImages={false}
      onOpenLink={(url) => {
        if (/^https?:\/\//i.test(url)) return confirmLink(url)
        const target = pathInWorktree(path, url)
        if (target) openFile(target)
      }}
    />
  )
}
