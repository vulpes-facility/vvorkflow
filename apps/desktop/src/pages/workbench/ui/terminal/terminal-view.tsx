import { formatShortcut, type Platform } from '@/shared/lib'
import { TerminalSurface, type TerminalSurfaceProps } from '@/shared/ui'
import { EXPLORER_SHORTCUT } from '../../model/views'
import { terminalBindings } from './terminal-bindings'

export function TerminalView({
  platform,
  ...props
}: Omit<TerminalSurfaceProps, 'mac' | 'webgl' | 'description' | 'bindInput'> & {
  platform: Platform
}) {
  const mac = platform === 'macos'
  return (
    <TerminalSurface
      {...props}
      mac={mac}
      webgl={mac || platform === 'windows'}
      bindInput={terminalBindings[platform]}
      description={`The terminal takes the Tab and F6 keys. Press ${formatShortcut(EXPLORER_SHORTCUT, platform)} to move the focus to the Explorer.`}
    />
  )
}
