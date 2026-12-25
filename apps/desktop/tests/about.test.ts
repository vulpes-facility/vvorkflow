import { describe, expect, it } from 'vitest'
import {
  aboutRows,
  aboutText,
  type AppAbout,
} from '../src/pages/workbench/model/about.ts'

const app: AppAbout = {
  version: '0.19.0',
  debug: false,
  system: 'Windows 10.0.26100',
  arch: 'x86_64',
  webview: 'WebView2',
  webviewVersion: '143.0.3650.80',
  license: 'GNU Affero General Public License v3.0',
  copyright: 'Copyright (C) 2026 The authors',
  source: 'https://github.com/vulpes-facility/vvorkflow/tree/v0.19.0',
}

describe('About vvorkflow', () => {
  it('names the app, the engine of the window, the system and the web view', () => {
    expect(aboutRows(app, { version: '0.19.0', protocol: 19 })).toEqual([
      ['Version', '0.19.0'],
      ['Engine', '0.19.0, protocol 19'],
      ['System', 'Windows 10.0.26100, x86_64'],
      ['Web view', 'WebView2 143.0.3650.80'],
    ])
  })

  it('marks a debug build, an engine with no release, no engine, and a web view with no version', () => {
    const rows = aboutRows(
      { ...app, debug: true, webviewVersion: null },
      { protocol: 14 },
    )
    expect(rows[0]).toEqual(['Version', '0.19.0 (debug build)'])
    expect(rows[1]).toEqual(['Engine', 'Unknown release, protocol 14'])
    expect(rows[3]).toEqual(['Web view', 'WebView2'])
    expect(aboutRows(app, undefined)[1]).toEqual(['Engine', 'Not connected'])
  })

  it('shows and copies the app and engine build labels independently', () => {
    const build = { ...app, buildLabel: '0.19.0-dev.12+a1b2c3d', debug: true }
    const engine = { version: '0.19.0-dev.9+123abcd', protocol: 19 }
    expect(aboutRows(build, engine).slice(0, 2)).toEqual([
      ['Version', '0.19.0-dev.12+a1b2c3d (debug build)'],
      ['Engine', '0.19.0-dev.9+123abcd, protocol 19'],
    ])
    expect(aboutText(build, engine)).toContain(
      'vvorkflow 0.19.0-dev.12+a1b2c3d (debug build)\nEngine: 0.19.0-dev.9+123abcd, protocol 19',
    )
  })

  it('copies the facts as plain text for a bug report', () => {
    expect(aboutText(app, undefined)).toBe(
      [
        'vvorkflow 0.19.0',
        'Engine: Not connected',
        'System: Windows 10.0.26100, x86_64',
        'Web view: WebView2 143.0.3650.80',
        'GNU Affero General Public License v3.0',
        'Copyright (C) 2026 The authors',
      ].join('\n'),
    )
  })
})
