/** Which environment a Session starts to follow, and which of an environment's directories are a Session's other directories. */
import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { adoptedEnvironment, otherDirectories } from '../src/follow.ts'
import { savedEnvironments } from './harness.ts'

const WEB = '/code/shop-web'
const API = '/code/shop-api'
const WIKI = '/docs/wiki'

const session = { id: brandString<SessionId>('follower') } as Session

describe('the other directories of a Session that follows an environment', () => {
  it('are the environment\'s directories besides the one the Session started in, in the environment\'s order', () => {
    const environments = savedEnvironments()
    environments.store('shop', [WEB, WIKI, API])
    expect(otherDirectories(environments.source, 'shop', WEB)).toEqual([WIKI, API])
    // A new main directory changes where new Sessions start, not which directories this Session has.
    environments.store('shop', [API, WEB, WIKI])
    expect(otherDirectories(environments.source, 'shop', WEB)).toEqual([API, WIKI])
    environments.store('shop', [WEB])
    expect(otherDirectories(environments.source, 'shop', WEB)).toEqual([])
  })

  it('are every directory of the environment when the Session started outside it or records no directory', () => {
    const environments = savedEnvironments()
    environments.store('shop', [API, WIKI])
    expect(otherDirectories(environments.source, 'shop', WEB)).toEqual([API, WIKI])
    expect(otherDirectories(environments.source, 'shop', undefined)).toEqual([API, WIKI])
  })

  it('are none for an environment that is not stored and where no registry is mounted', () => {
    const environments = savedEnvironments()
    environments.store('shop', [WEB, API])
    environments.remove('shop')
    expect(otherDirectories(environments.source, 'shop', WEB)).toEqual([])
    expect(otherDirectories(undefined, 'shop', WEB)).toEqual([])
  })
})

describe('a Session whose log names no environment', () => {
  it('adopts the default environment of its workspace when it started in that environment\'s main folder', () => {
    const environments = savedEnvironments()
    environments.store('shop', [WEB, API, WIKI])
    environments.account('follower', 'shop')
    expect(adoptedEnvironment(environments.source, session, WEB)).toEqual({ id: 'shop' })
  })

  it('follows none when it started elsewhere, has no starting directory, or belongs to no workspace', () => {
    const environments = savedEnvironments()
    environments.store('shop', [WEB, API])
    expect(adoptedEnvironment(environments.source, session, WEB)).toBeUndefined()
    environments.account('follower', 'shop')
    expect(adoptedEnvironment(environments.source, session, API)).toBeUndefined()
    expect(adoptedEnvironment(environments.source, session, undefined)).toBeUndefined()
  })
})
