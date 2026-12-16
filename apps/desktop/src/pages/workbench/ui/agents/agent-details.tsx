import { Collapsible } from '@base-ui/react/collapsible'
import { ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

// Keep only the disclosure states. Usage, paths and plugin data stay out of storage.
const useOpen = create<Record<string, boolean>>()(
  persist(() => ({}), { name: 'vvorkflow.agentSections' }),
)

export function AgentDetails({
  section,
  label,
  actions,
  children,
  className,
}: {
  section: string
  label: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
}) {
  const open = useOpen((state) => state[section] ?? true)
  return (
    <Collapsible.Root
      className={className}
      open={open}
      onOpenChange={(value) => useOpen.setState({ [section]: value })}
    >
      <div className="flex items-center">
        <Collapsible.Trigger className="group flex min-h-7 min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-md text-left wrap-anywhere hover:bg-hover focus-visible:outline-ring">
          <ChevronRight
            aria-hidden
            className="size-icon-sm shrink-0 text-muted-foreground group-aria-expanded:rotate-90"
          />
          {label}
        </Collapsible.Trigger>
        {actions}
      </div>
      <Collapsible.Panel>{children}</Collapsible.Panel>
    </Collapsible.Root>
  )
}
