/** Moving one npm dist-tag for a whole release, against an in-memory npm registry. */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { apply, plan, releasedMembers } from './dist-tag.ts'
import type { ReleaseMember } from './families.ts'
import { attemptEchoed, type CommandResult } from './process.ts'

vi.mock('./process.ts', () => ({ attemptEchoed: vi.fn(), capture: vi.fn(), isEntry: () => false }))
vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn() }))

const VERSION = '0.4.1-alpha.1'
const OK: CommandResult = { status: 0, stdout: '', stderr: '' }
const fail = (code: string): CommandResult => ({ status: 1, stdout: '', stderr: `npm error code ${code}\n` })

/** Version that `latest` names, by package. Every package has published VERSION unless listed in `unreleased`. */
let latest: Map<string, string>
let unreleased: Set<string>
/** Packages in the order npm was asked to move them. */
let writes: string[]
/** Answers an npm write instead of the fake registry; undefined lets the write through. */
let intercept: (name: string) => CommandResult | undefined

const members = (...names: string[]): ReleaseMember[] =>
  names.map(name => ({ name: `@deepseek-ai/${name}`, version: VERSION, directory: name, manifest: {} }))

beforeEach(() => {
  latest = new Map(['a', 'b', 'c'].map(name => [`@deepseek-ai/${name}`, '0.4.0-rc.1']))
  unreleased = new Set()
  writes = []
  intercept = () => undefined
  vi.stubEnv('GITHUB_OUTPUT', '')
  vi.stubEnv('GITHUB_STEP_SUMMARY', '')
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const name = decodeURIComponent(new URL(url).pathname.slice(1))
    const tag = latest.get(name)
    if (tag === undefined) return new Response('', { status: 404 })
    return Response.json({ 'dist-tags': { latest: tag }, versions: unreleased.has(name) ? { [tag]: {} } : { [tag]: {}, [VERSION]: {} } })
  }))
  vi.mocked(sleep).mockReset().mockResolvedValue(undefined)
  vi.mocked(attemptEchoed).mockImplementation((command, args) => {
    expect([command, ...args.slice(0, 2), ...args.slice(3)]).toEqual(['npm', 'dist-tag', 'add', 'latest'])
    const separator = args[2]!.lastIndexOf('@')
    const name = args[2]!.slice(0, separator)
    writes.push(name.replace('@deepseek-ai/', ''))
    const answer = intercept(name)
    if (answer === undefined) latest.set(name, args[2]!.slice(separator + 1))
    return answer ?? OK
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-dist-tag-'))
  onTestFinished(() => { rmSync(directory, { recursive: true, force: true }) })
  return directory
}

it('imports nothing that has to be installed, since the workflow runs it with plain Node', () => {
  const installed = new Set<string>()
  const files = [join(import.meta.dirname, 'dist-tag.ts')]
  for (const file of files) {
    for (const [, specifier] of readFileSync(file, 'utf8').matchAll(/^(?:import|export|\}) [^\n]*?from '([^']+)'/gmu)) {
      if (specifier!.startsWith('.')) {
        const path = resolve(dirname(file), specifier!)
        if (!files.includes(path)) files.push(path)
      } else if (!specifier!.startsWith('node:')) installed.add(`${file}: ${specifier!}`)
    }
  }
  expect(files.length).toBeGreaterThan(5)
  expect([...installed]).toEqual([])
})

describe('releasedMembers', () => {
  /** A release whose packages differ from those of this repository; it has none of today's on-demand plugins. */
  function checkout(): string {
    const root = temporaryDirectory()
    const write = (directory: string, manifest: object): void => {
      mkdirSync(join(root, directory), { recursive: true })
      writeFileSync(join(root, directory, 'package.json'), JSON.stringify({ version: VERSION, ...manifest }))
    }
    write('apps/cli', { name: '@deepseek-ai/dsh', dependencies: { '@deepseek-ai/dsh-web': VERSION, semver: '^7.0.0' } })
    write('apps/web', { name: '@deepseek-ai/dsh-web', optionalDependencies: { '@deepseek-ai/dsh-removed-since': VERSION } })
    write('packages/core/removed-since', { name: '@deepseek-ai/dsh-removed-since' })
    write('packages/core/hidden', { name: '@deepseek-ai/dsh-hidden', private: true })
    return root
  }

  it('selects exactly the public packages of that release, each after its own dependencies', () => {
    expect(releasedMembers(checkout(), `dsh-v${VERSION}`, []).map(member => member.name))
      .toEqual(['@deepseek-ai/dsh-removed-since', '@deepseek-ai/dsh-web', '@deepseek-ai/dsh'])
  })

  it('selects a subset, and rejects unknown packages and a checkout of another release', () => {
    const root = checkout()
    expect(releasedMembers(root, `dsh-v${VERSION}`, ['@deepseek-ai/dsh', '@deepseek-ai/dsh-web']).map(member => member.name))
      .toEqual(['@deepseek-ai/dsh-web', '@deepseek-ai/dsh'])
    expect(() => releasedMembers(root, `dsh-v${VERSION}`, ['@deepseek-ai/dsh-hidden'])).toThrow('@deepseek-ai/dsh-hidden')
    expect(() => releasedMembers(root, 'dsh-v0.4.0', [])).toThrow(`dsh-v${VERSION} releases`)
  })
})

