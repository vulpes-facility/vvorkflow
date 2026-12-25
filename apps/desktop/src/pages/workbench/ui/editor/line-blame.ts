import {
  Facet,
  StateEffect,
  StateField,
  type EditorState,
} from '@codemirror/state'
import {
  layer,
  ViewPlugin,
  type EditorView,
  type LayerMarker,
  type ViewUpdate,
} from '@codemirror/view'
import type { DockviewPanelApi } from 'dockview-react'
import type { Attribution } from '@/shared/api'
import type { GitSource } from '../../model/source-control'
import type { ChangeSource } from '../../model/changes'
import { commandName } from '../../model/shortcuts'

export interface BlameTarget {
  git: GitSource
  worktree: string
  panel: DockviewPanelApi
}

/** The space between the end of the line and the note. */
const GAP = 24
/** The note does not show in less room than this. */
const MIN_WIDTH = 48
/** The height of the note: the 24 px pointer target. */
const HEIGHT = 24

const show = StateEffect.define<Attribution | undefined>()

const lineOf = (state: EditorState) =>
  state.doc.lineAt(state.selection.main.head).number

/** What the editor does to show the line history of a note. */
const inspector = Facet.define<
  (info: Attribution) => void,
  ((info: Attribution) => void) | undefined
>({ combine: (values) => values[0] })

/**
 * Shows the line history of the note of the current line, if the editor has
 * one: the command `line-history` of the workbench, whose key is in the table
 * of the keys (`model/shortcuts.ts`).
 */
export function showLineHistory(view: EditorView): boolean {
  const info = view.state.field(note, false)
  const inspect = view.state.facet(inspector)
  if (info) inspect?.(info)
  return !!info && !!inspect
}

/** The note of the line of the main cursor, until the text or that line changes. */
const note = StateField.define<Attribution | undefined>({
  create: () => undefined,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(show)) return effect.value
    return tr.docChanged || lineOf(tr.startState) !== lineOf(tr.state)
      ? undefined
      : value
  },
})

class LineNote implements LayerMarker {
  readonly info: Attribution
  readonly inspect: (info: Attribution) => void
  readonly shortcut: string
  readonly left: number
  readonly top: number
  readonly width: number
  constructor(
    info: Attribution,
    inspect: (info: Attribution) => void,
    shortcut: string,
    left: number,
    top: number,
    width: number,
  ) {
    this.info = info
    this.inspect = inspect
    this.shortcut = shortcut
    this.left = left
    this.top = top
    this.width = width
  }

  eq(other: LineNote) {
    return (
      other.info === this.info &&
      other.left === this.left &&
      other.top === this.top &&
      other.width === this.width
    )
  }

  update(node: HTMLElement, previous: LineNote) {
    if (previous.info !== this.info) return false
    this.place(node)
    return true
  }

  private place(node: HTMLElement) {
    node.style.left = this.left + 'px'
    node.style.top = this.top + 'px'
    node.style.maxWidth = this.width + 'px'
  }

  draw() {
    const { author, time, commit, summary, branch, contains } = this.info
    const node = document.createElement('div')
    // Keep the focus and the selection in the editor.
    node.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
    })
    node.addEventListener('click', () => this.inspect(this.info))
    node.dataset.pointerTarget = ''
    node.className =
      'cm-line-blame flex h-6 cursor-pointer items-center gap-3 overflow-hidden font-sans text-xs whitespace-nowrap text-muted-foreground hover:underline'
    const date = new Date(time * 1000).toLocaleString(undefined, {
      dateStyle: 'short',
      timeStyle: 'short',
    })
    const field = (value: string, className: string) => {
      const span = document.createElement('span')
      span.className = 'min-w-0 truncate ' + className
      span.textContent = value
      node.append(span)
    }
    if (commit) {
      field(author, 'max-w-48 font-medium')
      field(date, 'tabular-nums')
      field(commit.slice(0, 8), 'font-mono')
    } else {
      field('Uncommitted', 'font-medium')
    }
    field('On ' + branch, 'max-w-56')
    node.title = [
      ...(commit
        ? [
            summary,
            author,
            date,
            commit,
            'Current branch: ' + branch,
            'Local branches containing this commit: ' +
              (contains.join(', ') || 'none'),
          ]
        : ['Uncommitted', 'Current branch: ' + branch]),
      // The command has no default key: Ctrl+Shift+B runs a build in VS Code.
      commandName('line-history') + (this.shortcut ? ': ' + this.shortcut : ''),
    ].join('\n')
    this.place(node)
    return node
  }
}

