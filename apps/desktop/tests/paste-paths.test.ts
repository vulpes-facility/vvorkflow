import { describe, expect, it } from 'vitest'
import {
  commandPromptMessage,
  controlCharacterMessage,
  earlierEngineMessage,
  gitBashPathMessage,
  msysPath,
  notFullPathMessage,
  otherProgramMessage,
  pastePaths,
  shellOf,
} from '../src/pages/workbench/model/paste-paths.ts'
import type { SessionShell } from '../src/shared/api/index.ts'

// The paste of dropped paths in a terminal (docs/architecture/terminals.md,
// "Dropped paths").

const paste = (text: string) => ({ kind: 'paste', text })
const refuse = (message: string) => ({ kind: 'refuse', message })
/** The paste in an app on Linux, where the system changes only an agent. */
const linux = (shell: SessionShell | undefined, paths: string[]) =>
  pastePaths(shell, 'linux', paths)

describe('the paste of dropped paths', () => {
  it("quotes O'Brien $a & b.txt for each shell, so that the shell reads it as one word", () => {
    expect(linux('posix', ["/demo/O'Brien $a & b.txt"])).toEqual(
      paste(`'/demo/O'\\''Brien $a & b.txt' `),
    )
    expect(linux('fish', ["/demo/O'Brien $a & b.txt"])).toEqual(
      paste(`'/demo/O\\'Brien $a & b.txt' `),
    )
    expect(linux('powershell', ["C:\\demo\\O'Brien $a & b.txt"])).toEqual(
      paste(`'C:\\demo\\O''Brien $a & b.txt' `),
    )
    expect(linux('cmd', ["C:\\demo\\O'Brien $a & b.txt"])).toEqual(
      paste(`"C:\\demo\\O'Brien $a & b.txt" `),
    )
  })

  it('quotes the same for a shell in an app on each system', () => {
    for (const platform of ['macos', 'windows', 'linux'] as const)
      expect(pastePaths('posix', platform, ['/demo/a b.txt'])).toEqual(
        paste(`'/demo/a b.txt' `),
      )
  })

  it('keeps each other character of the shell inside the quotes', () => {
    const name = '/demo/a;b|c"d`e(f)g*h?[i]~j#k{l}m<n>o\\p'
    expect(linux('posix', [name])).toEqual(paste(`'${name}' `))
    // fish reads a backslash in single quotes, so it gets two.
    expect(linux('fish', ['/demo/a\\b'])).toEqual(paste(`'/demo/a\\\\b' `))
    expect(linux('posix', ['/demo/-x'])).toEqual(paste(`'/demo/-x' `))
  })

  it('doubles each single quote for PowerShell, also the curved ones', () => {
    expect(
      linux('powershell', [
        'C:\\demo\\it\u2019s \u2018a\u2019 \u201ab\u201b.txt',
      ]),
    ).toEqual(
      paste(
        `'C:\\demo\\it\u2019\u2019s \u2018\u2018a\u2019\u2019 \u201a\u201ab\u201b\u201b.txt' `,
      ),
    )
    // PowerShell on macOS and Linux reads the paths of those systems.
    expect(linux('powershell', ['/home/kim/a b.txt'])).toEqual(
      paste(`'/home/kim/a b.txt' `),
    )
  })

  it('pastes for an agent as the standard terminal of the system drops a file', () => {
    const paths = ['/demo/a b.png', "/demo/O'Brien $a & b.txt", '/demo/메모.md']
    // Windows Terminal puts a path in double quotes only when it has a space.
    expect(pastePaths('agent', 'windows', paths)).toEqual(
      paste(`"/demo/a b.png" "/demo/O'Brien $a & b.txt" /demo/메모.md `),
    )
    expect(pastePaths('agent', 'windows', ['C:\\demo\\a.png'])).toEqual(
      paste('C:\\demo\\a.png '),
    )
    // Terminal.app puts a backslash before each character that a shell reads.
    expect(pastePaths('agent', 'macos', paths)).toEqual(
      paste(
        `/demo/a\\ b.png /demo/O\\'Brien\\ \\$a\\ \\&\\ b.txt /demo/메모.md `,
      ),
    )
    // GNOME Terminal puts each path in single quotes.
    expect(pastePaths('agent', 'linux', paths)).toEqual(
      paste(`'/demo/a b.png' '/demo/O'\\''Brien $a & b.txt' '/demo/메모.md' `),
    )
  })

  it('maps each path of Windows to the form of Git Bash, in the quotes of a POSIX shell', () => {
    expect(
      linux('msys', [
        "C:\\Users\\Kim O'Brien\\a b.png",
        'd:/work/$a & b.txt',
        '\\\\?\\C:\\Users\\kim\\x.md',
        '\\\\server\\share\\docs\\x.md',
      ]),
    ).toEqual(
      paste(
        `'/c/Users/Kim O'\\''Brien/a b.png' '/d/work/$a & b.txt' '/c/Users/kim/x.md' '//server/share/docs/x.md' `,
      ),
    )
    expect(msysPath('C:\\')).toBe('/c/')
    expect(msysPath('Z:\\Folder\\메모.md')).toBe('/z/Folder/메모.md')
    expect(msysPath('\\\\server\\share')).toBe('//server/share')
    expect(msysPath('\\\\server\\share\\')).toBe('//server/share/')
    // A verbatim path takes its plain form first.
    expect(linux('msys', ['\\\\?\\UNC\\server\\share\\x.md'])).toEqual(
      paste(`'//server/share/x.md' `),
    )
  })

  it('pastes nothing in Git Bash for a UNC path whose share is not one name', () => {
    for (const path of [
      '\\\\server\\',
      '\\\\server\\\\docs',
      '\\\\?\\UNC\\server\\\\docs',
      '\\\\server\\.\\file',
      '\\\\server\\..\\sub',
      '\\\\?\\UNC\\server\\..\\sub',
      '\\\\server\\sh:are\\x',
      '\\\\server\\sh?are',
    ])
      expect(
        linux('msys', ['C:\\first\\a.txt', path, 'D:\\last\\b.md']),
      ).toEqual(refuse(gitBashPathMessage))
  })

  it('pastes nothing in Git Bash for a path that has no form there', () => {
    for (const path of [
      '\\\\.\\pipe\\x',
      '\\\\server',
      '/home/kim/a.txt',
      'C:relative.txt',
      'docs\\a.md',
    ])
      expect(linux('msys', ['C:\\a.txt', path])).toEqual(
        refuse(gitBashPathMessage),
      )
    expect(linux('msys', ['C:\\a\nb.txt'])).toEqual(
      refuse(controlCharacterMessage),
    )
  })

  it('joins the paths with one space, ends with a space, and has no line break', () => {
    expect(linux('posix', ['/a', '/b c', '/d'])).toEqual(
      paste(`'/a' '/b c' '/d' `),
    )
    expect(linux('cmd', ['\\\\?\\C:\\Users\\Kim Lee\\b.txt', 'D:\\x'])).toEqual(
      paste(`"C:\\Users\\Kim Lee\\b.txt" "D:\\x" `),
    )
  })

  it('pastes nothing when one path has a control character, also for an agent', () => {
    const controls = ['\n', '\r', '\t', '\u001b', '\u0000', '\u007f', '\u0085']
    for (const control of controls)
      for (const shell of ['posix', 'fish', 'powershell', 'agent'] as const)
        for (const platform of ['macos', 'windows', 'linux'] as const)
          expect(
            pastePaths(shell, platform, [
              '/demo/a.txt',
              `/demo/b${control}c.txt`,
            ]),
          ).toEqual(refuse(controlCharacterMessage))
  })

  it('pastes nothing in Command Prompt for a path with %, ! or a double quote', () => {
    for (const mark of ['%', '!', '"'])
      expect(linux('cmd', ['C:\\a.txt', `C:\\b${mark}c.txt`])).toEqual(
        refuse(commandPromptMessage),
      )
  })

  it('pastes nothing for a path that is not a full path of the shell', () => {
    expect(linux('posix', ['C:\\demo\\a.txt'])).toEqual(
      refuse(notFullPathMessage),
    )
    expect(linux('fish', ['~/demo/a.txt'])).toEqual(refuse(notFullPathMessage))
    expect(linux('cmd', ['/demo/a.txt'])).toEqual(refuse(notFullPathMessage))
    expect(linux('powershell', ['demo\\a.txt'])).toEqual(
      refuse(notFullPathMessage),
    )
    expect(pastePaths('agent', 'macos', ['~/a.png'])).toEqual(
      refuse(notFullPathMessage),
    )
  })

  it('pastes nothing in another program, nor with an earlier engine', () => {
    expect(linux('other', ['/demo/a.txt'])).toEqual(refuse(otherProgramMessage))
    expect(linux(undefined, ['/demo/a.txt'])).toEqual(
      refuse(earlierEngineMessage),
    )
  })

  it('reads only a known shell from the words of a drop zone', () => {
    expect(shellOf('posix')).toBe('posix')
    expect(shellOf('agent')).toBe('agent')
    expect(shellOf('msys')).toBe('msys')
    expect(shellOf('bash')).toBeUndefined()
    expect(shellOf(undefined)).toBeUndefined()
  })
})
