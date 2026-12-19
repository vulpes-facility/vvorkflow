import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { PagerRuns } from './plugin-notices'

// All windows share this record through local webview storage.
export const usePagerRuns = create<{ record?: PagerRuns }>()(
  persist(() => ({}), { name: 'vvorkflow.pagerRuns' }),
)
