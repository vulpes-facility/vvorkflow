import {
  getSearchQuery,
  openSearchPanel,
  setSearchQuery,
} from '@codemirror/search'
import type { EditorView, Panel } from '@codemirror/view'
import { createElement } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import type { Platform } from '@/shared/lib'
import { MatchCounter } from './search-count'
import { SearchPanelView } from './search-panel-view'

/** The views that open their search panel without the focus. */
const quiet = new WeakSet<EditorView>()

/** The open search panel of a view: whether its replace row shows. */
interface PanelHandle {
  replaceOpen: () => boolean
  showReplace: (open: boolean) => void
  field: (name: 'search' | 'replace') => HTMLInputElement | null
}
const panels = new WeakMap<EditorView, PanelHandle>()

/** Whether the search panel of a view is open with its replace row. */
export const replaceOpen = (view: EditorView) =>
  panels.get(view)?.replaceOpen() ?? false

/**
 * Shows or hides the replace row of the open search panel of a view, with no
 * change of the focus, as for a panel that comes back after a rebuild.
 */
export function showReplace(view: EditorView, open: boolean) {
  panels.get(view)?.showReplace(open)
}

/**
 * Opens the search panel with its replace row (the command Replace), or
 * shows the row of the open panel. A query takes the focus to the replace
 * field, and with no query the find field keeps it. A read-only editor has
 * no replace row.
 */
export function openReplacePanel(view: EditorView): boolean {
  if (view.state.readOnly) return false
  openSearchPanel(view)
  const panel = panels.get(view)
  if (!panel) return false
  panel.showReplace(true)
  const field = panel.field(
    getSearchQuery(view.state).search ? 'replace' : 'search',
  )
  field?.focus()
  field?.select()
  return true
}

/**
 * Opens the search panel and does not give it the focus, for a panel that
 * comes back after a rebuild of the view, when the focus was elsewhere.
 */
export function openSearchPanelQuietly(view: EditorView) {
  quiet.add(view)
  try {
    openSearchPanel(view)
  } finally {
    quiet.delete(view)
  }
}

/**
 * Makes the search panel of the editor: icon buttons and a count instead of
 * words, on the query and the commands of `@codemirror/search`.
 *
 * @returns A function for the `createPanel` option of `search`.
 */
export function createSearchPanel(platform: Platform) {
  return (view: EditorView): Panel => {
    const dom = document.createElement('div')
    dom.className = 'cm-vv-search'
    const root = createRoot(dom)
    let destroyed = false
    let replace = false
    const render = () => {
      if (destroyed) return
      const { from, to } = view.state.selection.main
      root.render(
        createElement(SearchPanelView, {
          view,
          platform,
          count: counter.count(from, to),
          replaceOpen: replace,
          onReplaceOpen: (open: boolean) => {
            replace = open
            render()
          },
        }),
      )
    }
    const handle: PanelHandle = {
      replaceOpen: () => replace && !view.state.readOnly,
      showReplace(open) {
        replace = open
        // The row exists when the caller gives it the focus.
        flushSync(render)
      },
      field: (name) => dom.querySelector(`input[name="${name}"]`),
    }
    panels.set(view, handle)
    const counter = new MatchCounter(render)
    counter.update(view.state)
    // The first render is synchronous, so that the field exists when the
    // panel mounts and takes the focus.
    flushSync(render)
    return {
      dom,
      top: true,
      mount() {
        if (quiet.has(view)) return
        const field = dom.querySelector<HTMLInputElement>('[main-field]')
        field?.focus()
        field?.select()
      },
      update(update) {
        // A control of the replace row goes away when the editor becomes
        // read-only. Move the focus to the find field before it does.
        if (update.state.readOnly && !update.startState.readOnly) {
          const active = dom.ownerDocument.activeElement
          if (
            active &&
            dom.contains(active) &&
            active.closest('[data-replace-row], [data-replace-toggle]')
          )
            dom.querySelector<HTMLInputElement>('[main-field]')?.focus()
        }
        const queryChanged = update.transactions.some((transaction) =>
          transaction.effects.some((effect) => effect.is(setSearchQuery)),
        )
        if (update.docChanged || queryChanged) counter.update(update.state)
        if (
          update.docChanged ||
          update.selectionSet ||
          queryChanged ||
          update.state.readOnly !== update.startState.readOnly
        )
          render()
      },
      destroy() {
        destroyed = true
        if (panels.get(view) === handle) panels.delete(view)
        counter.destroy()
        // Unmount after the current update, as React asks of a root that is in use.
        queueMicrotask(() => root.unmount())
      },
    }
  }
}
