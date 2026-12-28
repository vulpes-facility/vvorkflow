import { describe, expect, it, vi } from 'vitest'
import type { PaletteSource } from '../src/pages/workbench/model/commands.ts'
import { languageChoices } from '../src/pages/workbench/model/languages.ts'
import {
  paletteSource,
  type PaletteInputs,
} from '../src/pages/workbench/model/palette-source.ts'
import type { WorkspaceGroup } from '../src/pages/workbench/model/workspace-list.ts'

const base: PaletteInputs = { commands: [], platform: 'windows' }

const choicesOf = (source: PaletteSource | undefined) =>
  source && 'choices' in source ? source.choices : undefined

describe('the source of the command palette', () => {
  it('shows nothing until a command asks for a list', () => {
    expect(paletteSource(base)).toBeUndefined()
  })

  it('lists the commands for the platform', () => {
    const commands = [{ id: 'save', name: 'Save', run: () => {} }]
    expect(
      paletteSource({ ...base, kind: 'commands', commands, platform: 'macos' }),
    ).toEqual({ commands, platform: 'macos' })
  })

  it('opens in Quick Open only a file of an open worktree, and shows nothing with no file list', () => {
    expect(paletteSource({ ...base, kind: 'files' })).toBeUndefined()
    const open = vi.fn()
    const list = vi.fn()
    const source = paletteSource({
      ...base,
      kind: 'files',
      files: { source: 'engine', worktrees: ['/w'], list, open },
    })
    const files = source && 'files' in source ? source.files : undefined
    expect(files).toMatchObject({
      source: 'engine',
      worktrees: ['/w'],
      list,
    })
    files?.open('/other', 'a.ts')
    expect(open).not.toHaveBeenCalled()
    files?.open('/w', 'a.ts')
    expect(open).toHaveBeenCalledWith('/w', 'a.ts')
  })

  it('starts Switch workspace at the workspace of this window, and switches to the chosen one', () => {
    expect(paletteSource({ ...base, kind: 'workspaces' })).toBeUndefined()
    const entry = (key: string, window?: 'this' | 'other') => ({
      key,
      name: key,
      path: '/' + key,
      file: false,
      terminals: 0,
      window,
    })
    const local: WorkspaceGroup = {
      engine: null,
      current: true,
      entries: [entry('one', 'other'), entry('two', 'this')],
    }
    const switchTo = vi.fn()
    const choices = choicesOf(
      paletteSource({
        ...base,
        kind: 'workspaces',
        workspaces: {
          groups: [local],
          engineName: () => 'Local',
          switchTo,
        },
      }),
    )
    expect(choices?.label).toBe('Switch workspace')
    expect(choices?.options.map((option) => option.name)).toEqual([
      'one',
      'two',
    ])
    expect(choices?.value).toBe(choices?.options[1]?.id)
    choices?.choose(choices.options[0]!.id)
    expect(switchTo).toHaveBeenCalledWith(local, local.entries[0])
    choices?.choose('missing')
    expect(switchTo).toHaveBeenCalledTimes(1)
  })

  it('offers the automatic language of the file first, then each mode, and keeps the choice of the tab', () => {
    expect(paletteSource({ ...base, kind: 'language' })).toBeUndefined()
    const choose = vi.fn()
    const choices = choicesOf(
      paletteSource({
        ...base,
        kind: 'language',
        language: { path: 'src/a.ts', language: 'Rust', choose },
      }),
    )
    expect(choices?.label).toBe('Language mode')
    expect(choices?.value).toBe('Rust')
    expect(choices?.options[0]).toEqual({
      id: '',
      name: 'Automatic (TypeScript)',
    })
    expect(choices?.options.slice(1)).toEqual(languageChoices)
    choices?.choose('Go')
    expect(choose).toHaveBeenCalledWith('Go')
    const automatic = choicesOf(
      paletteSource({
        ...base,
        kind: 'language',
        language: {
          path: 'notes.txt2',
          associations: { txt2: 'Markdown' },
          choose,
        },
      }),
    )
    expect(automatic?.value).toBe('')
    expect(automatic?.options[0]?.name).toBe('Automatic (Markdown)')
  })
})
