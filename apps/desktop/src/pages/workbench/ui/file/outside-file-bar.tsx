interface OutsideFileBarProps {
  /** The full path of the file, on the computer of its engine. */
  path: string
  /** The tab only reads the file, as in a window of a remote engine. */
  readOnly: boolean
}

/**
 * The line above a file outside the open folders
 * (`docs/architecture/files.md`, "Files outside the worktrees"): its full
 * path, because the text of a link can name another place, and whether the
 * tab only reads the file.
 */
export function OutsideFileBar({ path, readOnly }: OutsideFileBarProps) {
  return (
    <p className="flex shrink-0 flex-wrap gap-x-3 border-b border-hairline bg-editor px-3 py-1.5 text-xs text-muted-foreground">
      {readOnly && <span>Read-only: outside the open folders</span>}
      <span dir="ltr" className="min-w-0 wrap-anywhere select-text">
        {path}
      </span>
    </p>
  )
}
