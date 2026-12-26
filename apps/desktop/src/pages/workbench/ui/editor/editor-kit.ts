import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  redo,
  undo,
} from '@codemirror/commands'
import {
  bracketMatching,
  indentOnInput,
  indentUnit,
} from '@codemirror/language'
import { languageOf } from '../../model/languages'
import { editorKey, isAltGraph } from '../../model/shortcuts'
import { languages } from '@codemirror/language-data'
import { search, searchKeymap } from '@codemirror/search'
import {
  Compartment,
  EditorState,
  Prec,
  RangeSetBuilder,
  type Extension,
  type StateEffect,
} from '@codemirror/state'
import {
  Decoration,
  drawSelection,
  EditorView,
  highlightActiveLineGutter,
  highlightSpecialChars,
  highlightWhitespace,
  highlightTrailingWhitespace,
  keymap,
  lineNumbers,
  rectangularSelection,
  ViewPlugin,
  type Command,
  type DecorationSet,
  type KeyBinding,
  type ViewUpdate,
} from '@codemirror/view'
import type { Platform } from '@/shared/lib'
import {
  indentUnitText,
  tabSize,
  type Indent,
  type LineSeparator,
} from '@/shared/editor'
import { separatorExtension, separatorHistory } from '@/shared/editor'
import { editorTheme } from '@/shared/editor'
import type { Whitespace } from '../../model/settings'
import { createSearchPanel } from './search-panel'
import { redoDocument, undoDocument } from './shared-document'

/** The parts of an editor that change while it lives, as compartments. */
export interface Kit {
  language: Compartment
  indent: Compartment
  wrap: Compartment
  whitespace: Compartment
  access: Compartment
  scheme: Compartment
  /** The line separator of the state. */
  separator: Compartment
  /** The undo history, which a replacement of the text from the disk clears. */
  history: Compartment
  /** The key bindings, which follow the platform of the app. */
  keys: Compartment
  /** The search, with its panel. */
  search: Compartment
}

/** Makes the compartments of one editor, or of both sides of a diff. */
export function createKit(): Kit {
  return {
    language: new Compartment(),
    indent: new Compartment(),
    wrap: new Compartment(),
    whitespace: new Compartment(),
    access: new Compartment(),
    scheme: new Compartment(),
    separator: new Compartment(),
    history: new Compartment(),
    keys: new Compartment(),
    search: new Compartment(),
  }
}

const platformField = { macos: 'mac', windows: 'win', linux: 'linux' } as const

/**
 * Makes a keymap for the platform of the app, and not for the platform that
 * CodeMirror detects: `Mod-` becomes Command on macOS and Control on the
 * other platforms. A binding of another platform is left out.
 */
export function platformKeymap(
  bindings: readonly KeyBinding[],
  platform: Platform,
): KeyBinding[] {
  const prefix = platform === 'macos' ? 'Meta-' : 'Ctrl-'
  const result: KeyBinding[] = []
  for (const binding of bindings) {
    const key = binding[platformField[platform]] ?? binding.key
    if (!key) continue
    const copy: KeyBinding = { ...binding, key: key.replaceAll('Mod-', prefix) }
    delete copy.mac
    delete copy.win
    delete copy.linux
    result.push(copy)
  }
  return result
}

/** Whether the color scheme of the document is dark. */
export function isDarkScheme(): boolean {
  return document.documentElement.classList.contains('dark')
}

/** The color scheme of the document, for CodeMirror's `&dark` and `&light` rules. */
export function schemeExtension(): Extension {
  return EditorView.darkTheme.of(isDarkScheme())
}

