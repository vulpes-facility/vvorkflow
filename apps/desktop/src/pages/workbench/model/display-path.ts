import { childPath, displayPath } from '@/shared/lib'

export { childPath, displayPath }

export function worktreeName(path: string): string {
  const name = displayPath(path)
  const separator = name.startsWith('/') ? '/' : '\\'
  return name.split(separator).at(-1) || name
}
