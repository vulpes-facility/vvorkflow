import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { thirdPartyNotices } from '@/shared/api'
import { ThirdPartyLicenses } from '@/shared/licenses'
import { Button } from '@/shared/ui'
import { appVersion } from '../api/release'
import { useSystemBack } from '../model/back'

/**
 * The last row of the PCs screen: the version of the app, and Third-party
 * licenses, which opens the notices of the build as a sheet
 * (`docs/architecture/android.md`, "Version and licenses"). The row keeps
 * its height while the version comes, so it moves no other content.
 */
export function AboutRow() {
  const version = useQuery({
    queryKey: ['app-version'],
    queryFn: appVersion,
    staleTime: Infinity,
    retry: false,
  })
  const [open, setOpen] = useState(false)
  useSystemBack(open ? () => setOpen(false) : undefined)
  return (
    <div className="-mx-4 mt-auto flex h-14 shrink-0 items-center justify-between gap-2 border-t border-hairline px-4">
      <span className="min-w-0 truncate text-sm text-muted-foreground">
        vvorkflow {version.data}
      </span>
      <Button
        variant="ghost"
        className="h-12 shrink-0"
        onClick={() => setOpen(true)}
      >
        Third-party licenses
      </Button>
      <ThirdPartyLicenses
        sheet
        open={open}
        onClose={() => setOpen(false)}
        read={thirdPartyNotices}
      />
    </div>
  )
}