describe('plan', () => {
  async function planned(...names: string[]): Promise<{ output: string; summary: string }> {
    const directory = temporaryDirectory()
    vi.stubEnv('GITHUB_OUTPUT', join(directory, 'output'))
    vi.stubEnv('GITHUB_STEP_SUMMARY', join(directory, 'summary'))
    await plan(members(...names), 'latest', `dsh-v${VERSION}`)
    return { output: readFileSync(join(directory, 'output'), 'utf8'), summary: readFileSync(join(directory, 'summary'), 'utf8') }
  }

  it('reports each change and leaves out packages that are already right', async () => {
    latest.set('@deepseek-ai/b', VERSION)
    const { output, summary } = await planned('a', 'b', 'c')
    expect(output).toBe('changes=2\n')
    expect(summary).toContain('| `@deepseek-ai/a` | 0.4.0-rc.1 | 0.4.1-alpha.1 |')
    expect(summary).not.toContain('@deepseek-ai/b')
    expect(summary).not.toContain('降级')
  })

  it('warns about packages that would move to a lower version', async () => {
    latest.set('@deepseek-ai/c', '0.4.1-rc.1')
    const { output, summary } = await planned('a', 'c')
    expect(output).toBe('changes=2\n')
    const warning = summary.slice(0, summary.indexOf('<details>'))
    expect(warning).toContain('1 个包会降级')
    expect(warning).toContain('| `@deepseek-ai/c` | 0.4.1-rc.1 | 0.4.1-alpha.1 |')
    expect(warning).not.toContain('@deepseek-ai/a')
  })

  it('fails when npm lacks the version of any package', async () => {
    unreleased.add('@deepseek-ai/b')
    await expect(plan(members('a', 'b', 'never-published'), 'latest', `dsh-v${VERSION}`))
      .rejects.toThrow(`@deepseek-ai/b@${VERSION}\n  @deepseek-ai/never-published@${VERSION}`)
  })

  it('reports nothing to do, which skips the approval', async () => {
    for (const name of latest.keys()) latest.set(name, VERSION)
    expect((await planned('a', 'b', 'c')).output).toBe('changes=0\n')
  })
})

describe('apply', () => {
  it('moves the packages in the given order and writes nothing the second time', async () => {
    await apply(members('c', 'a', 'b'), 'latest')
    expect(writes).toEqual(['c', 'a', 'b'])
    expect([...latest.values()]).toEqual([VERSION, VERSION, VERSION])
    await apply(members('c', 'a', 'b'), 'latest')
    expect(writes).toHaveLength(3)
  })

  it('moves nothing when npm lacks the version of any package', async () => {
    unreleased.add('@deepseek-ai/c')
    await expect(apply(members('a', 'b', 'c'), 'latest')).rejects.toThrow('no tag was moved')
    expect(writes).toEqual([])
  })

  it.each([1, 2, 3].flatMap(write => [[write, 'before'], [write, 'after']] as const))(
    'continues after the runner dies at write %i, %s it took effect', async (write, moment) => {
      intercept = (name) => {
        if (writes.length !== write) return undefined
        if (moment === 'after') latest.set(name, VERSION)
        throw new Error('runner died')
      }
      await expect(apply(members('a', 'b', 'c'), 'latest')).rejects.toThrow('runner died')
      const done = [...latest.values()].filter(version => version === VERSION).length
      intercept = () => undefined
      writes = []
      await apply(members('a', 'b', 'c'), 'latest')
      expect(writes).toHaveLength(3 - done)
      expect([...latest.values()]).toEqual([VERSION, VERSION, VERSION])
    },
  )

  it('retries transient failures, including the conflict npm answers to fast writes', async () => {
    const answers = [fail('E409'), fail('E503')]
    intercept = () => answers.shift()
    await apply(members('a', 'b'), 'latest')
    expect(writes).toEqual(['a', 'a', 'a', 'b'])
  })

  it('moves the other packages when one keeps failing, then names it', async () => {
    intercept = name => name.endsWith('/a') ? fail('E500') : undefined
    await expect(apply(members('a', 'b', 'c'), 'latest')).rejects.toThrow('re-run the failed job:\n  @deepseek-ai/a')
    expect(latest.get('@deepseek-ai/c')).toBe(VERSION)
  })

  it.each(['E401', 'E403', 'ENEEDAUTH'])('stops at once when npm answers %s, and names the token to check', async (code) => {
    intercept = name => name.endsWith('/b') ? fail(code) : undefined
    await expect(apply(members('a', 'b', 'c'), 'latest')).rejects.toThrow(/@deepseek-ai\/b, after 1 of 3\. Check that NPM_STAGE_TOKEN/u)
    expect(writes).toEqual(['a', 'b'])
  })

  it('counts a successful npm command, without waiting for npm to show the move', async () => {
    intercept = () => OK
    await expect(apply(members('a'), 'latest')).resolves.toBeUndefined()
    expect(writes).toEqual(['a'])
    expect(sleep).not.toHaveBeenCalled()
  })

  it('moves a tag to a lower version, since the approval covers it', async () => {
    latest.set('@deepseek-ai/b', '0.5.0')
    await apply(members('a', 'b'), 'latest')
    expect(latest.get('@deepseek-ai/b')).toBe(VERSION)
  })
})
