import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import {
  fileTextQuery,
  headTextQuery,
  type TabFile,
} from '../src/pages/workbench/model/files'

const file: TabFile = {
  key: ['engine', '/w', 'big.txt'],
  document: '/w\0big.txt',
  read: async () => ({ text: 'x'.repeat(1024), version: 'v1' }),
  write: async () => ({ version: 'v2' }),
  head: async () => ({ text: 'y', version: 'h1' }),
}

describe('the texts of the open files', () => {
  it('go from the cache when the last view of the file closes', async () => {
    const client = new QueryClient()
    for (const options of [fileTextQuery(file), headTextQuery(file)]) {
      const first = new QueryObserver(client, options)
      const second = new QueryObserver(client, options)
      const stopFirst = first.subscribe(() => {})
      const stopSecond = second.subscribe(() => {})
      await expect
        .poll(() => client.getQueryData(options.queryKey))
        .toBeDefined()
      // A split pane of the file closes: the text stays for the other one.
      stopFirst()
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(client.getQueryData(options.queryKey)).toBeDefined()
      // The tab closes, as a preview tab that the next one replaces.
      stopSecond()
      await expect
        .poll(() => client.getQueryCache().find({ queryKey: options.queryKey }))
        .toBeUndefined()
    }
  })
})
