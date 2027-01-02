import type { Terminal } from '@xterm/xterm'
import {
  maxPasteImageBytes,
  readTerminalClipboard,
  windowHasFocus,
  type TerminalSession,
} from '@/shared/api'
import { errorText, type Platform } from '@/shared/lib'
import type { Notice } from '../../model/notices'
import {
  earlierEngineMessage,
  otherProgramMessage,
  pastePaths,
} from '../../model/paste-paths'
import type { PasteUpload } from './ordered-paste'

const empty = 'Copy text or a PNG image, then paste again.'

// A paste event grants access only during its dispatch. Retain the File,
// never the DataTransfer. A mixed clipboard continues to paste its text.
function eventContent(data: DataTransfer): string | Blob {
  const text = data.getData('text/plain')
  if (text) return text
  const png = Array.from(data.items)
    .find((item) => item.type === 'image/png')
    ?.getAsFile()
  if (png) return png
  throw new Error(empty)
}

async function readClipboard(platform: Platform): Promise<string | Blob> {
  if (platform === 'linux') return readTerminalClipboard()
  const clipboard = navigator.clipboard
  if (!clipboard) throw new Error('Clipboard access is unavailable.')
  // Some WebViews allow a plain text read but refuse a list of formats.
  if (clipboard.read) {
    const items = await clipboard.read().catch(() => undefined)
    if (items) {
      for (const item of items) {
        if (item.types.includes('text/plain')) {
          const text = await item
            .getType('text/plain')
            .then((blob) => blob.text())
            .catch(() => undefined)
          if (text) return text
          if (text === undefined) return readText(clipboard)
        }
      }
      const png = items.find((item) => item.types.includes('image/png'))
      if (png) return png.getType('image/png')
    }
  }
  return readText(clipboard)
}

async function readText(clipboard: Clipboard) {
  const text = await clipboard.readText().catch(() => {
    throw new Error('Cannot read the clipboard. Allow access and paste again.')
  })
  if (!text) throw new Error(empty)
  return text
}

export interface RemotePaste {
  session: TerminalSession
  show: (notice?: Notice) => void
}

/** This binding exists only in a remote workbench. It owns no clipboard
 * watch, and the terminal menu starts the read during its click. */
export function remotePaste(
  platform: Platform,
  terminal: Terminal,
  { session, show }: RemotePaste,
) {
  const failed = (error: unknown) =>
    show({
      source: 'Terminal',
      level: 'action',
      tone: 'error',
      message: errorText(error),
      dismiss: () => show(),
    })
  let busy = false
  function upload(png: Blob): PasteUpload {
    if (!png.size || png.size > maxPasteImageBytes)
      throw new Error('Paste a PNG of 16 MiB or less.')
    if (!session.shell) throw new Error(earlierEngineMessage)
    if (session.shell === 'other') throw new Error(otherProgramMessage)
    return {
      bytes: png.size,
      lostFocus: () =>
        show({
          source: 'Terminal',
          level: 'action',
          tone: 'info',
          message: 'Image paste canceled because the terminal lost focus.',
          dismiss: () => show(),
        }),
      async send(signal, confirm) {
        if (!terminal.modes.bracketedPasteMode || !session.pasteImage)
          throw new Error('This terminal program does not accept image pastes.')
        const check = () => {
          if (!windowHasFocus() || document.hidden)
            throw new Error('The terminal lost focus. Paste the image again.')
        }
        check()
        const clear = () => {
          busy = false
          show()
        }
        signal.addEventListener('abort', clear, { once: true })
        let last = -1
        function progress(percent: number) {
          if (signal.aborted || last === percent) return
          last = percent
          busy = true
          show({
            source: 'Terminal',
            level: 'action',
            tone: 'info',
            busy: true,
            message: `Pasting image… ${percent}%  ·  Esc to cancel`,
            announcement: 'Pasting image. Press Escape to cancel.',
          })
        }
        progress(0)
        try {
          await session.pasteImage(png, {
            signal,
            progress,
            confirm(path, host) {
              check()
              const plan = pastePaths(session.shell, host, [path])
              if (plan.kind === 'refuse') throw new Error(plan.message)
              confirm()
              show({
                source: 'Terminal',
                level: 'action',
                tone: 'info',
                busy: true,
                message: 'Waiting for the remote terminal…',
              })
              // A file drop appends one separator. A pasted image stands alone.
              return plan.text.slice(0, -1)
            },
          })
        } finally {
          signal.removeEventListener('abort', clear)
          if (!signal.aborted) clear()
        }
      },
    }
  }
  return {
    failed,
    async read(event?: ClipboardEvent) {
      if (!busy) show()
      // Ctrl+Shift+V on Windows can dispatch a text-only paste event
      // with no formats for an image. Only a real paste can read again.
      if (event && !event.isTrusted) throw new Error(empty)
      const data = event?.clipboardData
      const content = data?.types.length
        ? eventContent(data)
        : await readClipboard(platform)
      if (typeof content === 'string') {
        if (!content) throw new Error(empty)
        return content
      }
      return upload(content)
    },
  }
}
