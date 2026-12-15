import { StateEffect } from '@codemirror/state'
import {
  Decoration,
  ViewPlugin,
  WidgetType,
  type EditorView,
  type ViewUpdate,
  type DecorationSet,
} from '@codemirror/view'
import type { DockviewPanelApi } from 'dockview-react'
import type { Attribution } from '@/shared/api'
import type { GitSource } from '../../model/source-control'
import type { ChangeSource } from '../../model/changes'

export interface BlameTarget {
  git: GitSource
  worktree: string
  panel: DockviewPanelApi
}

const show = StateEffect.define<Attribution | undefined>()

class LineNote extends WidgetType {
  readonly info: Attribution
  readonly inspect: (info: Attribution) => void
  constructor(info: Attribution, inspect: (info: Attribution) => void) {
    super()
    this.inspect = inspect
    this.info = info
  }

  toDOM() {
    const { author, time, commit, summary, branch, contains } = this.info
    const node = document.createElement('button')
    node.type = 'button'
    node.addEventListener('mousedown', (e) => e.preventDefault())
    node.addEventListener('click', () => this.inspect(this.info))
    node.className =
      'cm-line-blame -my-1 ml-6 inline-flex min-h-6 cursor-pointer hover:underline items-center gap-3 align-middle font-sans text-xs whitespace-nowrap text-muted-foreground select-none'
    const date = new Date(time * 1000).toLocaleString(undefined, {
      dateStyle: 'short',
      timeStyle: 'short',
    })
    const field = (value: string, className: string) => {
      const span = document.createElement('span')
      span.className = className
      span.textContent = value
      node.append(span)
    }
    if (commit) {
      field(author, 'max-w-48 truncate font-medium')
      field(date, 'tabular-nums')
      field(commit.slice(0, 8), 'font-mono')
    } else {
      field('Uncommitted', 'font-medium')
    }
    field('On ' + branch, 'max-w-56 truncate')
    node.title = commit
      ? [
          summary,
          author,
          date,
          commit,
          'Current branch: ' + branch,
          'Local branches containing this commit: ' +
            (contains.join(', ') || 'none'),
        ].join('\n')
      : 'Uncommitted\nCurrent branch: ' + branch
    return node
  }
}

/** Listen only while this editor lives. A newer selection or a worktree
 * event invalidates the result immediately, including an in-flight read. */
export function lineBlame(
  { git, worktree, panel }: BlameTarget,
  path: string,
  changes: ChangeSource | undefined,
  inspect: (info: Attribution) => void,
  snapshot: () => { version: string; contents?: string },
) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet = Decoration.none
      private generation = 0
      private timer?: ReturnType<typeof setTimeout>
      private visibility
      private unsubscribe
      private view: EditorView
      constructor(view: EditorView) {
        this.view = view
        view.contentDOM.addEventListener('compositionend', this.endComposition)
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
        if (this.decorations.size)
          this.view.dispatch({ effects: show.of(undefined) })
      }
      private queue() {
        clearTimeout(this.timer)
        const ticket = ++this.generation
        if (!panel.isVisible) return
        this.timer = setTimeout(() => {
          if (this.view.composing || ticket !== this.generation) return
          const { doc, selection } = this.view.state
          const line = doc.lineAt(selection.main.head)
          if (!line.length && line.number === doc.lines) return
          const { version, contents } = snapshot()
          void git
            .blame(worktree, path, line.number, version, contents)
            .then((result) => {
              if (ticket === this.generation && panel.isVisible)
                this.view.dispatch({ effects: show.of(result) })
            })
            .catch(() => {
              /* A missing repository or file must not block editing. */
            })
        }, 220)
      }
      update(update: ViewUpdate) {
        const { state, startState } = update
        const line = state.doc.lineAt(state.selection.main.head)
        if (
          update.docChanged ||
          line.number !==
            startState.doc.lineAt(startState.selection.main.head).number
        ) {
          this.decorations = Decoration.none
          this.queue()
        }
        for (const transaction of update.transactions)
          for (const effect of transaction.effects) {
            if (effect.is(show)) {
              this.decorations = effect.value
                ? Decoration.set([
                    Decoration.widget({
                      widget: new LineNote(effect.value, inspect),
                      side: 1,
                    }).range(line.to),
                  ])
                : Decoration.none
            }
          }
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
    { decorations: (plugin) => plugin.decorations },
  )
}
