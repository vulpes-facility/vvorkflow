/**
 * The warning before the removal of an engine or a PC that has unsaved
 * drafts in the local workspace backups, or nothing when it has none. `null`
 * is a count that the app could not read. The desktop and Android ask the
 * same question.
 */
export function draftWarning(count: number | null, owner: 'engine' | 'PC') {
  if (count === null)
    return `The app cannot count the unsaved drafts of this ${owner}. Removing it also deletes them.`
  if (count < 1) return undefined
  const drafts = count === 1 ? '1 unsaved draft' : `${count} unsaved drafts`
  return `This also deletes ${drafts} that this device keeps for this ${owner}.`
}