// Limit decorations to visible text, even when Select all covers a large file.
function selectedWhitespace(view: EditorView) {
  const marks = new RangeSetBuilder<Decoration>()
  for (const visible of view.visibleRanges) {
    for (const range of view.state.selection.ranges) {
      const from = Math.max(visible.from, range.from)
      const to = Math.min(visible.to, range.to)
      if (from >= to) continue
      for (const match of view.state.doc
        .sliceString(from, to)
        .matchAll(/[ \t]/g)) {
        const at = from + match.index
        marks.add(at, at + 1, match[0] === '\t' ? tabMark : spaceMark)
      }
    }
  }
  return marks.finish()
}
const tabMark = Decoration.mark({ class: 'cm-highlightTab' })
const spaceMark = Decoration.mark({ class: 'cm-highlightSpace' })
const selectedSpaces = ViewPlugin.define(
  (view) => ({
    decorations: selectedWhitespace(view),
    update(update: ViewUpdate) {
      if (update.selectionSet || update.docChanged || update.viewportChanged)
        this.decorations = selectedWhitespace(update.view)
    },
  }),
  { decorations: (plugin) => plugin.decorations },
)

export function whitespaceExtension(mode: Whitespace): Extension {
  switch (mode) {
    case 'selection':
      return selectedSpaces
    case 'trailing':
      return highlightTrailingWhitespace()
    case 'all':
      return highlightWhitespace()
    case 'none':
      return []
  }
}

/** The indentation of the text: the unit of a level, and the width of a tab. */
export function indentExtension(indent: Indent, width?: number): Extension {
  return [
    indentUnit.of(
      width && indent.unit === ' ' ? ' '.repeat(width) : indentUnitText(indent),
    ),
    EditorState.tabSize.of(width ?? tabSize(indent)),
  ]
}

/**
 * The access to the content: whether it is read-only, and its name and
 * description for assistive technology. The content has a tab stop in both
 * cases, so that F6 and the Tab key reach it, also when it is read-only.
 */
export function accessExtension(options: {
  readOnly: boolean
  label: string
  describedBy: string
}): Extension {
  return [
    EditorState.readOnly.of(options.readOnly),
    EditorView.contentAttributes.of({
      'aria-label': options.label,
      'aria-describedby': options.describedBy,
      tabindex: '0',
    }),
  ]
}

/**
 * Loads the language of a file by its name.
 *
 * @returns The language, or an empty extension when no language fits the name or the language does not load.
 */
export async function loadLanguage(
  path: string,
  mode?: string,
): Promise<Extension> {
  const name = mode ?? languageOf(path)
  const description = languages.find((item) => item.name === name)
  if (!description) return []
  try {
    return await description.load()
  } catch {
    return []
  }
}

const selectedMark = Decoration.mark({ class: 'cm-vv-selected' })

/**
 * Marks the text of each selected range that shows. A diff has opaque
 * backgrounds on its changed lines, which hide the selection that CodeMirror
 * draws below the lines, so each range, not only the main one, is also a mark
 * on the text, above those backgrounds.
 */
const selectionMarks = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = this.build(view)
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.selectionSet || update.viewportChanged)
        this.decorations = this.build(update.view)
    }
    build(view: EditorView): DecorationSet {
      const builder = new RangeSetBuilder<Decoration>()
      for (const range of view.state.selection.ranges) {
        if (range.empty) continue
        for (const visible of view.visibleRanges) {
          const from = Math.max(range.from, visible.from)
          const to = Math.min(range.to, visible.to)
          if (from < to) builder.add(from, to, selectedMark)
        }
      }
      return builder.finish()
    }
  },
  { decorations: (plugin) => plugin.decorations },
)

const activeLineMark = Decoration.line({ class: 'cm-activeLine' })

/**
 * Marks the line of each cursor. A range with text selected marks no line,
 * so that the active line never hides the selection.
 */
const activeLine = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = this.build(view)
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.selectionSet || update.viewportChanged)
        this.decorations = this.build(update.view)
    }
    build(view: EditorView): DecorationSet {
      const builder = new RangeSetBuilder<Decoration>()
      let last = -1
      for (const range of view.state.selection.ranges) {
        if (!range.empty) continue
        const line = view.state.doc.lineAt(range.head)
        if (line.from > last) builder.add(line.from, line.from, activeLineMark)
        last = line.from
      }
      return builder.finish()
    }
  },
  { decorations: (plugin) => plugin.decorations },
)

