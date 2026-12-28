import { absoluteName, childPath, displayPath } from '@/shared/lib'

export { childPath, displayPath }

export function worktreeName(path: string): string {
  return absoluteName(displayPath(path))
}
