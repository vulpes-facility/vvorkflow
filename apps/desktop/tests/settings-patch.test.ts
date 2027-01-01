import { describe, expect, it } from 'vitest'
import {
  applySettingsPatch,
  DEFAULT_SETTINGS,
  settingsPatch,
  type Settings,
} from '@/pages/workbench/model/settings'

const command = (program: string) => ({ program, args: [] })

const base: Settings = {
  ...DEFAULT_SETTINGS,
  terminalProfile: 'bash',
  agentCommands: { 'a:codex': command('codex'), 'b:codex': command('codex') },
  hotkeys: { 'go-back': 'ctrl+-' },
}

// A window sends only what it changed, which the app core applies to the
// settings of now (docs/architecture/workbench.md, "Settings", rule 2).
describe('the change of the settings that a window sends', () => {
  it('has only the settings that changed, and the changed entries of a map', () => {
    expect(settingsPatch(base, { ...base })).toEqual({})
    expect(
      settingsPatch(base, {
        ...base,
        pagerAgentGrouping: 'machine',
        terminalProfile: null,
        agentCommands: {
          'a:codex': command('codex'),
          'b:claude': command('claude'),
        },
        hotkeys: {},
      }),
    ).toEqual({
      pagerAgentGrouping: 'machine',
      terminalProfile: null,
      agentCommands: { 'b:codex': null, 'b:claude': command('claude') },
      hotkeys: { 'go-back': null },
    })
  })

  // The app core forgot engine `a` while this window kept its older copy.
  it('keeps out what another window or the app core changed since', () => {
    const now: Settings = {
      ...base,
      agentCommands: { 'b:codex': command('codex') },
    }
    const shown = { ...base, pagerAgentGrouping: 'none' as const }
    const kept = applySettingsPatch(now, settingsPatch(base, shown))
    expect(Object.keys(kept.agentCommands ?? {})).toEqual(['b:codex'])
  })

  it('gives a setting its default for null', () => {
    const kept = applySettingsPatch(
      { ...base, previewTabs: false },
      {
        previewTabs: null,
        terminalProfile: null,
      },
    )
    expect(kept.previewTabs).toBe(true)
    expect(kept.terminalProfile).toBeNull()
  })
})

describe('the same settings in another order', () => {
  it('compares an agent command by value', () => {
    const shown = {
      ...base,
      agentCommands: {
        'a:codex': { args: [], program: 'codex' },
        'b:codex': command('codex'),
      },
    }
    expect(settingsPatch(base, shown)).toEqual({})
  })

  it('gives an empty map for a map that the patch takes away, as the app core does', () => {
    const kept = applySettingsPatch(base, {
      hotkeys: null,
      agentCommands: null,
      associations: null,
    })
    expect(kept.hotkeys).toEqual({})
    expect(kept.agentCommands).toEqual({})
    expect(kept.associations).toEqual({})
  })
})

it('an ordinary settings edit cannot replace Explorer choices from another window', () => {
  const stale = {
    ...base,
    explorerViews: [
      {
        engine: 'local',
        workspace: '/ws',
        repository: 'repo',
        rows: [{ path: '/app', hidden: true }],
      },
    ],
  }
  expect(settingsPatch(stale, { ...base, editorTabSize: 6 })).toEqual({
    editorTabSize: 6,
  })
  expect(settingsPatch(base, stale)).toEqual({})
})
