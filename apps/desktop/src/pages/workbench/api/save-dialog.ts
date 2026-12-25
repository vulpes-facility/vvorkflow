import { save } from '@tauri-apps/plugin-dialog'

/**
 * Asks for the path of a file in the save dialog of the system, which asks
 * itself before it replaces a file that is there
 * (`docs/architecture/workbench.md`, "Untitled files").
 *
 * @param defaultPath The folder and the name that the dialog starts with.
 * @returns The full path, or none when the user cancels.
 */
export async function chooseSavePath(
  defaultPath: string,
): Promise<string | undefined> {
  return (await save({ defaultPath })) ?? undefined
}
