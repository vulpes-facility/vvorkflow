import {
  QueryClient,
  QueryObserver,
  type QueryKey,
} from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import {
  fileQuery,
  headQuery,
  type TabFile,
} from '../src/pages/workbench/model/files'

const file: TabFile = {
  key: ['engine', '/w', 'big.txt'],
  document: '/w\0big.txt',
  read: async () => ({ text: 'x'.repeat(1024), version: 'v1' }),
  write: async () => ({ version: 'v2' }),
  head: async () => ({ text: 'y', version: 'h1' }),
}

/** Opens two views of a text, and closes one after the other. */
async function closeViews(
  client: QueryClient,
  queryKey: QueryKey,
  view: () => { subscribe(listener: () => void): () => void },
) {
  const stopFirst = view().subscribe(() => {})
  const stopSecond = view().subscribe(() => {})
  await expect.poll(() => client.getQueryData(queryKey)).toBeDefined()
  // A split pane of the file closes: the text stays for the other one.
  stopFirst()
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(client.getQueryData(queryKey)).toBeDefined()
  // The tab closes, as a preview tab that the next one replaces.
  stopSecond()
  await expect
    .poll(() => client.getQueryCache().find({ queryKey }))
    .toBeUndefined()
}

describe('the texts of the open files', () => {
  it('go from the cache when the last view of the file closes', async () => {
    const client = new QueryClient()
    // Each factory has its own type of data, so each one has its own call.
    const text = fileQuery('local', file)
    await closeViews(
      client,
      text.queryKey,
      () => new QueryObserver(client, text),
    )
    const head = headQuery('local', file)
    await closeViews(
      client,
      head.queryKey,
      () => new QueryObserver(client, head),
    )
  })
})
