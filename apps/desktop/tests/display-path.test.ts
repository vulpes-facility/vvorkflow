import { describe, expect, it } from 'vitest'
import {
  childPath,
  displayPath,
  worktreeName,
} from '../src/pages/workbench/model/display-path'
import { isWindowsPath } from '../src/shared/lib/paths/display-path'

describe('worktree paths', () => {
  it.each([
    ['\\\\?\\C:\\Users\\한 글', 'C:\\Users\\한 글'],
    ['//?/c:/repo/sub', 'c:\\repo\\sub'],
    ['\\\\?\\UNC\\server\\share\\repo', '\\\\server\\share\\repo'],
    ['\\\\server\\share\\repo', '\\\\server\\share\\repo'],
    ['\\\\?\\Volume{123}\\dir', '\\\\?\\Volume{123}\\dir'],
    ['\\\\.\\pipe\\vvorkflow', '\\\\.\\pipe\\vvorkflow'],
    ['/Users/name/repo', '/Users/name/repo'],
    ['/tmp/a\\b', '/tmp/a\\b'],
    ['src/path.ts', 'src/path.ts'],
  ])('displays %s', (input, expected) => {
    expect(displayPath(input)).toBe(expected)
  })

  it('keeps a drive root and Unix names that contain a backslash', () => {
    expect(worktreeName('\\\\?\\C:\\')).toBe('C:\\')
    expect(worktreeName('\\\\?\\C:\\projects\\repo')).toBe('repo')
    expect(worktreeName('/tmp/a\\b')).toBe('a\\b')
  })

  it('keeps the Windows namespace for an external terminal request', () => {
    const root = '\\\\?\\C:\\repo'
    expect(childPath(root, '')).toBe(root)
    const child = childPath(root, 'dir one/sub')
    expect(child).toBe('\\\\?\\C:\\repo\\dir one\\sub')
    expect(displayPath(child)).toBe('C:\\repo\\dir one\\sub')
    expect(childPath('C:\\', 'one')).toBe('C:\\one')
    expect(childPath('C:/', 'one')).toBe('C:/one')
    expect(childPath('//?/C:/repo', 'one')).toBe('//?/C:/repo/one')
    expect(childPath('/', 'src/dir')).toBe('/src/dir')
  })
})

describe('the system of an engine path', () => {
  it.each([
    ['C:\\Users\\me', true],
    ['c:/repo', true],
    ['\\\\?\\C:\\repo', true],
    ['//?/c:/repo', true],
    ['\\\\server\\share\\repo', true],
    ['\\\\.\\pipe\\vvorkflow', true],
    // A folder of a WSL distribution, which a Windows engine opens.
    ['\\\\wsl.localhost\\Ubuntu\\home\\me', true],
    ['\\\\?\\UNC\\wsl.localhost\\Ubuntu\\home\\me', true],
    ['/Users/name/repo', false],
    ['/tmp/a\\b', false],
    ['//net/share', false],
    ['', false],
  ])('reads %s as Windows: %s', (path, windows) => {
    expect(isWindowsPath(path)).toBe(windows)
  })
})
