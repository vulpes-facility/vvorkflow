import { create } from 'zustand'
import { persist } from 'zustand/middleware'

// Keep only the disclosure states. Usage, paths and plugin data stay out of storage.
export const useAgentSections = create<Record<string, boolean>>()(
  persist(() => ({}), { name: 'vvorkflow.agentSections' }),
)
