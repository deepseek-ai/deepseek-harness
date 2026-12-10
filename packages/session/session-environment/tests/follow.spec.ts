/** What a Session's log should record about the saved environment it follows. */
import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { Environment, EnvironmentId, Workspace } from '@deepseek-ai/dsh-workspace'
import { followedEnvironment } from '../src/follow.ts'
import type { EnvironmentSource } from '../src/follow.ts'

const WEB = '/code/shop-web'
const API = '/code/shop-api'
const WIKI = '/docs/wiki'

function profile(id: string, [main, ...rest]: [string, ...string[]]): Environment {
  return {
    id: brandString<EnvironmentId>(id), resources: [{ kind: 'dir', path: main }, ...rest.map(path => ({ kind: 'dir' as const, path }))],
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  }
}

/** A registry holding the given environments; `owned` maps a Session id to the default environment of its workspace. */
function registry(profiles: readonly Environment[], owned: Readonly<Record<string, Environment>> = {}): EnvironmentSource {
  // A real registry stores the default environment of every workspace.
  const stored = [...profiles, ...Object.values(owned)]
  const get = (id: EnvironmentId): Environment | undefined => stored.find(entry => entry.id === id)
  return {
    environments: {
      get,
      require: id => get(id) as Environment,
      mainDirectory: id => (get(id) as Environment).resources[0].path,
      setResources: () => Promise.reject(new Error('the decision writes nothing')),
    },
    resolveBySession: (sessionId) => {
      const defaultEnv = owned[sessionId]
      return defaultEnv === undefined ? undefined : { defaultEnvironmentId: defaultEnv.id } as Workspace
    },
  }
}

const session = { id: brandString<SessionId>('follower') } as Session

describe('a Session that follows an environment', () => {
  it('keeps its record while the environment holds the same other folders, in any order', () => {
    const recorded = { id: 'shop', additionalRoots: [API, WIKI] }
    expect(followedEnvironment(registry([profile('shop', [WEB, WIKI, API])]), session, recorded, WEB)).toBe(recorded)
    // A new main folder of the environment changes where new Sessions start, not this Session's other folders.
    expect(followedEnvironment(registry([profile('shop', [API, WEB, WIKI])]), session, recorded, WEB)).toBe(recorded)
  })

  it('takes the complete new list, in the order of the environment, when a folder joins or leaves', () => {
    const recorded = { id: 'shop', additionalRoots: [API, WIKI] }
    expect(followedEnvironment(registry([profile('shop', [WEB, '/code/shop-mobile', API])]), session, recorded, WEB))
      .toEqual({ id: 'shop', additionalRoots: ['/code/shop-mobile', API] })
    expect(followedEnvironment(registry([profile('shop', [WEB])]), session, recorded, WEB))
      .toEqual({ id: 'shop', additionalRoots: [] })
    // The Session's own main folder left the environment: every folder of the environment is another folder.
    expect(followedEnvironment(registry([profile('shop', [API, WIKI, '/code/admin'])]), session, recorded, WEB))
      .toEqual({ id: 'shop', additionalRoots: [API, WIKI, '/code/admin'] })
    // A Session without a starting directory keeps every folder.
    expect(followedEnvironment(registry([profile('shop', [WEB, API])]), session, recorded, undefined))
      .toEqual({ id: 'shop', additionalRoots: [WEB, API] })
  })

  it('keeps its record after the environment was deleted', () => {
    const recorded = { id: 'deleted', additionalRoots: [API] }
    expect(followedEnvironment(registry([profile('shop', [WEB])]), session, recorded, WEB)).toBe(recorded)
  })
})

describe('a Session whose log names no environment', () => {
  it('adopts the default environment of its workspace when it started in that environment\'s main folder', () => {
    const shop = profile('shop', [WEB, API, WIKI])
    expect(followedEnvironment(registry([shop], { follower: shop }), session, undefined, WEB))
      .toEqual({ id: 'shop', additionalRoots: [API, WIKI] })
    expect(followedEnvironment(registry([shop], { follower: profile('single', [WEB]) }), session, undefined, WEB))
      .toEqual({ id: 'single', additionalRoots: [] })
  })

  it('follows none when it started elsewhere, has no starting directory, or belongs to no workspace', () => {
    const shop = profile('shop', [WEB, API])
    expect(followedEnvironment(registry([shop], { follower: shop }), session, undefined, API)).toBeUndefined()
    expect(followedEnvironment(registry([shop], { follower: shop }), session, undefined, undefined)).toBeUndefined()
    expect(followedEnvironment(registry([shop]), session, undefined, WEB)).toBeUndefined()
  })
})