/** What the editor calls when the user presses the save key. */
export interface EditorHooks {
  save: (view: EditorView) => boolean
  /** Called on each change of the document. */
  changed: (update: ViewUpdate) => void
}

/** Clicks each collapsed region of a diff that the view shows. */
export function expandUnchanged(view: EditorView): boolean {
  const regions = view.dom.querySelectorAll<HTMLElement>('.cm-collapsedLines')
  regions.forEach((region) => region.click())
  return regions.length > 0
}

/**
 * Clears the undo history of a view: the history of an old text does not
 * belong to a text that replaced it. It takes the history out of the state and
 * puts a new one in.
 */
export function clearHistory(view: EditorView, kit: Kit) {
  view.dispatch({ effects: kit.history.reconfigure([]) })
  view.dispatch({ effects: kit.history.reconfigure(history()) })
}

/** What differs between the editors that use the kit. */
export interface KitOptions {
  /** The editor is a side of a diff: it has the key that opens the collapsed regions. */
  diff?: boolean
  /** The line separator of the text. The default is LF. */
  separator?: LineSeparator
  /** A diff layout can start with the history of the previous layout. */
  initialHistory?: Extension
}

/**
 * The key that each editor handles: the last keydown in its content or in one
 * of its panels, such as the search.
 */
const lastKey = new WeakMap<EditorView, KeyboardEvent>()

/**
 * Records each keydown of the editor before a keymap runs: in the capture
 * phase on the root of the editor, so that it also sees a key in a panel,
 * which runs the keymaps with `runScopeHandlers`.
 */
const keyRecord = ViewPlugin.define((view) => {
  const record = (event: KeyboardEvent) => lastKey.set(view, event)
  view.dom.addEventListener('keydown', record, true)
  return {
    destroy: () => view.dom.removeEventListener('keydown', record, true),
  }
})

/**
 * A binding that runs only for a key without AltGr. AltGr makes text, never a
 * shortcut, as in the workbench: on Windows AltGr comes as Ctrl+Alt, and on
 * macOS and Linux CodeMirror reads a Ctrl+Alt letter by its key code, so that
 * AltGr+G of a German layout would run Mod-Alt-g.
 *
 * The `preventDefault` of the binding applies only to a key without AltGr,
 * so that the character of a key with AltGr reaches the text. As in
 * CodeMirror, it prevents the default of a key that the commands of the
 * binding do not take, and the next binding of the key still runs: on macOS,
 * Mod-Shift-z finds Mod-z first, which prevents and does not undo, and then
 * redoes.
 */
function textOnAltGraph({
  run,
  shift,
  any,
  preventDefault,
  ...binding
}: KeyBinding): KeyBinding {
  const guard = (event: KeyboardEvent | undefined, command: () => boolean) => {
    if (event && isAltGraph(event)) return false
    if (command()) return true
    if (preventDefault) {
      event?.preventDefault()
      if (binding.stopPropagation) event?.stopPropagation()
    }
    return false
  }
  const guarded =
    (command: Command = () => false): Command =>
    (view) =>
      guard(lastKey.get(view), () => command(view))
  return {
    ...binding,
    run: guarded(run),
    shift: shift && guarded(shift),
    any: any && ((view, event) => guard(event, () => any(view, event))),
  }
}

/** A keymap of the editor. Each binding follows {@link textOnAltGraph}. */
const editorKeymap = (bindings: readonly KeyBinding[]) =>
  keymap.of(bindings.map(textOnAltGraph))

/** A binding of a command of the table of the keys. */
function tableBinding(
  id: string,
  platform: Platform,
  run: Command,
): KeyBinding {
  return { key: editorKey(id, platform), preventDefault: true, run }
}

/**
 * The key bindings of the platform of the app: the commands of the editor in
 * the table of the keys, and the keymaps of CodeMirror. A key with AltGr runs
 * none of them.
 */
