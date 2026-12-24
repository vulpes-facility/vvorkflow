import {
  File,
  FileArchive,
  FileCode,
  FileCog,
  FileDigit,
  FileHeadphone,
  FileImage,
  FileKey,
  FileSpreadsheet,
  FileText,
  FileType,
  FileVideoCamera,
  type LucideIcon,
} from 'lucide-react'
import type { SVGAttributes } from 'react'
import { cn } from '@/shared/lib'
import {
  fileIcon,
  type FileCategory,
  type FileIcon,
  type FileTone,
} from './file-icon'
import { materialIcons } from './material-icons.gen'

const categoryIcons: Record<FileCategory, LucideIcon> = {
  code: FileCode,
  config: FileCog,
  document: FileText,
  image: FileImage,
  video: FileVideoCamera,
  audio: FileHeadphone,
  archive: FileArchive,
  spreadsheet: FileSpreadsheet,
  font: FileType,
  key: FileKey,
  binary: FileDigit,
  file: File,
}

function isCategory(icon: FileIcon['icon']): icon is FileCategory {
  return Object.hasOwn(categoryIcons, icon)
}

const toneColors: Record<FileTone, string> = {
  blue: 'text-file-blue',
  teal: 'text-file-teal',
  green: 'text-file-green',
  yellow: 'text-file-yellow',
  orange: 'text-file-orange',
  red: 'text-file-red',
  purple: 'text-file-purple',
  magenta: 'text-file-magenta',
  plain: 'text-subtle-foreground',
}

/**
 * The icon of a file by its type, in the color of its tone. It is
 * decoration: the name beside it tells the type, so the color is not the
 * only sign. The size comes from `className`; a lucide icon also takes the
 * stroke width of the place.
 */
export function FileTypeIcon({
  name,
  className,
  strokeWidth,
}: {
  /** The name of the file, with its extension. */
  name: string
  className?: string
  strokeWidth?: SVGAttributes<SVGSVGElement>['strokeWidth']
}) {
  const { icon, tone } = fileIcon(name)
  const classes = cn('shrink-0', toneColors[tone], className)
  if (isCategory(icon)) {
    const Icon = categoryIcons[icon]
    return (
      <Icon
        aria-hidden
        data-file-icon={icon}
        strokeWidth={strokeWidth}
        className={classes}
      />
    )
  }
  const shape = materialIcons[icon]
  return (
    <svg
      aria-hidden
      data-file-icon={icon}
      viewBox={shape.viewBox}
      fill="currentColor"
      className={classes}
    >
      {shape.paths.map((path) => (
        <path key={path} d={path} />
      ))}
    </svg>
  )
}
