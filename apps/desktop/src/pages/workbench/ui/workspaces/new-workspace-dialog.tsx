import type { WorkspaceGroup, WorkspaceList } from '../../model/workspace-list'
import { NameDialog } from '../name-dialog/name-dialog'

/**
 * New workspace on an engine of the Workspaces view: the name of its folder,
 * which the engine makes and the window then opens, after `confirm` answers
 * for the edits of the window. Nothing shows when the list cannot make a
 * workspace.
 */
export function NewWorkspaceDialog({
  list,
  request,
  onOpenChange,
  engineName,
  confirm,
}: {
  list?: WorkspaceList
  /** The engine of the new workspace, and whether the dialog shows. */
  request?: { group: WorkspaceGroup; open: boolean }
  onOpenChange: (open: boolean) => void
  engineName: (engine: string | null) => string
  confirm: () => Promise<boolean>
}) {
  const create = list?.create
  if (!list || !create) return null
  return (
    <NameDialog
      open={request?.open ?? false}
      onOpenChange={onOpenChange}
      title={
        request
          ? `New workspace on ${engineName(request.group.engine)}`
          : 'New workspace'
      }
      action="Create"
      onSubmit={async (name, signal) => {
        const group = request?.group
        if (!group || !(await confirm())) return
        const path = await create(group, name)
        if (!signal.aborted) await list.openFolder?.(group, path)
      }}
    />
  )
}
