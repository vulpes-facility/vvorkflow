import { queryOptions, skipToken } from '@tanstack/react-query'
import type { AppAbout } from '@/shared/api'
import { baseKeys } from './query-keys'

export type { AppAbout }

/** The query of the facts of the app, which the page reads before it opens the dialog. */
export const aboutQuery = (read?: () => Promise<AppAbout>) =>
  queryOptions<AppAbout>({
    queryKey: baseKeys.about,
    queryFn: read ?? skipToken,
    staleTime: Infinity,
    retry: false,
  })

/** The engine of the window, once it answered `hello`. */
export interface EngineAbout {
  /** Its release. An earlier engine does not tell it. */
  version?: string
  protocol: number
}

/**
 * The rows of About vvorkflow (`docs/architecture/workbench.md`, "Menus"):
 * each label with its value.
 */
export function aboutRows(
  app: AppAbout,
  engine: EngineAbout | undefined,
): [label: string, value: string][] {
  return [
    [
      'Version',
      (app.buildLabel ?? app.version) + (app.debug ? ' (debug build)' : ''),
    ],
    [
      'Engine',
      engine
        ? `${engine.version ?? 'Unknown release'}, protocol ${engine.protocol}`
        : 'Not connected',
    ],
    ['System', `${app.system}, ${app.arch}`],
    [
      'Web view',
      app.webviewVersion ? `${app.webview} ${app.webviewVersion}` : app.webview,
    ],
  ]
}

/** The facts of About vvorkflow as plain text, for a bug report. */
export function aboutText(app: AppAbout, engine: EngineAbout | undefined) {
  const [[, version], ...rows] = aboutRows(app, engine)
  return [
    `vvorkflow ${version}`,
    ...rows.map(([label, value]) => `${label}: ${value}`),
    app.license,
    app.copyright,
  ].join('\n')
}
