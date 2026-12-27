import { Check, CircleArrowUp, Copy } from 'lucide-react'
import { cn, useClipboardCopy } from '@/shared/lib'
import {
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/shared/ui'
import { serverCommands, updateTitle } from '../../model/server-update'

function Command({ text }: { text: string }) {
  const { copy, copied, failed } = useClipboardCopy()
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-1">
      <code className="text-xs wrap-anywhere select-text">{text}</code>
      <IconButton
        label={'Copy ' + text}
        icon={copied ? Check : Copy}
        onClick={() => copy(text)}
      />
      <span className="sr-only" role="status">
        {copied && 'Copied to the clipboard'}
      </span>
      {failed && (
        <span className="col-span-full text-xs text-destructive" role="alert">
          {failed}
        </span>
      )}
    </div>
  )
}

/** The update of an older remote engine, in Settings > Engine and in the
 * header of its section of the Workspaces view; `className` places it. The
 * commands are text for the owner to run on the server. No app command can
 * start a server update. */
export function ServerUpdate({ className }: { className?: string }) {
  return (
    <Popover>
      <PopoverTrigger
        aria-label={updateTitle}
        title={updateTitle}
        className={cn(
          'flex size-6 shrink-0 items-center justify-center rounded-md text-foreground outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-ring',
          className,
        )}
      >
        <CircleArrowUp aria-hidden className="size-icon" strokeWidth={1.75} />
      </PopoverTrigger>
      <PopoverContent aria-label={updateTitle} align="start">
        <strong>{updateTitle}</strong>
        <p>
          This server is older than the app. For a Linux user service, run these
          commands on the server as the service user.
        </p>
        {serverCommands.map((text) => (
          <Command key={text} text={text} />
        ))}
        <p className="text-xs text-muted-foreground">
          For Debian packages, follow the installation instructions from the
          second command, then run it again.
        </p>
      </PopoverContent>
    </Popover>
  )
}
