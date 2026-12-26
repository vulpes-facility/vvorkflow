import { describe, expect, it } from 'vitest'
import {
  commandPromptMessage,
  controlCharacterMessage,
  earlierEngineMessage,
  notFullPathMessage,
  otherProgramMessage,
  pastePaths,
  shellOf,
} from '../src/pages/workbench/model/paste-paths.ts'

// The paste of dropped paths in a terminal (docs/architecture/terminals.md,
// "Dropped paths").

const paste = (text: string) => ({ kind: 'paste', text })
const refuse = (message: string) => ({ kind: 'refuse', message })

describe('the paste of dropped paths', () => {
  it("quotes O'Brien $a & b.txt for each shell, so that the shell reads it as one word", () => {
    expect(pastePaths(["/demo/O'Brien $a & b.txt"], 'posix')).toEqual(
      paste(`'/demo/O'\\''Brien $a & b.txt' `),
    )
    expect(pastePaths(["/demo/O'Brien $a & b.txt"], 'fish')).toEqual(
      paste(`'/demo/O\\'Brien $a & b.txt' `),
    )
    expect(pastePaths(["C:\\demo\\O'Brien $a & b.txt"], 'powershell')).toEqual(
      paste(`'C:\\demo\\O''Brien $a & b.txt' `),
    )
    expect(pastePaths(["C:\\demo\\O'Brien $a & b.txt"], 'cmd')).toEqual(
      paste(`"C:\\demo\\O'Brien $a & b.txt" `),
    )
  })

  it('keeps each other character of the shell inside the quotes', () => {
    const name = '/demo/a;b|c"d`e(f)g*h?[i]~j#k{l}m<n>o\\p'
    expect(pastePaths([name], 'posix')).toEqual(paste(`'${name}' `))
    // fish reads a backslash in single quotes, so it gets two.
    expect(pastePaths(['/demo/a\\b'], 'fish')).toEqual(paste(`'/demo/a\\\\b' `))
    expect(pastePaths(['/demo/-x'], 'posix')).toEqual(paste(`'/demo/-x' `))
  })

  it('doubles each single quote for PowerShell, also the curved ones', () => {
    expect(
      pastePaths(
        ['C:\\demo\\it\u2019s \u2018a\u2019 \u201ab\u201b.txt'],
        'powershell',
      ),
    ).toEqual(
      paste(
        `'C:\\demo\\it\u2019\u2019s \u2018\u2018a\u2019\u2019 \u201a\u201ab\u201b\u201b.txt' `,
      ),
    )
    // PowerShell on macOS and Linux reads the paths of those systems.
    expect(pastePaths(['/home/kim/a b.txt'], 'powershell')).toEqual(
      paste(`'/home/kim/a b.txt' `),
    )
  })

  it('joins the paths with one space, ends with a space, and has no line break', () => {
    expect(pastePaths(['/a', '/b c', '/d'], 'posix')).toEqual(
      paste(`'/a' '/b c' '/d' `),
    )
    expect(
      pastePaths(['\\\\?\\C:\\Users\\Kim Lee\\b.txt', 'D:\\x'], 'cmd'),
    ).toEqual(paste(`"C:\\Users\\Kim Lee\\b.txt" "D:\\x" `))
  })

  it('pastes nothing when one path has a control character', () => {
    for (const control of [
      '\n',
      '\r',
      '\t',
      '\u001b',
      '\u0000',
      '\u007f',
      '\u0085',
    ])
      for (const shell of ['posix', 'fish', 'powershell'] as const)
        expect(
          pastePaths(['/demo/a.txt', `/demo/b${control}c.txt`], shell),
        ).toEqual(refuse(controlCharacterMessage))
  })

  it('pastes nothing in Command Prompt for a path with %, ! or a double quote', () => {
    for (const mark of ['%', '!', '"'])
      expect(pastePaths(['C:\\a.txt', `C:\\b${mark}c.txt`], 'cmd')).toEqual(
        refuse(commandPromptMessage),
      )
  })

  it('pastes nothing for a path that is not a full path of the shell', () => {
    expect(pastePaths(['C:\\demo\\a.txt'], 'posix')).toEqual(
      refuse(notFullPathMessage),
    )
    expect(pastePaths(['~/demo/a.txt'], 'fish')).toEqual(
      refuse(notFullPathMessage),
    )
    expect(pastePaths(['/demo/a.txt'], 'cmd')).toEqual(
      refuse(notFullPathMessage),
    )
    expect(pastePaths(['demo\\a.txt'], 'powershell')).toEqual(
      refuse(notFullPathMessage),
    )
  })

  it('pastes nothing in an agent or another program, nor with an earlier engine', () => {
    expect(pastePaths(['/demo/a.txt'], 'other')).toEqual(
      refuse(otherProgramMessage),
    )
    expect(pastePaths(['/demo/a.txt'], undefined)).toEqual(
      refuse(earlierEngineMessage),
    )
  })

  it('reads only a known shell from the words of a drop zone', () => {
    expect(shellOf('posix')).toBe('posix')
    expect(shellOf('powershell')).toBe('powershell')
    expect(shellOf('bash')).toBeUndefined()
    expect(shellOf(undefined)).toBeUndefined()
  })
})
