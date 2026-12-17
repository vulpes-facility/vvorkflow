import { Collapsible } from '@base-ui/react/collapsible'
import { ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { useAgentSections } from '../../model/agent-sections'

export function AgentDetails({
  defaultOpen = true,
  section,
  label,
  actions,
  children,
  className,
}: {
  defaultOpen?: boolean
  section: string
  label: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
}) {
  const open = useAgentSections((state) => state[section] ?? defaultOpen)
  return (
    <Collapsible.Root
      className={className}
      open={open}
      onOpenChange={(value) => useAgentSections.setState({ [section]: value })}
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