function keysExtension(
  platform: Platform,
  hooks: EditorHooks,
  options: KitOptions,
): Extension {
  return [
    keyRecord,
    Prec.highest(
      editorKeymap([
        tableBinding('save', platform, (view) => hooks.save(view)),
        ...(options.diff
          ? [tableBinding('expand-unchanged', platform, expandUnchanged)]
          : []),
      ]),
    ),
    editorKeymap(
      platformKeymap(
        [...defaultKeymap, ...documentKeymap, ...searchKeymap, indentWithTab],
        platform,
      ),
    ),
  ]
}

/**
 * The keys of the undo history, which undo and redo the document of the
 * editor: of each pane of its file (`shareDocument`).
 */
const documentKeymap = historyKeymap.map((binding) =>
  binding.run === undo
    ? { ...binding, run: undoDocument }
    : binding.run === redo
      ? { ...binding, run: redoDocument }
      : binding,
)

/**
 * The effects that make the keys and the search follow the platform of the
 * app. Dispatch them to each view of the kit when the platform changes: the
 * content, the selection, and the history stay.
 */
export function platformEffects(
  kit: Kit,
  platform: Platform,
  hooks: EditorHooks,
  options: KitOptions = {},
): StateEffect<unknown>[] {
  return [
    kit.keys.reconfigure(keysExtension(platform, hooks, options)),
    kit.search.reconfigure(
      search({ top: true, createPanel: createSearchPanel(platform) }),
    ),
  ]
}

/**
 * The editor keeps its selection each time it gets the focus, from a tab, Go
 * back, a shortcut or any other source.
 * A browser puts the caret at the start of an editable element that gets the
 * focus while the selection of the page is elsewhere. CodeMirror takes that
 * caret for the selection of the user when it reads it late, as on a busy
 * page, and it does not see that the selection of the page left the panel
 * while the panel was hidden, so it cannot always put its own selection back.
 * So the focus event gives the page the main selection of the state, before
 * CodeMirror reads the caret.
 */
const keepSelectionOnFocus = EditorView.domEventHandlers({
  focus(_event, view) {
    if (view.root.activeElement !== view.contentDOM) return
    const { anchor, head } = view.state.selection.main
    const from = view.domAtPos(anchor)
    const to = view.domAtPos(head)
    view.contentDOM.ownerDocument
      .getSelection()
      ?.setBaseAndExtent(from.node, from.offset, to.node, to.offset)
  },
})

/**
 * The extensions that both the code editor and the diff editor use.
 * Tab indents; Escape then Tab leaves the editor (WCAG 2.2 SC 2.1.2, built
 * into CodeMirror), and F6 is not bound, so that it reaches the window.
 */
export function editorExtensions(
  kit: Kit,
  platform: Platform,
  hooks: EditorHooks,
  options: KitOptions = {},
): Extension[] {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    kit.history.of([history(), options.initialHistory ?? []]),
    drawSelection(),
    keepSelectionOnFocus,
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    // As in VS Code: Alt+click (Option+click on macOS) adds a cursor, and
    // Shift+Alt with a drag selects a column in place of the selection.
    EditorView.clickAddsSelectionRange.of(
      (event) => event.altKey && !event.shiftKey,
    ),
    rectangularSelection({
      eventFilter: (event) =>
        event.altKey && event.shiftKey && event.button === 0,
    }),
    activeLine,
    ...(options.diff ? [selectionMarks] : []),
    kit.search.of(
      search({ top: true, createPanel: createSearchPanel(platform) }),
    ),
    kit.keys.of(keysExtension(platform, hooks, options)),
    kit.separator.of(separatorExtension(options.separator ?? '\n')),
    kit.language.of([]),
    kit.indent.of([]),
    kit.wrap.of([]),
    kit.whitespace.of([]),
    kit.access.of([]),
    kit.scheme.of(schemeExtension()),
    editorTheme,
    separatorHistory(kit.separator),
    // A change of the document, or of its separator alone, as an undo of a
    // revert makes, can change the dirty state.
    EditorView.updateListener.of((update) => {
      if (
        update.docChanged ||
        update.startState.lineBreak !== update.state.lineBreak
      )
        hooks.changed(update)
    }),
  ]
}
