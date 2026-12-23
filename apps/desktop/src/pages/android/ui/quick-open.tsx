import { File } from 'lucide-react'
import { useState } from 'react'
import { searchFiles } from '@/shared/api'
import { useQuickOpen, useVirtualRows } from '@/shared/lib'
import { Button, Input } from '@/shared/ui'
import type { Checkout } from '../api/workspace'
import { Failure, Note, TopBar } from './controls'

/**
 * Quick Open of a workspace on a phone (docs/architecture/android.md,
 * "Workspaces and files"): the files of the worktrees for a name or a path,
 * as the desktop finds them. The input, the worktrees and the list keep
 * their places, and the state of the list shows in the list.
 */
export function QuickOpen({
  source,
  title,
  trees,
  offline,
  open,
  back,
}: {
  /** The PC, so that two PCs never share a list. */
  source: string
  title: string
  trees: Checkout[]
  offline: boolean
  open: (worktree: string, path: string) => void
  back: () => void
}) {
  const [text, setText] = useState('')
  // The query takes the text only after the IME commits it, so a Korean
  // syllable counts once it is whole, and never as its jamo.
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<string>()
  // A worktree that leaves the workspace leaves the list of all of them.
  const chosen = trees.some((tree) => tree.worktree === scope)
    ? scope
    : undefined
  const worktrees = trees
    .map((tree) => tree.worktree)
    .filter((worktree) => !chosen || worktree === chosen)
  const found = useQuickOpen({
    source,
    worktrees,
    text: query,
    list: offline ? undefined : searchFiles,
  })
  const { files } = found
  const { ref: list, items } = useVirtualRows({
    ids: files.map((file) => file.id),
    kindOf: () => 'file',
    fallback: 48,
  })
  return (
    <>
      <TopBar title="Quick Open" detail={title} back={back} />
      <div className="shrink-0 border-b border-hairline p-3">
        <Input
          autoFocus
          type="search"
          enterKeyHint="search"
          aria-label="File name or path"
          placeholder="Find a file by name or path"
          className="h-12 px-3 text-lg"
          value={text}
          onChange={(event) => {
            setText(event.target.value)
            if (!(event.nativeEvent as InputEvent).isComposing)
              setQuery(event.target.value)
          }}
          onCompositionEnd={(event) => setQuery(event.currentTarget.value)}
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          autoComplete="off"
        />
      </div>
      {trees.length > 1 && (
        // One control of one height for any number of worktrees. Android
        // shows its choices in a dialog of the system.
        <label className="flex shrink-0 items-center gap-3 border-b border-hairline px-3 py-2 text-sm font-medium">
          Worktree
          <select
            value={chosen ?? ''}
            onChange={(event) => setScope(event.target.value || undefined)}
            className="h-12 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-base text-foreground"
          >
            <option value="">All worktrees</option>
            {trees.map((tree) => (
              <option key={tree.worktree} value={tree.worktree}>
                {[tree.name, tree.branch].filter(Boolean).join(' · ')}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {found.pending ? (
          <Note>Finding files…</Note>
        ) : found.error ? (
          <Failure error={found.error} retry={found.retry} />
        ) : (
          !offline &&
          !found.stale &&
          files.length === 0 && <Note>No matching files.</Note>
        )}
        <ul ref={list} aria-label="Files">
          {items.map((item) => {
            if (item.kind === 'space')
              return (
                <li
                  key={item.key}
                  aria-hidden
                  style={{ height: item.height }}
                />
              )
            const file = files[item.index]!
            return (
              <li
                key={file.id}
                data-row-id={file.id}
                aria-posinset={item.index + 1}
                aria-setsize={files.length}
              >
                <Button
                  variant="ghost"
                  className="h-12 w-full min-w-0 justify-start gap-3 rounded-none px-4 text-start"
                  onClick={() => open(file.worktree, file.path)}
                >
                  <File aria-hidden className="size-5 text-muted-foreground" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-base font-medium">
                      {file.name}
                    </span>
                    {file.detail && (
                      <span
                        dir="rtl"
                        className="truncate text-left text-xs font-normal text-muted-foreground"
                      >
                        <bdi>{file.detail}</bdi>
                      </span>
                    )}
                  </span>
                </Button>
              </li>
            )
          })}
        </ul>
      </div>
    </>
  )
}
