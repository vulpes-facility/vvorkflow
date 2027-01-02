import { selectAll } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import type { EditAction } from '@/shared/api'
import { redoDocument, undoDocument } from './editor/shared-document'
import { terminalEditPaste } from './terminal/edit-paste'

function editor(target: Element) {
  const content = target.closest<HTMLElement>('.cm-content')
  return content && EditorView.findFromDOM(content)
}

function field(
  target: Element,
): target is HTMLInputElement | HTMLTextAreaElement {
  return (
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLInputElement &&
      /^(text|search|password|tel|url|email|number)$/.test(target.type))
  )
}

/** Capture history and selection before the popup takes focus. */
export function editTarget(target: Element) {
  if (field(target) && !target.disabled) {
    target.focus()
    const selected =
      target.type !== 'password' &&
      (target.selectionStart === null
        ? document.queryCommandEnabled('copy')
        : target.selectionStart !== target.selectionEnd)
    return {
      target,
      history: true,
      enabled: {
        undo: !target.readOnly && document.queryCommandEnabled('undo'),
        redo: !target.readOnly && document.queryCommandEnabled('redo'),
        cut: selected && !target.readOnly,
        copy: selected,
        paste: !target.readOnly,
        selectAll: !!target.value,
      },
    }
  }
  const view = editor(target)
  if (!view) return null
  const { selection, readOnly, doc } = view.state
  const selected = selection.ranges.some((range) => !range.empty)
  return {
    target: view.contentDOM,
    history: false,
    enabled: {
      undo: false,
      redo: false,
      cut: selected && !readOnly,
      copy: selected,
      paste: !readOnly,
      selectAll: doc.length > 0,
    },
  }
}

/** An asynchronous clipboard read must not edit another field or selection. */
async function paste(target: HTMLElement, view: EditorView | null) {
  const state = view?.state
  const input = field(target) ? target : null
  const value = input?.value
  const start = input?.selectionStart
  const end = input?.selectionEnd
  const text = await navigator.clipboard?.readText()
  if (!text || document.activeElement !== target) return
  // A terminal takes the text as a paste of the WebView, with the bracketed
  // paste of its program, its order and the warnings of its system
  // (docs/architecture/terminals.md, "Paste warnings").
  if (target.closest('.xterm')) {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', text)
    target.dispatchEvent(
      new ClipboardEvent('paste', {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    )
    return
  }
  if (view) {
    if (
      view.state.doc === state?.doc &&
      view.state.selection.eq(state.selection) &&
      !view.state.readOnly
    )
      view.dispatch({
        ...view.state.replaceSelection(text),
        userEvent: 'input.paste',
        scrollIntoView: true,
      })
  } else if (
    !input ||
    (!input.readOnly &&
      value === input.value &&
      start === input.selectionStart &&
      end === input.selectionEnd)
  ) {
    document.execCommand('insertText', false, text)
  }
}

/** Both Edit menus act on the focus before the menu opened. */
export function runEditAction(action: EditAction, target: Element | null) {
  // Base UI moves focus as it closes. Keep the original target and edit
  // after that move, while the user gesture still allows clipboard access.
  queueMicrotask(() => edit(action, target))
}

function edit(action: EditAction, target: Element | null) {
  if (!(target instanceof HTMLElement) || !target.isConnected) return
  target.focus()
  if (document.activeElement !== target) return
  const view = editor(target)
  if (view?.state.readOnly && action !== 'selectAll' && action !== 'copy')
    return
  if (action === 'paste') {
    const remote = terminalEditPaste(target)
    if (remote) remote()
    else void paste(target, view).catch(() => {})
  } else if (view && action === 'undo') undoDocument(view)
  else if (view && action === 'redo') redoDocument(view)
  else if (view && action === 'selectAll') selectAll(view)
  else document.execCommand(action)
}
