import type { FocusEventHandler, ReactNode, RefObject } from 'react'
import { readPixelToken, type Platform } from '@/shared/lib'
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  type usePanelRef,
} from '@/shared/ui'

interface WorkbenchLayoutProps {
  root: RefObject<HTMLDivElement | null>
  platform: Platform
  /** The window takes no input, as while a project goes or the app updates. */
  inert: boolean
  onFocus: FocusEventHandler<HTMLDivElement>
  onBlur: FocusEventHandler<HTMLDivElement>
  activityBar: ReactNode
  /** The side bar as a drawer over the editor area, in a narrow window. */
  drawer?: ReactNode
  narrow: boolean
  sideBarPanel: ReturnType<typeof usePanelRef>
  /** A drag of the side bar in a wide window opens or collapses it. */
  onSideBarOpen: (open: boolean) => void
  sideBar: ReactNode
  titleBar: ReactNode
  editorArea: ReactNode
  statusBar: ReactNode
}

/**
 * The window shell: the activity bar and the side bar at full height, and
 * the title bar, the editor area, and the status bar at their right. In a
 * wide window the side bar is a panel next to the editor area; in a narrow
 * window it is a drawer over the editor area, which is then inert.
 */
export function WorkbenchLayout({
  root,
  platform,
  inert,
  onFocus,
  onBlur,
  activityBar,
  drawer,
  narrow,
  sideBarPanel,
  onSideBarOpen,
  sideBar,
  titleBar,
  editorArea,
  statusBar,
}: WorkbenchLayoutProps) {
  return (
    <div
      inert={inert}
      onKeyDownCapture={(event) => {
        // Holding Enter must not submit a second form or accept a
        // dialog that has just opened. Editors own their Enter.
        if (
          event.repeat &&
          event.key === 'Enter' &&
          event.target instanceof Element &&
          event.target.closest('button,form input,[role=menuitem]')
        ) {
          event.preventDefault()
          event.stopPropagation()
        }
      }}
      ref={root}
      className="relative flex h-full bg-chrome text-foreground"
      data-platform={platform}
      onFocus={onFocus}
      onBlur={onBlur}
    >
      {activityBar}
      {drawer && (
        // The drawer starts under the header row, so that the window buttons stay usable.
        <div
          data-drawer
          className="absolute top-titlebar bottom-0 left-(--vv-activitybar-w) z-30 w-[min(var(--vv-sidebar-w),calc(100%-var(--vv-activitybar-w)))] border-r border-hairline shadow-overlay"
        >
          {drawer}
        </div>
      )}
      <div className="flex min-w-0 flex-1">
        <ResizablePanelGroup
          orientation="horizontal"
          className="min-w-0 flex-1"
        >
          <ResizablePanel
            panelRef={sideBarPanel}
            disabled={narrow}
            collapsible
            collapsedSize={0}
            onResize={(size) => {
              // In a narrow window the panel stays collapsed under the drawer.
              if (!narrow) onSideBarOpen(size.inPixels > 0)
            }}
            defaultSize={readPixelToken('--vv-sidebar-w', 300)}
            minSize={readPixelToken('--vv-sidebar-min-w', 240)}
            maxSize={readPixelToken('--vv-sidebar-max-w', 560)}
          >
            {!narrow && sideBar}
          </ResizablePanel>
          {/* The line starts at the border of the header row, so that the header row looks like one row. */}
          <ResizableHandle
            // In a narrow window the side bar is a drawer, so the separator does nothing.
            disabled={narrow}
            withHandle={!narrow}
            className="w-px bg-transparent before:absolute before:inset-x-0 before:top-[calc(var(--vv-titlebar-h)-var(--vv-hairline-w))] before:bottom-0 before:bg-hairline before:transition-colors before:delay-(--vv-delay-sash) before:duration-(--vv-duration-fast) after:w-2 data-[separator=active]:before:bg-indicator data-[separator=hover]:before:bg-indicator"
          />
          <ResizablePanel
            className="flex min-w-0 flex-col"
            // The side bar cannot squeeze the editor area below a usable width.
            minSize={
              narrow ? undefined : readPixelToken('--vv-editor-min-w', 320)
            }
          >
            {titleBar}
            {/* Under the drawer, the editor area and the status bar are inert. */}
            <div inert={!!drawer} className="flex min-h-0 flex-1 flex-col">
              <div className="min-h-0 flex-1">{editorArea}</div>
              {statusBar}
            </div>
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
    </div>
  )
}
