import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Checkbox } from '@/shared/ui'
import {
  patchQuery,
  useGitProblem,
  type GitSource,
} from '../../model/source-control'
import { engineKeys } from '../../model/query-keys'
import { errorText, useActiveEngine } from '@/shared/lib'

interface Props {
  source: GitSource
  tree: string
  path: string
  staged: boolean
  dirty: () => boolean
}

export function Partial(props: Props) {
  const { source, tree, path, staged } = props
  const query = useQuery(
    patchQuery(useActiveEngine(), source, tree, path, staged),
  )
  if (query.error) return <p role="alert">{query.error.message}</p>
  if (!query.data) return <p role="status">Reading patch…</p>
  return <Rows key={query.data.revision} {...props} {...query.data} />
}

function hunks(patch: string) {
  const result: { title: string; rows: { id: number; line: string }[] }[] = []
  const lines = patch.split('\n')
  if (!/^index \S+ 100(644|755)$/.test(lines[1] ?? '')) return []
  lines.forEach((line, id) => {
    if (line.startsWith('@@ ')) result.push({ title: line, rows: [] })
    else if (line) result.at(-1)?.rows.push({ id, line })
  })
  return result
}

function Rows({
  source,
  tree,
  path,
  staged,
  dirty,
  revision,
  patch,
}: Props & { revision: string; patch: string }) {
  const [groups] = useState(() => hunks(patch))
  const [ids, set] = useState(new Set<number>())
  const [pending, wait] = useState(false)
  const [error, report] = useGitProblem()
  const client = useQueryClient()
  const engine = useActiveEngine()
  const toggle = (rows: number[], checked: boolean) => {
    const next = new Set(ids)
    for (const row of rows)
      if (checked) next.add(row)
      else next.delete(row)
    set(next)
  }
  async function apply() {
    if (!ids.size || pending) return
    if (!staged && dirty()) {
      report('Save the file before staging its changes.')
      return
    }
    wait(true)
    report('')
    await Promise.resolve()
      .then(() =>
        source.update(tree, staged ? 'unstage' : 'stage', path, revision, [
          ...ids,
        ]),
      )
      .then(() => set(new Set()))
      .catch((e: unknown) => report(errorText(e)))
      .finally(async () => {
        await client.invalidateQueries({
          queryKey: engineKeys.git(engine, tree),
        })
        wait(false)
      })
  }
  if (!groups.length || groups.reduce((n, g) => n + g.rows.length, 0) > 5000)
    return (
      <p className="p-3 text-ui">
        Select lines in a modified text file with up to 5,000 patch lines.
      </p>
    )
  return (
    <>
      <div className="flex items-center gap-3 border-b border-hairline p-2 text-ui">
        <Button
          size="sm"
          disabled={!ids.size || pending}
          onClick={() => void apply()}
        >
          {staged ? 'Unstage' : 'Stage'} selected lines ({ids.size})
        </Button>
        {error && <p role="alert">{error}</p>}
      </div>
      <div className="min-h-0 flex-1 overflow-auto font-mono text-ui whitespace-pre">
        {groups.map(({ title, rows }) => {
          const changed = rows
            .filter(({ line }) => /^[+-]/.test(line))
            .map((r) => r.id)
          return (
            <div key={rows[0]?.id} className="min-w-max">
              <label className="flex cursor-pointer items-center gap-2 bg-hover px-3">
                <Checkbox
                  aria-label={'Select hunk ' + title}
                  disabled={pending}
                  checked={changed.every((id) => ids.has(id))}
                  onChange={(e) => toggle(changed, e.target.checked)}
                />
                {title}
              </label>
              {rows.map(({ id, line }) =>
                /^[+-]/.test(line) ? (
                  <label
                    key={id}
                    className={
                      'flex cursor-pointer items-center gap-2 px-3 hover:bg-hover ' +
                      (line.startsWith('+')
                        ? 'text-git-added'
                        : 'text-git-deleted')
                    }
                  >
                    <Checkbox
                      disabled={pending}
                      checked={ids.has(id)}
                      onChange={(e) => toggle([id], e.target.checked)}
                    />
                    {line}
                  </label>
                ) : (
                  // The text of a context line starts where the text of a
                  // changed line starts, after its check box.
                  <div key={id} className="pl-11 text-muted-foreground">
                    {line}
                  </div>
                ),
              )}
            </div>
          )
        })}
      </div>
    </>
  )
}
