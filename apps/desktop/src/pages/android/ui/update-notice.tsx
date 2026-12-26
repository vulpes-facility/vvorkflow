import { useQuery } from '@tanstack/react-query'
import { Download, Laptop, X } from 'lucide-react'
import { useState, useSyncExternalStore } from 'react'
import { errorText } from '@/shared/lib'
import {
  checkRelease,
  dismissedNotice,
  dismissNotice,
  openReleasePage,
} from '../api/release'
import { androidSettings } from '../api/settings-storage'
import { versionNotice, type VersionNotice } from '../model/version-notice'
import { IconAction, Row } from './controls'

function words(notice: Exclude<VersionNotice, { kind: 'current' }>) {
  if (notice.kind === 'phone-behind')
    return { title: 'Update this app', detail: 'The PC is newer.' }
  if (notice.kind === 'pc-behind')
    return { title: 'Update the PC', detail: 'This app is newer.' }
  return {
    title: 'Update available',
    detail: 'vvorkflow ' + notice.tag?.slice(1),
  }
}

/**
 * The row of the update notice below the PCs. The row keeps its height with
 * and without a notice, so a notice moves no other content
 * (docs/architecture/android.md, "Update notice").
 */
export function UpdateNotice({ failure }: { failure?: unknown }) {
  const automatic = useSyncExternalStore(
    androidSettings.subscribe,
    () => androidSettings.snapshot().autoCheckUpdates,
  )
  const check = useQuery({
    enabled: automatic,
    queryKey: ['release'],
    queryFn: checkRelease,
    staleTime: Infinity,
  })
  const [dismissed, setDismissed] = useState(dismissedNotice)
  const notice = versionNotice({
    release: automatic ? check.data : undefined,
    failure: failure == null ? undefined : errorText(failure),
    dismissed,
  })
  return (
    <footer aria-live="polite" className="mt-6 h-16 shrink-0">
      {notice.kind !== 'current' && (
        <div className="-mx-4 flex h-full items-center border-t border-hairline">
          <Row
            icon={notice.kind === 'pc-behind' ? Laptop : Download}
            {...words(notice)}
            // Android shows the release in the browser; a failure leaves the notice.
            action={() => void openReleasePage(notice.tag).catch(() => {})}
          />
          <IconAction
            label="Dismiss notice"
            icon={X}
            action={() => {
              dismissNotice(notice.key)
              setDismissed(notice.key)
            }}
          />
        </div>
      )}
    </footer>
  )
}
