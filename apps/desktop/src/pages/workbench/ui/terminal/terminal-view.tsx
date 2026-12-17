import type { Terminal } from '@xterm/xterm'
import { formatShortcut, type Platform } from '@/shared/lib'
import { TerminalSurface, type TerminalSurfaceProps } from '@/shared/ui'
import { commandKey } from '../../model/command-input'
import { terminalKeyTarget } from '../../model/terminal-keys'
import { EXPLORER_SHORTCUT } from '../../model/views'

function routeKey(mac: boolean) {
  return (event: KeyboardEvent, terminal: Terminal) => {
    const target = terminalKeyTarget(event, mac)
    if (target === 'terminal') return true
    if (target === 'copy' && event.type === 'keydown' && commandKey(event)) {
      event.preventDefault()
      const selection = terminal.getSelection()
      if (selection) void navigator.clipboard?.writeText(selection)
    }
    return false
  }
}
const macKeys = routeKey(true)
const otherKeys = routeKey(false)

export function TerminalView({
  platform,
  ...props
}: Omit<TerminalSurfaceProps, 'mac' | 'webgl' | 'description' | 'handleKey'> & {
  platform: Platform
}) {
  const mac = platform === 'macos'
  return (
    <TerminalSurface
      {...props}
      mac={mac}
      webgl={mac || platform === 'windows'}
      handleKey={mac ? macKeys : otherKeys}
      description={`The terminal takes the Tab and F6 keys. Press ${formatShortcut(EXPLORER_SHORTCUT, platform)} to move the focus to the Explorer.`}
    />
  )
}
