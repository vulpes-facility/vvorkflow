import { describe, expect, it } from 'vitest'
import {
  absoluteName,
  absoluteParent,
  relativeName,
  relativeParent,
} from '@/shared/lib'

describe('the names of a path in a worktree', () => {
  it('split only at `/`', () => {
    expect(relativeName('src/main.rs')).toBe('main.rs')
    expect(relativeName('main.rs')).toBe('main.rs')
    expect(relativeName('')).toBe('')
    expect(relativeName('src/a\\b.txt')).toBe('a\\b.txt')
    expect(relativeParent('src/lib/main.rs')).toBe('src/lib')
    expect(relativeParent('main.rs')).toBe('')
    expect(relativeParent('')).toBe('')
  })
})

describe('the names of an absolute path of an engine', () => {
  it('split a path of Windows at both separators', () => {
    expect(absoluteName('C:\\code\\app')).toBe('app')
    expect(absoluteName('C:/code/app/')).toBe('app')
    expect(absoluteName('\\\\server\\share\\app')).toBe('app')
    expect(absoluteParent('C:\\code\\app')).toBe('C:\\code')
    expect(absoluteParent('C:\\code\\app\\')).toBe('C:\\code')
    expect(absoluteParent('C:\\Users\\kim\\docs\\')).toBe('C:\\Users\\kim')
    expect(absoluteParent('\\\\server\\share\\app')).toBe('\\\\server\\share')
  })

  it('split a path of macOS or Linux only at `/`', () => {
    expect(absoluteName('/home/me/app')).toBe('app')
    expect(absoluteName('/home/me/app/')).toBe('app')
    expect(absoluteName('/home/me/a\\b')).toBe('a\\b')
    expect(absoluteParent('/home/me/a\\b')).toBe('/home/me')
  })

  it('keep a root as its own name and folder, and give the root of an entry in it', () => {
    expect(absoluteName('/')).toBe('/')
    expect(absoluteName('C:\\')).toBe('C:\\')
    expect(absoluteParent('/')).toBe('/')
    expect(absoluteParent('C:\\')).toBe('C:\\')
    expect(absoluteParent('/app')).toBe('/')
    expect(absoluteParent('C:\\app')).toBe('C:\\')
    expect(absoluteParent('C:/app')).toBe('C:/')
  })

  it('give the last name of a path in a worktree too', () => {
    expect(absoluteName('src/main.rs')).toBe('main.rs')
    expect(absoluteName('main.rs')).toBe('main.rs')
  })
})
