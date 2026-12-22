import { describe, expect, it } from 'vitest'
import {
  aboutRows,
  aboutText,
  type AppAbout,
} from '../src/pages/workbench/model/about.ts'

const app: AppAbout = {
  version: '0.16.0',
  debug: false,
  system: 'Windows 10.0.26100',
  arch: 'x86_64',
  webview: 'WebView2',
  webviewVersion: '143.0.3650.80',
  license: 'MIT License',
  copyright: 'Copyright (c) 2026 The authors',
}

describe('About vvorkflow', () => {
  it('names the app, the engine of the window, the system and the web view', () => {
    expect(aboutRows(app, { version: '0.16.0', protocol: 15 })).toEqual([
      ['Version', '0.16.0'],
      ['Engine', '0.16.0, protocol 15'],
      ['System', 'Windows 10.0.26100, x86_64'],
      ['Web view', 'WebView2 143.0.3650.80'],
    ])
  })

  it('marks a debug build, an engine with no release, no engine, and a web view with no version', () => {
    const rows = aboutRows(
      { ...app, debug: true, webviewVersion: null },
      { protocol: 14 },
    )
    expect(rows[0]).toEqual(['Version', '0.16.0 (debug build)'])
    expect(rows[1]).toEqual(['Engine', 'Unknown release, protocol 14'])
    expect(rows[3]).toEqual(['Web view', 'WebView2'])
    expect(aboutRows(app, undefined)[1]).toEqual(['Engine', 'Not connected'])
  })

  it('copies the facts as plain text for a bug report', () => {
    expect(aboutText(app, undefined)).toBe(
      [
        'vvorkflow 0.16.0',
        'Engine: Not connected',
        'System: Windows 10.0.26100, x86_64',
        'Web view: WebView2 143.0.3650.80',
        'MIT License',
        'Copyright (c) 2026 The authors',
      ].join('\n'),
    )
  })
})
