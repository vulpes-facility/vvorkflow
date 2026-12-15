import { Chunk } from '@codemirror/merge'
import { Text, StateEffect, StateField } from '@codemirror/state'
import {
  gutter,
  GutterMarker,
  ViewPlugin,
  type ViewUpdate,
  type EditorView,
} from '@codemirror/view'
import type { ChangeSource } from '../../model/changes'
import type { BlameTarget } from './line-blame'

class Mark extends GutterMarker {
  readonly symbol: string
  readonly elementClass: string
  constructor(symbol: string, color: string) {
    super()
    this.symbol = symbol
    this.elementClass = color + ' cursor-pointer font-bold'
  }
  toDOM() {
    const element = document.createElement('span')
    element.textContent = this.symbol
    element.title = 'Open changes against HEAD'
    return element
  }
}
const added = new Mark('+', 'text-git-added')
const removed = new Mark('−', 'text-git-deleted')
const modified = new Mark('~', 'text-git-modified')
const updateMarks = StateEffect.define<readonly Chunk[]>()
const marks = StateField.define<readonly Chunk[]>({
  create: () => [],
  update: (value, tr) => {
    for (const effect of tr.effects)
      if (effect.is(updateMarks)) return effect.value
    return tr.docChanged ? [] : value
  },
})

function marker(view: EditorView, from: number) {
  const chunks = view.state.field(marks)
  let low = 0,
    high = chunks.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (chunks[mid]!.fromB <= from) low = mid + 1
    else high = mid
  }
  const last = chunks.at(-1)
  if (
    last &&
    last.fromB > view.state.doc.length &&
    from === view.state.doc.line(view.state.doc.lines).from
  )
    return removed
  const chunk = chunks[low - 1]
  if (!chunk) return null
  if (chunk.fromB === from && chunk.toB === from) return removed
  if (from >= chunk.toB) return null
  return chunk.fromA === chunk.toA ? added : modified
}

export function changedLines(
  { git, worktree, panel }: BlameTarget,
  path: string,
  changes: ChangeSource | undefined,
  open: () => void,
) {
  return [
    marks,
    gutter({
      class: 'cm-changed-lines',
      initialSpacer: () => modified,
      lineMarker: (view, line) => marker(view, line.from),
      lineMarkerChange: (u) =>
        u.state.field(marks) !== u.startState.field(marks),
      domEventHandlers: {
        click: (view, line, event) => {
          if (
            !(event instanceof MouseEvent) ||
            event.button !== 0 ||
            !marker(view, line.from)
          )
            return false
          event.preventDefault()
          open()
          return true
        },
      },
    }),
    ViewPlugin.fromClass(
      class {
        private view: EditorView
        private head?: Text
        private ticket = 0
        private timer?: ReturnType<typeof setTimeout>
        private visibility
        private stop
        constructor(view: EditorView) {
          this.view = view
          this.visibility = panel.onDidVisibilityChange(() => this.read())
          this.stop = changes?.subscribe((event) => {
            if (event.worktree === worktree && !event.paths) this.read()
          })
          this.read()
        }
        private read() {
          const ticket = ++this.ticket
          this.head = undefined
          if (!panel.isVisible) return
          void git
            .snapshot(worktree, path, 'HEAD')
            .then((file) => {
              if (this.ticket !== ticket) return
              this.head = Text.of((file?.text ?? '').split(/\r\n?|\n/))
              this.queue()
            })
            .catch(() => {
              if (this.ticket === ticket)
                this.view.dispatch({ effects: updateMarks.of([]) })
            })
        }
        private queue() {
          clearTimeout(this.timer)
          this.timer = setTimeout(() => {
            if (!this.head || !panel.isVisible) return
            const chunks = Chunk.build(this.head, this.view.state.doc, {
              scanLimit: 500,
              timeout: 40,
            })
            this.view.dispatch({ effects: updateMarks.of(chunks) })
          }, 150)
        }
        update(u: ViewUpdate) {
          if (u.docChanged) this.queue()
        }
        destroy() {
          this.ticket++
          clearTimeout(this.timer)
          this.stop?.()
          this.visibility.dispose()
        }
      },
    ),
  ]
}
