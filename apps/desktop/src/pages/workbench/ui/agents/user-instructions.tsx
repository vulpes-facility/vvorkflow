import { useQuery } from '@tanstack/react-query'
import { FileText } from 'lucide-react'
import { useState } from 'react'
import type { agentHome } from '@/shared/api'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/shared/ui'

export function UserInstructions({
  files,
  read,
}: {
  files: string[]
  read: typeof agentHome.read
}) {
  const [selected, select] = useState<string>()
  const preview = useQuery({
    queryKey: ['agent-instruction', selected],
    queryFn: () => read(selected!),
    enabled: !!selected,
    retry: false,
    gcTime: 0,
  })
  if (!files.length && !selected) return null
  return (
    <section className="grid min-w-0 gap-1 border-t border-hairline px-3 py-3">
      <h3 className="mb-1 font-medium">User instructions</h3>
      {files.map((path) => (
        <button
          type="button"
          key={path}
          onClick={() => select(path)}
          className="flex min-h-7 items-center gap-2 rounded-md px-1 text-left wrap-anywhere hover:bg-hover focus-visible:outline-ring"
        >
          <FileText
            aria-hidden
            className="size-icon-sm shrink-0 text-muted-foreground"
          />
          {path}
        </button>
      ))}
      <Dialog
        open={!!selected}
        onOpenChange={(open) => {
          if (!open) select(undefined)
        }}
      >
        <DialogContent className="min-w-0 grid-cols-1 sm:max-w-2xl">
          <DialogHeader className="gap-1 pr-7">
            <DialogTitle className="wrap-anywhere">{selected}</DialogTitle>
            <DialogDescription>User instructions (read-only)</DialogDescription>
          </DialogHeader>
          {preview.isPending ? (
            <p role="status">Reading instructions…</p>
          ) : preview.error ? (
            <p role="alert" className="wrap-anywhere text-destructive">
              {String(preview.error)}
            </p>
          ) : (
            <pre className="min-w-0 font-mono text-ui wrap-anywhere whitespace-pre-wrap select-text">
              {preview.data || 'Empty file'}
            </pre>
          )}
        </DialogContent>
      </Dialog>
    </section>
  )
}
