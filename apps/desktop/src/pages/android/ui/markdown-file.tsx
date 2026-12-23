import { MarkdownPreview, pathInWorktree, useMarkdown } from '@/shared/markdown'

export function MarkdownFile({
  path,
  text,
  openFile,
  confirmLink,
}: {
  path: string
  text: string
  openFile: (path: string) => void
  confirmLink: (url: string) => void
}) {
  const markdown = useMarkdown(text)
  if (!markdown) return null
  return (
    <MarkdownPreview
      touch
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
