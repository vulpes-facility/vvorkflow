import { useQuery } from '@tanstack/react-query'
import { thirdPartyNotices } from '@/shared/api'
import { ThirdPartyLicenses } from '@/shared/licenses'
import { Button } from '@/shared/ui'
import { appVersion, buildVersion } from '../api/release'

/**
 * The last row of the PCs screen: the version of the app, and Third-party
 * licenses, which opens the notices of the build as a sheet
 * (`docs/architecture/android.md`, "Version and licenses"). The row keeps
 * its height while the version comes, so it moves no other content. The
 * screen keeps the sheet open or closed, because it owns Back.
 */
export function AboutRow({
  open,
  setOpen,
}: {
  open: boolean
  setOpen: (open: boolean) => void
}) {
  const version = useQuery({
    queryKey: ['app-version'],
    queryFn: appVersion,
    staleTime: Infinity,
    retry: false,
  })
  return (
    <div className="-mx-4 mt-auto flex min-h-14 shrink-0 flex-wrap items-center justify-around gap-x-2 border-t border-hairline px-4">
      <span className="py-2 text-sm text-muted-foreground tabular-nums">
        vvorkflow{' '}
        {version.data ?? <span className="invisible">{buildVersion}</span>}
      </span>
      <Button
        variant="ghost"
        className="h-auto min-h-12 max-w-full whitespace-normal"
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
