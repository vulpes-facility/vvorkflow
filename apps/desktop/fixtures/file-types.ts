// Sample files of many types, for the story of the file icons. It never goes into `src/`.
import {
  repositoryNodeId,
  worktreeNodeId,
  type GitStatus,
  type WorkspaceTabs,
} from '../src/pages/workbench'
import type { SampleEntry, SampleRepository } from './repositories'

const path = '~/code/file-types'

/**
 * The files of the Explorer: a language or a tool icon for most of them, and
 * a category icon for the rest, with a git status on some of their names.
 */
const explorerFiles: [string, GitStatus?][] = [
  ['.env', 'ignored'],
  ['.gitignore'],
  ['Cargo.lock', 'modified'],
  ['Cargo.toml'],
  ['Dockerfile'],
  ['LICENSE'],
  ['build.sh'],
  ['ci.yml'],
  ['clip.webm'],
  ['data.csv', 'added'],
  ['index.d.ts'],
  ['inter.woff2'],
  ['logo.svg'],
  ['main.go'],
  ['main.rs', 'modified'],
  ['photo.png'],
  ['release.tar.gz'],
  ['report.pdf'],
  ['schema.sql', 'conflict'],
  ['server.pem'],
  ['settings.ini'],
  ['setup.ps1'],
  ['styles.scss', 'untracked'],
  ['theme.css'],
  ['tool.exe'],
  ['voice.ogg'],
  ['widget.dart', 'deleted'],
]

export const fileTypeRepositories: SampleRepository[] = [
  {
    id: 'file-types',
    name: 'file-types',
    worktrees: [
      {
        id: 'file-types/main',
        branch: 'main',
        path,
        current: true,
        children: explorerFiles.map(([name, status]): SampleEntry => ({
          kind: 'file',
          id: `types/${name}`,
          name,
          status,
        })),
      },
    ],
  },
]

/** The nodes that the story shows open: the repository and its worktree. */
export const fileTypeExpandedPaths = [
  repositoryNodeId({ name: 'file-types', git: true, worktrees: [{ path }] }),
  worktreeNodeId(path),
]

/** Tabs of other file types than the Explorer, in two groups. */
export function fileTypeTabs(): WorkspaceTabs {
  const tab = (name: string) => ({
    kind: 'file' as const,
    worktree: path,
    path: `src/${name}`,
  })
  return {
    groups: [
      {
        tabs: [
          'index.ts',
          'row.tsx',
          'package.json',
          'tsconfig.json',
          'README.md',
          'app.py',
          'Main.java',
          'App.kt',
        ].map(tab),
        active: 0,
      },
      {
        tabs: ['row.test.ts', 'page.html', 'config.toml'].map(tab),
        position: { reference: 0, direction: 'right', width: 0.35, height: 1 },
        active: 0,
      },
    ],
    activeGroup: 0,
  }
}
