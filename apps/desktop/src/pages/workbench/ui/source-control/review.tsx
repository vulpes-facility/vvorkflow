import { displayPath, childPath } from '../../model/display-path'
import { Partial } from './partial'
import { useContext, useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { DockviewPanelApi } from 'dockview-react'
import { EngineRequestError } from '@/shared/api'
import type { Platform } from '@/shared/lib'
import { ChangesContext } from '../../model/changes'
import type { GitSource } from '../../model/source-control'
import { DiffEditor } from '../editor/diff-editor'

interface Props {
  dirty: () => boolean
  source: GitSource
  tree: string
  path: string
  comparison: string
  platform: Platform
  language?: string
  panel: DockviewPanelApi
}

/** Reviews use saved snapshots only. An edit or a draft belongs to the file tab. */
export function Review({
  dirty,
  source,
  tree,
  path,
  comparison,
  panel,
  platform,
  language,
}: Props) {
  const [visible, setVisible] = useState(panel.isVisible)
  useEffect(() => {
    const subscription = panel.onDidVisibilityChange(({ isVisible }) =>
      setVisible(isVisible),
    )
    return () => subscription.dispose()
  }, [panel])
  const changes = useContext(ChangesContext)
  const [selecting, toggle] = useState(false)
  const pair = comparison.split('..')
  const working = comparison === 'working'
  const staged = comparison === 'staged'
  const refs = working
    ? ['index', 'disk']
    : staged
      ? ['HEAD', 'index']
      : pair.length === 2
        ? pair
        : [comparison + '^', comparison]
  const title = working
    ? 'Index → Working Tree (saved)'
    : staged
      ? 'HEAD → Index'
      : pair.length === 2
        ? pair.map((id) => id.slice(0, 8)).join(' → ')
        : 'First parent → ' + comparison.slice(0, 8)
  const query = useQuery({
    queryKey: [
      working || staged ? 'git' : 'commit-review',
      tree,
      'review',
      path,
      comparison,
    ],
    enabled: visible,
    retry: false,
    gcTime: 0,
    queryFn: async () => {
      if (working || staged) await changes?.watch(tree)
      const sides = await Promise.all(
        refs.map((ref) => source.snapshot(tree, path, ref)),
      ).catch(async (reason: unknown) => {
        if (
          (working || staged) &&
          reason instanceof EngineRequestError &&
          (reason.code === 'notText' || reason.code === 'tooLarge')
        ) {
          const { patch } = await source.patch(tree, path, staged)
          if (patch) return { patch }
        }
        throw reason
      })
      if ('patch' in sides) return sides
      const [before, after] = sides
      if (!before && !after)
        throw new Error('This file is absent from both revisions.')
      if ((working || staged) && before?.text === after?.text) {
        const { patch } = await source.patch(tree, path, staged)
        if (patch) return { patch }
      }
      return { before, after }
    },
  })
  const data = query.data
  return (
    <div className="flex h-full min-h-0 flex-col bg-editor">
      <div className="flex min-w-0 items-center gap-3 border-b border-hairline px-3 py-1.5 text-xs text-muted-foreground">
        <span
          className="min-w-0 flex-1 truncate"
          title={displayPath(childPath(tree, path))}
        >
          {path}
        </span>
        {(working || staged) &&
          data &&
          !('patch' in data) &&
          data.before &&
          data.after &&
          data.before.text !== data.after.text && (
            <button
              type="button"
              className="rounded-sm px-2 py-1 text-foreground hover:bg-hover"
              aria-pressed={selecting}
              onClick={() => toggle(!selecting)}
            >
              {selecting ? 'Show diff' : 'Select lines'}
            </button>
          )}
        <span title={comparison}>{title}</span>
      </div>
      {query.error ? (
        <p role="alert" className="p-3 text-ui text-destructive">
          {query.error.message}
        </p>
      ) : !data ? (
        <p role="status" className="p-3 text-ui">
          Reading changes…
        </p>
      ) : 'patch' in data ? (
        <pre
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- The patch scrolls inside itself, and the keyboard can reach it (SC 2.1.1).
          tabIndex={0}
          className="min-h-0 overflow-auto p-3 font-mono text-xs select-text"
        >
          {data.patch}
        </pre>
      ) : data.before && data.after && data.before.text === data.after.text ? (
        <p role="status" className="p-3 text-ui">
          No text changes
        </p>
      ) : selecting && data.before && data.after ? (
        <Partial
          tree={tree}
          path={path}
          staged={staged}
          source={source}
          dirty={dirty}
        />
      ) : (
        <div data-await-editor className="min-h-0 flex-1">
          <DiffEditor
            settingsTree={tree}
            readOnly
            path={path}
            platform={platform}
            language={language}
            original={data.before?.text ?? ''}
            text={data.after?.text ?? ''}
            version={data.after?.version ?? 'absent'}
          />
        </div>
      )}
    </div>
  )
}
