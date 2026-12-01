import { describe, expect, it } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { browserHandoff } from '../src/client/directory-handoff.ts'

const SESSION = 's-1' as SessionId
const OTHER = 's-2' as SessionId
const ROOT = '/work/app'

describe('browserHandoff', () => {
  const handoff = browserHandoff(() => true, SESSION)

  it('hands a directory of its own Session, under that Session\'s workspace, to the file browser', () => {
    expect(handoff({ sessionId: SESSION, path: `${ROOT}/src` }, ROOT)).toBe(true)
    // A path the Host has not resolved yet is joined to the Session's directory first.
    expect(handoff({ sessionId: SESSION, path: 'src' }, ROOT)).toBe(true)
    // A trailing separator and `.` segments name the same directory.
    expect(handoff({ sessionId: SESSION, path: `${ROOT}/src/` }, ROOT)).toBe(true)
    expect(handoff({ sessionId: SESSION, path: `${ROOT}/src/./deep` }, ROOT)).toBe(true)
  })

  it('keeps the preview when the file browser is not registered', () => {
    const unregistered = browserHandoff(() => false, SESSION)
    expect(unregistered({ sessionId: SESSION, path: `${ROOT}/src` }, ROOT)).toBe(false)
  })

  it('keeps the preview for a directory of another Session', () => {
    // The address reads under its own Session, but this pane's tree lists another one.
    expect(handoff({ sessionId: OTHER, path: '/work/other/src' }, '/work/other')).toBe(false)
  })

  it('keeps the preview for a directory the browser\'s tree cannot expand to', () => {
    // Outside the workspace root, the root itself — which no row names — and a `..` segment.
    expect(handoff({ sessionId: SESSION, path: '/elsewhere/src' }, ROOT)).toBe(false)
    expect(handoff({ sessionId: SESSION, path: ROOT }, ROOT)).toBe(false)
    expect(handoff({ sessionId: SESSION, path: `${ROOT}/` }, ROOT)).toBe(false)
    expect(handoff({ sessionId: SESSION, path: '../outside' }, ROOT)).toBe(false)
    expect(handoff({ sessionId: SESSION, path: `${ROOT}/src/../other` }, ROOT)).toBe(false)
  })

  it('keeps the preview while the Session\'s directory is unknown', () => {
    expect(handoff({ sessionId: SESSION, path: `${ROOT}/src` }, undefined)).toBe(false)
  })
})
