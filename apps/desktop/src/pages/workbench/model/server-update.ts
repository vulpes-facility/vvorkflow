/** The signed Linux updater accepts stable releases only. A build label
 * is for display and cannot supply either version. */
function release(version?: string) {
  if (
    !version ||
    version.length > 20 ||
    !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)
  )
    return
  const parts = version.split('.').map(Number)
  return parts.every(Number.isSafeInteger) ? parts : undefined
}

/** A comparison of the current greeting and the installed desktop. It
 * makes no claim about the latest release on the network. */
export function serverUpdateAvailable(
  remote: string | null | undefined,
  engine?: string,
  app?: string,
) {
  if (!remote) return false
  const server = release(engine)
  const desktop = release(app)
  if (!server || !desktop) return false
  for (let i = 0; i < server.length; i++) {
    if (server[i] !== desktop[i]) return server[i] < desktop[i]
  }
  return false
}

export const updateTitle = 'Server update available'
export const serverCommands = [
  'vvorkflow-server update check',
  'vvorkflow-server update apply',
]
