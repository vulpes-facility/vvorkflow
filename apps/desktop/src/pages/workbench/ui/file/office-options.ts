/** No remote font sources, media player, plug-ins or document-defined URLs.
 * The parser uses a worker even when WebKit draws onto a DOM canvas. */
const MiB = 1024 * 1024
export function officeOptions() {
  const mode: 'main' | 'worker' =
    typeof OffscreenCanvas === 'undefined' ? 'main' : 'worker'
  return {
    mode,
    fonts: [],
    workerTimeoutMs: 15000,
    resourceLimits: {
      maxArchiveEntryBytes: 16 * MiB,
      maxTotalInflatedBytes: 64 * MiB,
      maxArchiveEntries: 4096,
    },
    xlsxWorksheetLimits: {
      maxRows: 100000,
      maxCells: 250000,
      maxOwnedUtf8Bytes: 32 * MiB,
      maxJsonBytes: 64 * MiB,
    },
  }
}

export const imageResources = {
  resolution: 'display',
  decodedByteBudget: 32 * MiB,
} as const

/** Transfer only a disposable copy to the worker. A hidden tab, a new
 * snapshot and a cancelled open must also release a late result. */
export async function loadOffice<T extends { destroy(): void }>(
  data: Uint8Array,
  signal: AbortSignal,
  load: (bytes: ArrayBuffer) => Promise<T>,
) {
  signal.throwIfAborted()
  try {
    const reader = await load(data.slice().buffer)
    if (signal.aborted) reader.destroy()
    else
      signal.addEventListener('abort', () => reader.destroy(), { once: true })
    signal.throwIfAborted()
    return reader
  } catch (reason) {
    if (signal.aborted) throw reason
    if (
      reason instanceof Error &&
      reason.message.includes('The Office worker has no policy.')
    )
      throw new Error('The built-in preview needs its worker content policy.', {
        cause: reason,
      })
    if (
      reason &&
      typeof reason === 'object' &&
      'code' in reason &&
      String(reason.code).includes('encrypt')
    )
      throw new Error('Encrypted documents cannot be previewed.')
    throw new Error(
      'Cannot preview this document. It may be damaged or exceed a preview limit.',
      { cause: reason },
    )
  }
}
