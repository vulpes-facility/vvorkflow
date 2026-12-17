import { Collapsible } from '@base-ui/react/collapsible'
import { ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/shared/lib'
import { useAgentSections } from '../../model/agent-sections'

export function AgentDetails({
  defaultOpen = true,
  section,
  label,
  afterLabel,
  actions,
  children,
  className,
}: {
  defaultOpen?: boolean
  section: string
  label: ReactNode
  afterLabel?: ReactNode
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
        <Collapsible.Trigger
          className={cn(
            'group flex min-h-7 min-w-0 cursor-pointer items-center gap-1 rounded-md text-left wrap-anywhere hover:bg-hover focus-visible:outline-ring',
            !afterLabel && 'flex-1',
          )}
        >
          <ChevronRight
            aria-hidden
            className="size-icon-sm shrink-0 text-muted-foreground group-aria-expanded:rotate-90"
          />
          {label}
        </Collapsible.Trigger>
        {afterLabel}
        {actions}
      </div>
      <Collapsible.Panel>{children}</Collapsible.Panel>
    </Collapsible.Root>
  )
}
