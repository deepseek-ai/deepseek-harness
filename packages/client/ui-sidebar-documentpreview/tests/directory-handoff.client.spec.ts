import { describe, expect, it } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { revealableDirectory } from '../src/client/directory-handoff.ts'

const SESSION = 's-1' as SessionId
const OTHER = 's-2' as SessionId
const ROOT = '/work/app'

describe('revealableDirectory', () => {
  it('accepts a directory of its own Session, under that Session\'s workspace', () => {
    expect(revealableDirectory({ sessionId: SESSION, path: `${ROOT}/src` }, SESSION, ROOT)).toBe(true)
    // A path the Host has not resolved yet is joined to the Session's directory first.
    expect(revealableDirectory({ sessionId: SESSION, path: 'src' }, SESSION, ROOT)).toBe(true)
    // A trailing separator and `.` segments name the same directory.
    expect(revealableDirectory({ sessionId: SESSION, path: `${ROOT}/src/` }, SESSION, ROOT)).toBe(true)
    expect(revealableDirectory({ sessionId: SESSION, path: `${ROOT}/src/./deep` }, SESSION, ROOT)).toBe(true)
  })

  it('refuses a directory of another Session', () => {
    // The address reads under its own Session, but this pane's tree lists another one.
    expect(revealableDirectory({ sessionId: OTHER, path: '/work/other/src' }, SESSION, '/work/other')).toBe(false)
  })

  it('refuses a directory the browser\'s tree cannot expand to', () => {
    // Outside the workspace root, the root itself — which no row names — and a `..` segment.
    expect(revealableDirectory({ sessionId: SESSION, path: '/elsewhere/src' }, SESSION, ROOT)).toBe(false)
    expect(revealableDirectory({ sessionId: SESSION, path: ROOT }, SESSION, ROOT)).toBe(false)
    expect(revealableDirectory({ sessionId: SESSION, path: `${ROOT}/` }, SESSION, ROOT)).toBe(false)
    expect(revealableDirectory({ sessionId: SESSION, path: '../outside' }, SESSION, ROOT)).toBe(false)
    expect(revealableDirectory({ sessionId: SESSION, path: `${ROOT}/src/../other` }, SESSION, ROOT)).toBe(false)
  })

  it('refuses while the Session\'s directory is unknown', () => {
    expect(revealableDirectory({ sessionId: SESSION, path: `${ROOT}/src` }, SESSION, undefined)).toBe(false)
  })
})
