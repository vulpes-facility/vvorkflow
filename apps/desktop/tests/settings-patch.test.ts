import { describe, expect, it } from 'vitest'
import {
  applySettingsPatch,
  DEFAULT_SETTINGS,
  settingsPatch,
  type Settings,
} from '@/pages/workbench/model/settings'

const approval = (engine: string, path: string) => ({
  engine,
  project: '/code/app',
  path,
})
const command = (program: string) => ({ program, args: [] })

const base: Settings = {
  ...DEFAULT_SETTINGS,
  terminalProfile: 'bash',
  approvedWorktrees: [
    approval('a', '/code/app-a'),
    approval('b', '/code/app-b'),
  ],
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

  it('names each approval to add or to take away, never the whole list', () => {
    expect(
      settingsPatch(base, {
        ...base,
        approvedWorktrees: [
          approval('b', '/code/app-b'),
          approval('b', '/code/app-fix'),
        ],
      }),
    ).toEqual({
      approvedWorktrees: {
        add: [approval('b', '/code/app-fix')],
        remove: [approval('a', '/code/app-a')],
      },
    })
  })

  // The app core forgot engine `a` while this window kept its older copy.
  it('keeps out what another window or the app core changed since', () => {
    const now: Settings = {
      ...base,
      approvedWorktrees: [approval('b', '/code/app-b')],
      agentCommands: { 'b:codex': command('codex') },
    }
    const shown = { ...base, pagerAgentGrouping: 'none' as const }
    const added = {
      ...base,
      approvedWorktrees: [
        ...base.approvedWorktrees!,
        approval('b', '/code/app-fix'),
      ],
    }
    for (const next of [shown, added]) {
      const kept = applySettingsPatch(now, settingsPatch(base, next))
      expect(
        kept.approvedWorktrees?.map((entry) => entry.engine),
      ).not.toContain('a')
      expect(Object.keys(kept.agentCommands ?? {})).toEqual(['b:codex'])
    }
  })

  it('gives a setting its default for null, and adds an approval once', () => {
    const kept = applySettingsPatch(
      { ...base, previewTabs: false },
      {
        previewTabs: null,
        terminalProfile: null,
        approvedWorktrees: { add: [approval('a', '/code/app-a')] },
      },
    )
    expect(kept.previewTabs).toBe(true)
    expect(kept.terminalProfile).toBeNull()
    expect(kept.approvedWorktrees).toEqual(base.approvedWorktrees)
  })
})

describe('the same settings in another order', () => {
  // The app core compares an approval by its engine, project and path.
  it('gives no change and no second approval for the same approval', () => {
    const reordered = {
      path: '/code/app-b',
      project: '/code/app',
      engine: 'b',
    }
    const shown = {
      ...base,
      approvedWorktrees: [approval('a', '/code/app-a'), reordered],
      agentCommands: {
        'a:codex': { args: [], program: 'codex' },
        'b:codex': command('codex'),
      },
    }
    expect(settingsPatch(base, shown)).toEqual({})
    expect(
      applySettingsPatch(base, { approvedWorktrees: { add: [reordered] } })
        .approvedWorktrees,
    ).toEqual(base.approvedWorktrees)
    expect(
      applySettingsPatch(base, { approvedWorktrees: { remove: [reordered] } })
        .approvedWorktrees,
    ).toEqual([approval('a', '/code/app-a')])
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
