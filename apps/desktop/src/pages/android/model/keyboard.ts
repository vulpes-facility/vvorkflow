import { useSyncExternalStore } from 'react'
import { commandKey, localKey } from '@/shared/lib'

declare global {
  interface Window {
    /** The physical keyboard is available, as reported by MainActivity. */
    __VV_HARD_KEYBOARD__?: boolean
  }
}

export const hasKeyboard = () => window.__VV_HARD_KEYBOARD__ === true

function subscribe(change: () => void) {
  window.addEventListener('vvorkflow-keyboard', change)
  return () => window.removeEventListener('vvorkflow-keyboard', change)
}

/** The keyboard can change while the terminal and the IME stay attached. */
export function useHardwareKeyboard() {
  return useSyncExternalStore(subscribe, hasKeyboard, () => false)
}

/** The workspace shortcuts that have an Android action. */
export function workspaceKey(event: KeyboardEvent) {
  if (!commandKey(event) || event.altKey || event.metaKey) return
  if (!event.ctrlKey)
    return localKey(event) && event.key === 'Escape' ? 'back' : undefined
  const key = event.key.toLowerCase()
  if (!event.shiftKey) {
    if (key === 'p') return 'quick'
    if (key === 's') return 'save'
  } else {
    if (key === 'f') return 'search'
    if (key === 'g') return 'changes'
    if (key === 'e') return 'files'
    if (key === 'v') return 'preview'
  }
}

/** Only a focused entry gives the list its arrow keys. Tab remains free. */
export function moveEntry(event: KeyboardEvent, list: HTMLElement) {
  const { target, key } = event
  if (
    !(target instanceof HTMLElement) ||
    !target.hasAttribute('data-entry') ||
    !localKey(event)
  )
    return
  const entries = Array.from(
    list.querySelectorAll<HTMLElement>('button[data-entry]:enabled'),
  )
  const index = entries.indexOf(target)
  if (index < 0) return
  const last = entries.length - 1
  let next: number
  switch (key) {
    case 'Home':
      next = 0
      break
    case 'End':
      next = last
      break
    case 'ArrowDown':
      next = Math.min(last, index + 1)
      break
    case 'ArrowUp':
      next = Math.max(0, index - 1)
      break
    default:
      return
  }
  event.preventDefault()
  entries[next]?.focus()
}
