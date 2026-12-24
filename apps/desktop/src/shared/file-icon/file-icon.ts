import type { MaterialIconName } from './material-icons.gen'

/**
 * The color of a file icon. Each tone is a token of `tokens.css` (`plain` is
 * `--subtle-foreground`), so a tone stays legible in both themes.
 */
export type FileTone =
  | 'blue'
  | 'teal'
  | 'green'
  | 'yellow'
  | 'orange'
  | 'red'
  | 'purple'
  | 'magenta'
  | 'plain'

/** A kind of file that has no icon of its own: a lucide icon draws it. */
export type FileCategory =
  | 'code'
  | 'config'
  | 'document'
  | 'image'
  | 'video'
  | 'audio'
  | 'archive'
  | 'spreadsheet'
  | 'font'
  | 'key'
  | 'binary'
  | 'file'

export interface FileIcon {
  /** The icon of a language or a tool, or else the icon of a category. */
  icon: MaterialIconName | FileCategory
  tone: FileTone
}

type Entries = [string, FileIcon][]

/** The same icon for each of the keys, which spaces separate. */
function same(keys: string, icon: FileIcon['icon'], tone: FileTone): Entries {
  return keys.split(' ').map((key) => [key, { icon, tone }])
}

/**
 * The icons of whole file names, in lowercase. A lock file shows the lock,
 * and a Cargo manifest shows Rust.
 */
const names = new Map([
  ...same('cargo.toml rust-toolchain rust-toolchain.toml', 'rust', 'orange'),
  ...same(
    'cargo.lock package-lock.json pnpm-lock.yaml npm-shrinkwrap.json',
    'lock',
    'yellow',
  ),
  ...same('package.json .nvmrc .node-version', 'nodejs', 'green'),
  ...same('.npmrc .npmignore', 'npm', 'red'),
  ...same(
    'dockerfile containerfile .dockerignore compose.yaml compose.yml docker-compose.yaml docker-compose.yml',
    'docker',
    'blue',
  ),
  ...same(
    '.gitignore .gitattributes .gitmodules .gitkeep .mailmap .git-blame-ignore-revs',
    'git',
    'orange',
  ),
  ...same(
    'license license.md license.txt copying unlicense',
    'license',
    'orange',
  ),
  ...same('readme readme.md readme.txt', 'readme', 'blue'),
  ...same(
    'tsconfig.json tsconfig.app.json tsconfig.base.json tsconfig.build.json tsconfig.node.json jsconfig.json',
    'tsconfig',
    'blue',
  ),
  ...same('go.mod go.sum go.work', 'go', 'teal'),
  ...same(
    'pyproject.toml requirements.txt pipfile pipfile.lock',
    'python',
    'blue',
  ),
  ...same('gemfile gemfile.lock rakefile', 'ruby', 'red'),
  ...same(
    '.env .env.local .env.example .env.development .env.production .env.test makefile',
    'config',
    'plain',
  ),
])

/**
 * The icons of extensions, without the first dot and in lowercase. A
 * compound extension, such as `d.ts` or `test.ts`, wins over its last part.
 */
