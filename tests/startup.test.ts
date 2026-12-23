import { describe, expect, it } from 'vitest'
import { libraryWarning, showName } from '../server/startup.ts'

describe('the startup warning', () => {
  it('stays quiet with a library folder, or with LIBRARY_DIR set empty on purpose', () => {
    expect(libraryWarning({ LIBRARY_DIR: '/library' })).toBeUndefined()
    expect(libraryWarning({ LIBRARY_DIR: '' })).toBeUndefined()
  })

  it('warns when there is no library folder', () => {
    expect(libraryWarning({ PATH: '/usr/bin' })).toMatch(/WARNING: no library folder.*Set LIBRARY_DIR=\/library/)
  })

  it('points out a name with a hidden character, and shows it', () => {
    const warning = libraryWarning({ '\u200bLIBRARY_DIR': '/library' })
    expect(warning).toContain('LIBRARY_DIR is not set, but "\\u{200b}LIBRARY_DIR" is')
    expect(libraryWarning({ 'LIBRARY_DIR\u00a0': '/library' })).toContain('"LIBRARY_DIR\\u{a0}"')
    expect(libraryWarning({ library_dir: '/library' })).toContain('"library_dir"')
  })

  it('shows invisible characters in names', () => {
    expect(showName('A\uFEFFB C')).toBe('A\\u{feff}B\\u{20}C')
    expect(showName('LIBRARY_DIR')).toBe('LIBRARY_DIR')
  })
})
