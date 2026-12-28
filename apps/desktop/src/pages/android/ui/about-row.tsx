import { useQuery } from '@tanstack/react-query'
import { ThirdPartyLicenses } from '@/shared/licenses'
import { Button } from '@/shared/ui'
import { usePorts } from '../model/ports'
import { versionQuery } from '../model/queries'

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
  const ports = usePorts()
  const version = useQuery(versionQuery(ports))
  return (
    <div className="-mx-4 mt-6 flex min-h-14 shrink-0 flex-wrap items-center justify-around gap-x-2 border-t border-hairline px-4">
      <span className="py-2 text-sm text-muted-foreground tabular-nums">
        vvorkflow{' '}
        {version.data ?? <span className="invisible">{ports.app.build}</span>}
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
        read={ports.app.thirdPartyNotices}
      />
    </div>
  )
}