/**
 * Draws the note in a layer above the text, outside the content of the
 * editor, so it never moves the cursor, a line or a click, never widens the
 * scroll area, and never touches an IME composition. The note starts after
 * the end of the line and ends at the right edge of the text area.
 */
function noteLayer(inspect: (info: Attribution) => void, shortcut: string) {
  return layer({
    above: true,
    class: 'cm-line-blame-layer',
    update: (update) =>
      update.state.field(note) !== update.startState.field(note) ||
      update.selectionSet ||
      update.docChanged ||
      update.viewportChanged,
    markers(view) {
      const info = view.state.field(note)
      if (!info) return []
      const line = view.state.doc.lineAt(view.state.selection.main.head)
      const end = view.coordsAtPos(line.to, -1)
      if (!end) return []
      // The origin of a layer, as CodeMirror places its own markers.
      const { scrollDOM, scaleX, scaleY } = view
      const scroller = scrollDOM.getBoundingClientRect()
      const originX = scroller.left - scrollDOM.scrollLeft * scaleX
      const originY = scroller.top - scrollDOM.scrollTop * scaleY
      const left = (end.right - originX) / scaleX + GAP
      // Stop at the visible edge, and inside the text, so the scroll width stays.
      const right =
        (Math.min(
          view.contentDOM.getBoundingClientRect().right,
          scroller.left + scrollDOM.clientWidth * scaleX,
        ) -
          originX) /
        scaleX
      if (right - left < MIN_WIDTH) return []
      const block = view.lineBlockAt(line.from)
      const top =
        (view.documentTop - originY) / scaleY +
        block.top +
        (block.height - HEIGHT) / 2
      return [new LineNote(info, inspect, shortcut, left, top, right - left)]
    },
  })
}

/** Listen only while this editor lives. A newer selection or a worktree
 * event invalidates the result immediately, including an in-flight read.
 * `shortcut` is the key of the line history that the tooltip shows. */
export function lineBlame(
  { git, worktree, panel }: BlameTarget,
  path: string,
  changes: ChangeSource | undefined,
  inspect: (info: Attribution) => void,
  snapshot: () => { version: string; contents?: string },
  shortcut: string,
) {
  return [
    note,
    inspector.of(inspect),
    noteLayer(inspect, shortcut),
    ViewPlugin.fromClass(
      class {
        private generation = 0
        private timer?: ReturnType<typeof setTimeout>
        private visibility
        private unsubscribe
        private view: EditorView
        constructor(view: EditorView) {
          this.view = view
          view.contentDOM.addEventListener(
            'compositionend',
            this.endComposition,
          )
          this.visibility = panel.onDidVisibilityChange(() => this.refresh())
          this.unsubscribe = changes?.subscribe((event) => {
            if (
              event.worktree === worktree &&
              (!event.paths || event.paths.includes(path))
            )
              this.refresh()
          })
          this.queue()
        }
        private endComposition = () => this.queue()
        private refresh() {
          this.queue()
          if (this.view.state.field(note))
            this.view.dispatch({ effects: show.of(undefined) })
        }
        private queue() {
          clearTimeout(this.timer)
          const ticket = ++this.generation
          if (!panel.isVisible) return
          this.timer = setTimeout(() => {
            if (this.view.compositionStarted || ticket !== this.generation)
              return
            const { doc, selection } = this.view.state
            const line = doc.lineAt(selection.main.head)
            if (!line.length && line.number === doc.lines) return
            const { version, contents } = snapshot()
            void git
              .blame(worktree, path, line.number, version, contents)
              .then((result) => {
                // compositionend asks again for an answer that comes
                // during a composition.
                if (
                  ticket === this.generation &&
                  panel.isVisible &&
                  !this.view.compositionStarted
                )
                  this.view.dispatch({ effects: show.of(result) })
              })
              .catch(() => {
                /* A missing repository or file must not block editing. */
              })
          }, 220)
        }
        update(update: ViewUpdate) {
          if (
            update.docChanged ||
            lineOf(update.state) !== lineOf(update.startState)
          )
            this.queue()
        }
        destroy() {
          this.generation++
          clearTimeout(this.timer)
          this.view.contentDOM.removeEventListener(
            'compositionend',
            this.endComposition,
          )
          this.visibility.dispose()
          this.unsubscribe?.()
        }
      },
    ),
  ]
}