const extensions = new Map([
  ...same('rs', 'rust', 'orange'),
  ...same('ts mts cts', 'typescript', 'blue'),
  ...same('d.ts d.mts d.cts', 'typescript-def', 'blue'),
  ...same('tsx', 'react', 'blue'),
  ...same('js mjs cjs', 'javascript', 'yellow'),
  ...same('jsx', 'react', 'teal'),
  ...same('test.ts spec.ts test.mts spec.mts', 'test-ts', 'blue'),
  ...same('test.tsx spec.tsx test.jsx spec.jsx', 'test-ts', 'teal'),
  ...same('test.js spec.js test.mjs spec.mjs', 'test-ts', 'yellow'),
  ...same('py pyi pyw', 'python', 'blue'),
  ...same('go', 'go', 'teal'),
  ...same('java', 'java', 'red'),
  ...same('kt kts', 'kotlin', 'purple'),
  ...same('swift', 'swift', 'orange'),
  ...same('c h', 'c', 'blue'),
  ...same('cpp cc cxx c++ hpp hh hxx', 'cpp', 'blue'),
  ...same('cs csx', 'csharp', 'blue'),
  ...same('html htm xhtml', 'html', 'orange'),
  ...same('css', 'css', 'purple'),
  ...same('scss sass', 'sass', 'magenta'),
  ...same('md markdown mdx', 'markdown', 'blue'),
  ...same('json jsonc json5 jsonl ndjson', 'json', 'yellow'),
  ...same('yaml yml', 'yaml', 'red'),
  ...same('toml', 'toml', 'red'),
  ...same('xml xsd xsl xslt plist', 'xml', 'green'),
  ...same(
    'sh bash zsh fish ksh bat cmd bashrc zshrc bash_profile profile',
    'console',
    'orange',
  ),
  ...same('ps1 psm1 psd1', 'powershell', 'blue'),
  ...same('dockerfile', 'docker', 'blue'),
  ...same('svg', 'svg', 'yellow'),
  ...same('sql db sqlite sqlite3', 'database', 'yellow'),
  ...same('lua', 'lua', 'blue'),
  ...same('rb gemspec rake', 'ruby', 'red'),
  ...same('php', 'php', 'purple'),
  ...same('vue', 'vue', 'green'),
  ...same('svelte', 'svelte', 'orange'),
  ...same('lock lockb', 'lock', 'yellow'),
])

/** The categories of extensions, for a file with no icon of its own. */
const categories = new Map([
  ...same(
    'dart scala clj cljs ex exs erl hs ml fs fsx r jl zig nim pl pm groovy gradle m mm asm s vb sol elm astro graphql gql proto cmake',
    'code',
    'plain',
  ),
  ...same(
    'ini cfg conf config properties env editorconfig prettierrc prettierignore eslintrc babelrc reg',
    'config',
    'plain',
  ),
  ...same(
    'txt text log rst adoc org tex bib pdf doc docx odt rtf ppt pptx odp epub srt vtt',
    'document',
    'plain',
  ),
  ...same(
    'png jpg jpeg gif webp avif bmp ico icns tif tiff heic heif psd jxl',
    'image',
    'teal',
  ),
  ...same(
    'mp4 m4v mov webm mkv avi wmv flv mpeg mpg ogv 3gp',
    'video',
    'orange',
  ),
  ...same(
    'mp3 wav flac ogg oga opus m4a aac aiff aif wma mid midi',
    'audio',
    'red',
  ),
  ...same(
    'zip tar gz tgz bz2 xz zst 7z rar jar war apk aab ipa deb rpm dmg iso whl crate',
    'archive',
    'yellow',
  ),
  ...same('csv tsv xls xlsx xlsm ods numbers', 'spreadsheet', 'green'),
  ...same('ttf otf woff woff2 eot ttc', 'font', 'magenta'),
  ...same(
    'pem key crt cer der p12 pfx pub asc gpg sig csr jks keystore',
    'key',
    'yellow',
  ),
  ...same(
    'exe dll so dylib bin o obj a lib class pyc wasm msi out pdb node',
    'binary',
    'plain',
  ),
])

const generic: FileIcon = { icon: 'file', tone: 'plain' }

/**
 * The extensions of a lowercase file name, the longest first: `a.test.ts`
 * has `test.ts` and `ts`. The leading dot of a dotfile does not start an
 * extension, so `.bashrc` has `bashrc`.
 */
function suffixes(name: string): string[] {
  const parts = name.split('.')
  return parts.slice(1).map((_, index) => parts.slice(index + 1).join('.'))
}

/**
 * The icon of a file from its name: the whole name, then the longest known
 * extension, then the category of an extension, then the generic file icon.
 * Each step compares the name without regard to case, on every system.
 */
export function fileIcon(name: string): FileIcon {
  const lower = name.toLowerCase()
  const keys = suffixes(lower)
  return (
    names.get(lower) ??
    keys.map((key) => extensions.get(key)).find(Boolean) ??
    keys.map((key) => categories.get(key)).find(Boolean) ??
    generic
  )
}
