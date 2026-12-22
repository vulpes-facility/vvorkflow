import type { AppAbout } from '../src/pages/workbench'

/** The facts of a release build of the app on Windows. */
export const sampleAbout = async (): Promise<AppAbout> => ({
  version: '0.16.0',
  debug: false,
  system: 'Windows 10.0.26100',
  arch: 'x86_64',
  webview: 'WebView2',
  webviewVersion: '143.0.3650.80',
  license: 'MIT License',
  copyright: 'Copyright (c) 2026 The vvorkflow authors',
})
