import type { AppAbout } from '../src/pages/workbench'

/** The facts of a development build of the app on Windows. */
export const sampleAbout = async (): Promise<AppAbout> => ({
  version: '0.19.0',
  buildLabel: '0.19.0-dev.12+a1b2c3d',
  debug: false,
  system: 'Windows 10.0.26100',
  arch: 'x86_64',
  webview: 'WebView2',
  webviewVersion: '143.0.3650.80',
  license: 'GNU Affero General Public License v3.0',
  copyright: 'Copyright (C) 2026 Chan-yeong Kang',
  source: 'https://github.com/vulpes-facility/vvorkflow/tree/a1b2c3d',
})
