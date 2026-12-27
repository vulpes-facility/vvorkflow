import { absoluteName } from '@/shared/lib'

/** A path identifies a candidate. The agent decides whether to load it. */
export function InstructionAgent({ path }: { path: string }) {
  const normalized = path.replaceAll('\\', '/')
  const name = absoluteName(path)
  const agent =
    normalized.includes('.claude/') || name?.startsWith('CLAUDE.')
      ? 'Claude Code'
      : normalized.includes('.gemini/') ||
          normalized.includes('.antigravity/') ||
          name === 'GEMINI.md'
        ? 'Antigravity'
        : normalized.includes('.codex/') || name === 'AGENTS.override.md'
          ? 'Codex'
          : name === 'AGENTS.md'
            ? 'Codex, Antigravity'
            : undefined
  return agent ? (
    <span aria-hidden className="ml-auto text-xs text-muted-foreground">
      {agent}
    </span>
  ) : null
}
