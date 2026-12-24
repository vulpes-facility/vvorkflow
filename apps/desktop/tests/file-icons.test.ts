import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { materialIconsSource } from '../scripts/generate-file-icons.ts'
import { fileIcon } from '../src/shared/file-icon'

describe('fileIcon', () => {
  it.each([
    // A whole name wins over its extension.
    ['Cargo.toml', 'rust', 'orange'],
    ['Cargo.lock', 'lock', 'yellow'],
    ['package.json', 'nodejs', 'green'],
    ['pnpm-lock.yaml', 'lock', 'yellow'],
    ['tsconfig.json', 'tsconfig', 'blue'],
    ['README.md', 'readme', 'blue'],
    ['LICENSE', 'license', 'orange'],
    ['Dockerfile', 'docker', 'blue'],
    // A dotfile is known by its whole name, or by the name after its dot.
    ['.gitignore', 'git', 'orange'],
    ['.gitattributes', 'git', 'orange'],
    ['.env', 'config', 'plain'],
    ['.bashrc', 'console', 'orange'],
    ['.zshrc', 'console', 'orange'],
    ['.editorconfig', 'config', 'plain'],
    // A compound extension wins over its last part.
    ['index.d.ts', 'typescript-def', 'blue'],
    ['file-icons.test.ts', 'test-ts', 'blue'],
    ['menu-bar.spec.ts', 'test-ts', 'blue'],
    ['row.test.tsx', 'test-ts', 'teal'],
    ['tool.test.js', 'test-ts', 'yellow'],
    // The extension.
    ['main.rs', 'rust', 'orange'],
    ['index.ts', 'typescript', 'blue'],
    ['row.tsx', 'react', 'blue'],
    ['row.jsx', 'react', 'teal'],
    ['tool.mjs', 'javascript', 'yellow'],
    ['app.py', 'python', 'blue'],
    ['tokens.css', 'css', 'purple'],
    ['ci.yml', 'yaml', 'red'],
    ['schema.sql', 'database', 'yellow'],
    ['setup.ps1', 'powershell', 'blue'],
    ['build.sh', 'console', 'orange'],
    ['yarn.lock', 'lock', 'yellow'],
    // A category, for a type with no icon of its own.
    ['photo.jpg', 'image', 'teal'],
    ['clip.webm', 'video', 'orange'],
    ['voice.ogg', 'audio', 'red'],
    ['report.pdf', 'document', 'plain'],
    ['slides.pptx', 'document', 'plain'],
    ['notes.txt', 'document', 'plain'],
    ['release.tar.gz', 'archive', 'yellow'],
    ['table.csv', 'spreadsheet', 'green'],
    ['inter.woff2', 'font', 'magenta'],
    ['server.pem', 'key', 'yellow'],
    ['vvorkflow.exe', 'binary', 'plain'],
    ['main.dart', 'code', 'plain'],
    ['settings.ini', 'config', 'plain'],
    // The generic file.
    ['Makefile.am', 'file', 'plain'],
    ['notes', 'file', 'plain'],
    ['trailing.', 'file', 'plain'],
    ['', 'file', 'plain'],
    ['constructor', 'file', 'plain'],
    ['a.__proto__', 'file', 'plain'],
  ])('%s has the icon %s in %s', (name, icon, tone) => {
    expect(fileIcon(name)).toEqual({ icon, tone })
  })

  it('compares a name without regard to case, on every system', () => {
    for (const name of ['CARGO.TOML', 'cargo.toml', 'Cargo.Toml'])
      expect(fileIcon(name)).toEqual(fileIcon('Cargo.toml'))
    expect(fileIcon('MAIN.RS')).toEqual(fileIcon('main.rs'))
    expect(fileIcon('Index.D.TS')).toEqual(fileIcon('index.d.ts'))
    expect(fileIcon('PHOTO.JPG')).toEqual(fileIcon('photo.jpg'))
  })
})

describe('material-icons.gen.ts', () => {
  it('is the output of the generator for the pinned package', async () => {
    const folder = join(import.meta.dirname, '../src/shared/file-icon')
    const { source, license } = await materialIconsSource()
    expect(readFileSync(join(folder, 'material-icons.gen.ts'), 'utf8')).toBe(
      source,
    )
    expect(
      readFileSync(join(folder, 'material-icon-theme.LICENSE'), 'utf8'),
    ).toBe(license)
  })
})
