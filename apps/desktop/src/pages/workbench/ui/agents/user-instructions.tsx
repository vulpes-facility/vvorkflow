import { InstructionAgent } from './instruction-agent'
import { useQuery } from '@tanstack/react-query'
import { FileText } from 'lucide-react'
import type { agentHome } from '@/shared/api'
import { errorText, type Platform } from '@/shared/lib'
import { CodeEditor } from '../editor/code-editor'

/**
 * The instruction files in the home folder and the configuration folders of
 * the agents on the local engine. They open in read-only editor tabs.
 */
export function UserInstructions({
  files,
  open,
}: {
  files: string[]
  open?: (path: string) => void
}) {
  if (!files.length)
    return <p className="px-3 text-muted-foreground">No user instructions</p>
  return (
    <div className="grid min-w-0 gap-1 px-3">
      {files.map((path) => (
        <button
          type="button"
          key={path}
          disabled={!open}
          onClick={() => open?.(path)}
          className="flex min-h-7 items-center gap-2 rounded-md px-1 text-left wrap-anywhere hover:bg-hover focus-visible:outline-ring"
        >
          <FileText
            aria-hidden
            className="size-icon-sm shrink-0 text-muted-foreground"
          />
          {path}
          <InstructionAgent path={path} />
        </button>
      ))}
    </div>
  )
}

export function InstructionFile({
  path,
  read,
  platform,
}: {
  path: string
  read: typeof agentHome.read
  platform: Platform
}) {
  const file = useQuery({
    queryKey: ['agent-instruction', path],
    queryFn: () => read(path),
    retry: false,
    gcTime: 0,
  })
  if (file.isPending)
    return (
      <p role="status" className="p-4 text-ui">
        Reading instructions…
      </p>
    )
  if (file.isError)
    return (
      <p role="alert" className="p-4 text-ui wrap-anywhere text-destructive">
        {errorText(file.error)}
      </p>
    )
  return (
    <CodeEditor
      path={path}
      text={file.data}
      version={String(file.dataUpdatedAt)}
      platform={platform}
      readOnly
    />
  )
}
