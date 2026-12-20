// A side bar view with details, next to a browser page, for the stories of
// the details rule (docs/conventions/design.md, "Side bar views"). It never
// goes into `src/`.
import type { DockviewPanelApi } from 'dockview-react'
import { Hash, Info } from 'lucide-react'
import { useState } from 'react'
import { BrowserView } from '../src/pages/workbench/ui/browser/browser-view'
import { SideBar } from '../src/pages/workbench/ui/side-bar/side-bar'
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
  IconButton,
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from '../src/shared/ui'
import { sampleBrowser } from './browser'

const rooms = [
  {
    id: 'win-tests',
    description:
      'Windows installer checks with an active terminal before and after the update.',
    members: ['Codex 843d', 'Antigravity 3125'],
  },
  {
    id: 'release',
    description: 'Release notes and the checks of each version.',
    members: ['Codex 843d', 'Claude Code cf4b', 'Antigravity 3125'],
  },
]

const message = {
  from: 'Antigravity 3125',
  to: 'Codex 843d',
  time: '15:42',
  body: 'All 18 checks passed on Windows.\nThe terminal reattached after the update and kept the previous session. The installer replaced the engine while the terminal was open, and the new engine took the session over from the previous one with no lost output.',
}

/** The panel of a browser tab, which a dockview group gives in the app. */
const panel = {
  isVisible: true,
  onDidVisibilityChange: () => ({ dispose() {} }),
  setTitle() {},
  updateParameters() {},
} as unknown as DockviewPanelApi

/**
 * A side bar view: a row selects a room, a separate button opens its short
 * details in a popover, and a message opens its full text in a modal. The
 * browser page records each call in `window.browserCalls`.
 */
export function SampleDetails() {
  const [selected, select] = useState<string>()
  const [browser] = useState(() => sampleBrowser())
  return (
    <div className="flex min-h-screen flex-wrap bg-sidebar">
      <div className="h-screen w-(--vv-sidebar-w) max-w-full border-r border-hairline">
        <SideBar open id="details" title="Rooms" withTopStrip={false}>
          <section aria-label="Rooms" className="pb-2">
            <h3 className="flex min-h-8 items-center px-3 font-medium">
              Rooms
            </h3>
            <ul>
              {rooms.map(({ id, description, members }) => (
                <li key={id} className="flex items-center pr-2">
                  <button
                    type="button"
                    aria-pressed={selected === id}
                    onClick={() => select(selected === id ? undefined : id)}
                    className="flex min-h-6 min-w-0 flex-1 items-center gap-2 px-3 text-left hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-pressed:bg-accent aria-pressed:text-accent-foreground"
                  >
                    <Hash
                      aria-hidden
                      className="size-icon shrink-0 text-muted-foreground"
                    />
                    <span className="flex-1 truncate">{id}</span>
                    <span className="text-xs text-muted-foreground">
                      {members.length}
                      <span className="sr-only"> members</span>
                    </span>
                  </button>
                  <Popover>
                    <PopoverTrigger
                      render={
                        <IconButton icon={Info} label={`${id} details`} />
                      }
                    />
                    <PopoverContent align="end">
                      <PopoverHeader>
                        <PopoverTitle>{id}</PopoverTitle>
                        <PopoverDescription>{description}</PopoverDescription>
                      </PopoverHeader>
                      <ul aria-label="Members">
                        {members.map((member) => (
                          <li key={member}>{member}</li>
                        ))}
                      </ul>
                    </PopoverContent>
                  </Popover>
                </li>
              ))}
            </ul>
          </section>
          <section aria-label="Messages" className="border-t border-hairline">
            <h3 className="flex min-h-8 items-center px-3 font-medium">
              Messages
            </h3>
            <Dialog>
              <DialogTrigger className="grid w-full gap-1 px-3 py-2 text-left hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
                <span className="flex items-baseline gap-2">
                  <span className="min-w-0 flex-1 truncate">
                    {message.from} to {message.to}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {message.time}
                  </span>
                </span>
                <span className="line-clamp-2 text-muted-foreground">
                  {message.body}
                </span>
              </DialogTrigger>
              <DialogContent>
                <DialogTitle>
                  {message.from} to {message.to}
                </DialogTitle>
                <p className="wrap-anywhere whitespace-pre-wrap select-text">
                  {message.body}
                </p>
              </DialogContent>
            </Dialog>
          </section>
        </SideBar>
      </div>
      <div className="h-screen min-w-(--vv-editor-min-w) flex-1">
        <BrowserView
          id="sample-page"
          url="https://example.com/"
          source={browser}
          panel={panel}
        />
      </div>
    </div>
  )
}
