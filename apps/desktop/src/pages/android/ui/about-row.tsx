import { useQuery } from '@tanstack/react-query'
import { thirdPartyNotices } from '@/shared/api'
import { ThirdPartyLicenses } from '@/shared/licenses'
import { Button } from '@/shared/ui'
import { appVersion, buildVersion } from '../api/release'

/**
 * The last row of Settings keeps its height while the version loads.
 * Settings handles Back for the licenses sheet.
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
    <div className="-mx-4 mt-6 flex min-h-14 shrink-0 flex-wrap items-center justify-around gap-x-2 border-t border-hairline px-4">
      <span className="py-2 text-sm text-muted-foreground tabular-nums">
        vvorkflow{' '}
        {version.data ?? <span className="invisible">{buildVersion}</span>}
      </span>
      <Button
        variant="ghost"
        className="h-auto min-h-12 max-w-full whitespace-normal"
        onClick={(event) => {
          // Touch can open the sheet without first focusing its return target.
          event.currentTarget.focus({ preventScroll: true })
          setOpen(true)
        }}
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
