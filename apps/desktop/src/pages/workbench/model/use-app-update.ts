import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { errorText } from '@/shared/lib'
import { updateQuery, type UpdateSource } from './updates'

/**
 * The update of the app from `updates`, and its install, which starts the
 * app again after `confirm` writes the backup of the workspace or the user
 * answers for the edits.
 */
export function useAppUpdate(
  updates: UpdateSource | undefined,
  confirm: () => Promise<boolean>,
) {
  const update = useQuery(updateQuery(updates))
  const [installing, setInstalling] = useState(false)
  const [problem, setProblem] = useState<string>()
  const install = () => {
    setProblem(undefined)
    setInstalling(true)
    void confirm()
      .then((confirmed) => (confirmed ? updates?.install() : undefined))
      .finally(() => setInstalling(false))
      .catch((thrown: unknown) => setProblem(errorText(thrown)))
  }
  return {
    /** The version of the update, or none. */
    version: update.data,
    check: updates && (() => void update.refetch()),
    installing,
    problem,
    install,
  }
}
