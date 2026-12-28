import { describe, expect, it } from 'vitest'
import {
  engineStatus,
  pairedDevicesNotice,
} from '../src/pages/workbench/model/engines'

describe('the engine item of the status bar', () => {
  it('names the engine of the window and its release', () => {
    expect(engineStatus('Local engine', '0.20.0', undefined)).toEqual({
      label: 'Local engine',
      description: 'Engine v0.20.0',
    })
  })

  it('tells the engine of the app before the engine tells its release', () => {
    expect(engineStatus('Workstation', undefined, undefined)).toEqual({
      label: 'Workstation',
      description: 'the engine of the app',
    })
  })

  it('keeps the active terminal release before the remote update commands', () => {
    expect(engineStatus('Build box', '0.20.0', '0.19.0', true)).toEqual({
      label: 'Build box · v0.19.0',
      description: [
        'Engine v0.19.0',
        'Server update available',
        'Linux user service',
        'vvorkflow-server update check',
        'vvorkflow-server update apply',
      ].join('\n'),
    })
  })

  it('shows the release of the earlier engine of the active terminal', () => {
    expect(engineStatus('Local engine', '0.20.0', '0.19.0')).toEqual({
      label: 'Local engine · v0.19.0',
      description: 'Engine v0.19.0',
    })
    expect(engineStatus('Local engine', undefined, '0.19.0')).toEqual({
      label: 'Local engine · v0.19.0',
      description: 'Engine v0.19.0',
    })
  })
})

describe('the notice of the paired devices', () => {
  it('shows a trust file that the app core cannot read as a state of the engine', () => {
    const message = 'The app cannot read the paired devices: expected value'
    expect(
      pairedDevicesNotice({
        engines: [],
        current: null,
        pairedProblem: message,
      }),
    ).toEqual({ source: 'Engine', message, level: 'state' })
    expect(pairedDevicesNotice({ engines: [], current: null })).toBeUndefined()
    expect(pairedDevicesNotice(undefined)).toBeUndefined()
  })
})
