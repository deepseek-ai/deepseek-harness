/** Trusted-publishing setup against an in-memory npm registry: partial failures, resumption, and release gating. */

import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { ReleaseMember } from './families.ts'
import { activate, check, nextStageNumber, stage, trust, verify } from './oidc.ts'
import { attemptEchoed, capture, type CommandResult } from './process.ts'

vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawnSync: vi.fn(),
}))
// The list `check` leaves for the artifact upload goes to the working directory; record it instead of writing it.
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>()
  return { ...original, writeFileSync: vi.fn((path: string, data: string) => { if (path !== 'oidc-pending.json') original.writeFileSync(path, data) }) }
})
vi.mock('./process.ts', () => ({ attemptEchoed: vi.fn(), capture: vi.fn(), isEntry: () => false }))
vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn(async () => {}) }))

interface FakePackage {
  /** Version to whether a trusted publisher published it. */
  versions: Record<string, boolean>
  latest: string
  /** Whether the package trusts the publishing workflow. */
  trusted: boolean
}

let registry: Map<string, FakePackage>
/** npm commands the scripts ran, with the empty package's identity in place of its temporary directory. */
let commands: string[]
/** Answers the next npm write instead of the fake registry; undefined lets the write through. */
let intercept: (command: string) => CommandResult | undefined

const OK: CommandResult = { status: 0, stdout: '', stderr: '' }
const fail = (code: string): CommandResult => ({ status: 1, stdout: '', stderr: `npm error code ${code}\nnpm error reason ${code}\n` })

const members = (...names: string[]): ReleaseMember[] =>
  names.map(name => ({ name: `@deepseek-ai/${name}`, version: '0.4.1-alpha.1', directory: name, manifest: {} }))

function released(trusted: boolean, versions: Record<string, boolean> = { '0.4.0': false }): FakePackage {
  return { versions, latest: Object.keys(versions).at(-1)!, trusted }
}

function fakeFetch(url: string): Response {
  if (url.startsWith('https://actions.test/')) return Response.json({ value: 'github-id-token' })
  const path = decodeURIComponent(new URL(url).pathname)
  const exchange = '/-/npm/v1/oidc/token/exchange/package/'
  if (path.startsWith(exchange)) {
    return registry.get(path.slice(exchange.length))?.trusted
      ? Response.json({ token: 'npm-token' })
      : Response.json({ message: 'OIDC token exchange error - package not found' }, { status: 404 })
  }
  const entry = registry.get(path.slice(1))
  if (entry === undefined) return new Response('', { status: 404 })
  return Response.json({
    'dist-tags': { latest: entry.latest },
    versions: Object.fromEntries(Object.entries(entry.versions).map(([version, oidc]) =>
      [version, { _npmUser: oidc ? { name: 'GitHub Actions', trustedPublisher: { id: 'github' } } : { name: 'maintainer' } }])),
  })
}

function fakeNpm(args: readonly string[]): CommandResult {
  const directory = args.find(arg => arg.startsWith(tmpdir()))!
  const { name, version } = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as { name: string; version: string }
  const command = args.map(arg => arg === directory ? `${name}@${version}` : arg).join(' ')
  commands.push(command)
  const answer = intercept(command)
  if (answer !== undefined) return answer
  if (args[0] === 'stage') registry.set(name, { versions: { '0.0.0-stage': false }, latest: '0.0.0-stage', trusted: false })
  else registry.get(name)!.versions[version] = true
  return OK
}

beforeEach(() => {
  registry = new Map()
  commands = []
  intercept = () => undefined
  vi.stubEnv('ACTIONS_ID_TOKEN_REQUEST_URL', 'https://actions.test/token?api-version=2')
  vi.stubEnv('ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'request-token')
  vi.stubEnv('GITHUB_OUTPUT', '')
  vi.stubEnv('GITHUB_STEP_SUMMARY', '')
  vi.stubGlobal('fetch', vi.fn(async (url: string) => fakeFetch(url)))
  vi.mocked(attemptEchoed).mockImplementation((_command, args) => fakeNpm(args))
  vi.mocked(sleep).mockReset().mockResolvedValue(undefined)
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.mocked(spawnSync).mockReset()
})

it('takes a new package from missing to published through OIDC', async () => {
  const family = members('new', 'old')
  registry.set('@deepseek-ai/old', released(false))

  await stage(family, [])
  for (const entry of registry.values()) entry.trusted = true // `release:oidc trust`, run locally
  await activate(family, [])

  expect(commands).toEqual([
    'stage publish @deepseek-ai/new@0.0.0-stage.0 --tag stage',
    'publish @deepseek-ai/new@0.0.0-stage.1 --tag stage',
    'publish @deepseek-ai/old@0.0.0-stage.1 --tag stage',
  ])
  expect(registry.get('@deepseek-ai/old')!.latest).toBe('0.4.0')
  await expect(check(family, [], true)).resolves.toBeUndefined()
  await expect(verify(family)).resolves.toBeUndefined()
})

it('numbers empty versions after the highest one npm lists, ignoring other versions', () => {
  expect(nextStageNumber(['0.0.0-stage', '0.4.0'])).toBe(1)
  expect(nextStageNumber(['0.0.0-stage', '0.0.0-stage.2', '0.0.0-stage.10', '0.0.0-stage.x', '0.0.10-stage.40'])).toBe(11)
})

describe('check', () => {
  it('reports pending and missing packages to later jobs and to the local trust command', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-oidc-check-'))
    onTestFinished(() => { rmSync(directory, { recursive: true, force: true }) })
    vi.stubEnv('GITHUB_OUTPUT', join(directory, 'output'))
    vi.stubEnv('GITHUB_STEP_SUMMARY', join(directory, 'summary'))
    registry.set('@deepseek-ai/old', released(false)).set('@deepseek-ai/done', released(true, { '0.0.0-stage.1': true, '0.4.0': false }))

    await check(members('new', 'old', 'done'), [], false)

    expect(readFileSync(join(directory, 'output'), 'utf8')).toBe('pending=2\nmissing=1\n')
    const summary = readFileSync(join(directory, 'summary'), 'utf8')
    expect(summary).toMatch(/批准 `npm-stage`[\s\S]*pnpm run release:oidc trust\n[\s\S]*批准 `npm-publish`/u)
    expect(vi.mocked(writeFileSync).mock.calls.find(([path]) => path === 'oidc-pending.json')?.[1])
      .toBe(`${JSON.stringify(['@deepseek-ai/new', '@deepseek-ai/old'], null, 2)}\n`)
  })

  it('asks for the npm-stage approval only when a package is new', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-oidc-check-'))
    onTestFinished(() => { rmSync(directory, { recursive: true, force: true }) })
    vi.stubEnv('GITHUB_STEP_SUMMARY', join(directory, 'summary'))
    registry.set('@deepseek-ai/old', released(false))
    await check(members('old'), [], false)
    expect(readFileSync(join(directory, 'summary'), 'utf8')).not.toContain('npm-stage')
  })

  it('stops a release that contains a package without an OIDC publish', async () => {
    registry.set('@deepseek-ai/old', released(true))
    await expect(check(members('old'), [], true)).rejects.toThrow('@deepseek-ai/old')
  })

  it('selects only the named packages, including initialized ones', async () => {
    registry.set('@deepseek-ai/a', released(true, { '0.0.0-stage.1': true })).set('@deepseek-ai/b', released(true))
    await activate(members('a', 'b'), ['@deepseek-ai/a'])
    expect(commands).toEqual(['publish @deepseek-ai/a@0.0.0-stage.2 --tag stage'])
  })
})

describe('stage', () => {
  it('fails when npm refuses more new names, so that a re-run of the failed job creates the rest', async () => {
    const family = members('a', 'b', 'c')
    intercept = command => command.includes('/b@') ? fail('E429') : undefined
    await expect(stage(family, [])).rejects.toThrow('after 1 of 3. Re-run the failed jobs tomorrow')
    expect([...registry.keys()]).toEqual(['@deepseek-ai/a'])

    intercept = () => undefined
    await stage(family, [])
    expect([...registry.keys()]).toEqual(['@deepseek-ai/a', '@deepseek-ai/b', '@deepseek-ai/c'])
  })

  it('retries a transient failure, and treats a conflict as an earlier attempt that landed', async () => {
    const answers = [fail('E503'), fail('ETIMEDOUT'), fail('E409')]
    intercept = () => {
      if (answers.length === 1) registry.set('@deepseek-ai/a', released(false))
      return answers.shift()
    }
    await stage(members('a', 'b'), [])
    expect(commands.filter(command => command.includes('/a@'))).toHaveLength(3)
    expect([...registry.keys()]).toEqual(['@deepseek-ai/a', '@deepseek-ai/b'])
  })

  it('creates every name first, then waits until npm shows all of them', async () => {
    intercept = () => OK // npm accepts the names but does not show them yet.
    const createdAtPoll: number[] = []
    vi.mocked(sleep).mockImplementation(async (delay) => {
      if (delay !== 15_000) return
      createdAtPoll.push(commands.length)
      registry.set(createdAtPoll.length === 1 ? '@deepseek-ai/b' : '@deepseek-ai/a', released(false))
    })
    await stage(members('a', 'b'), [])
    expect(createdAtPoll).toEqual([2, 2])
  })

  it('fails when npm never shows a new name, instead of asking for trust', async () => {
    intercept = command => command.includes('/b@') ? OK : undefined
    await expect(stage(members('a', 'b'), [])).rejects.toThrow('npm still does not show these new packages; re-run the failed jobs later:\n  @deepseek-ai/b')
  })

  it('fails on any other refusal', async () => {
    intercept = () => fail('E403')
    await expect(stage(members('a'), [])).rejects.toThrow('E403')
  })
})

describe('activate', () => {
  it('publishes trusted packages before failing on the ones that are not ready', async () => {
    registry.set('@deepseek-ai/ready', released(true)).set('@deepseek-ai/untrusted', released(false))

    const failure = await activate(members('ready', 'untrusted', 'absent'), []).catch((error: unknown) => String(error))

    expect(commands).toEqual(['publish @deepseek-ai/ready@0.0.0-stage.1 --tag stage'])
    expect(failure).toContain('2 of 3 package(s) are not initialized')
    expect(failure).toContain('@deepseek-ai/untrusted: npm refuses this workflow (HTTP 404')
    expect(failure).toContain('@deepseek-ai/absent: not on npm yet')
  })

  it('moves to the next number when an attempt fails, since its number may be taken', async () => {
    registry.set('@deepseek-ai/a', released(true))
    intercept = command => command.includes('stage.1 ') ? fail('E403') : undefined
    await activate(members('a'), [])
    expect(registry.get('@deepseek-ai/a')!.versions).toHaveProperty(['0.0.0-stage.2'], true)
  })

  it('counts a successful npm command, without waiting for npm to show the version', async () => {
    registry.set('@deepseek-ai/a', released(true))
    intercept = () => OK
    await expect(activate(members('a'), [])).resolves.toBeUndefined()
    expect(sleep).not.toHaveBeenCalled()
  })

  it('stops publishing after three packages fail and lists the rest', async () => {
    const family = members('a', 'b', 'c', 'd')
    for (const { name } of family) registry.set(name, released(true))
    intercept = () => fail('E500')
    await expect(activate(family, [])).rejects.toThrow('@deepseek-ai/d: not attempted after 3 publish failures')
    expect(commands.some(command => command.includes('/d@'))).toBe(false)
  })
})

it('reads the registry again after a server error, a dropped connection, or a truncated body', async () => {
  registry.set('@deepseek-ai/a', released(true, { '0.0.0-stage.1': true }))
  vi.mocked(fetch)
    .mockResolvedValueOnce(new Response('', { status: 503 }))
    .mockRejectedValueOnce(new TypeError('fetch failed'))
    .mockResolvedValueOnce(new Response(new ReadableStream({ start: (stream) => { stream.error(new Error('terminated')) } })))
  await expect(check(members('a'), [], true)).resolves.toBeUndefined()
  expect(fetch).toHaveBeenCalledTimes(4)
})

it('refuses a release when npm no longer accepts one package, even if it published through OIDC before', async () => {
  registry.set('@deepseek-ai/a', released(true)).set('@deepseek-ai/b', released(false, { '0.0.0-stage.1': true }))
  await expect(verify(members('a', 'b'))).rejects.toThrow('refuses OIDC publishing for 1 package(s); nothing was published')
  expect(commands).toEqual([])
})

describe('re-running after an interruption', () => {
  const family = members('new-a', 'new-b', 'old-a', 'old-b')

  /** The whole initialization as a sequence of jobs, each of which reads its progress from the registry. */
  async function initialize(): Promise<void> {
    await stage(family, [])
    for (const { name } of family) registry.get(name)!.trusted = true
    await activate(family, [])
    await check(family, [], true)
    await verify(family)
  }

  // Two placeholder uploads and four empty versions.
  const writes = [1, 2, 3, 4, 5, 6]
  it.each(writes.flatMap(write => [[write, 'before'], [write, 'after']] as const))(
    'finishes when the runner dies at npm write %i, %s it took effect', async (write, moment) => {
      registry.set('@deepseek-ai/old-a', released(false)).set('@deepseek-ai/old-b', released(false))
      let count = 0
      vi.mocked(attemptEchoed).mockImplementation((_command, args) => {
        count += 1
        if (count === write && moment === 'before') throw new Error('runner died')
        const result = fakeNpm(args)
        if (count === write) throw new Error('runner died')
        return result
      })
      await expect(initialize()).rejects.toThrow('runner died')
      await expect(initialize()).resolves.toBeUndefined()

      // Nothing is written twice: every package has exactly one empty version published through OIDC.
      for (const { name } of family) {
        expect(Object.entries(registry.get(name)!.versions).filter(([, oidc]) => oidc).map(([version]) => version)).toEqual(['0.0.0-stage.1'])
      }
      const done = commands.length
      await initialize()
      expect(commands).toHaveLength(done)
    },
  )
})

it('publishes the next number when a new run starts before npm shows an accepted version', async () => {
  registry.set('@deepseek-ai/a', released(true))
  intercept = () => OK
  await activate(members('a'), [])

  commands = []
  intercept = command => command.includes('0.0.0-stage.1 ') ? fail('E403') : undefined // The hidden version keeps its number.
  await expect(activate(members('a'), [])).resolves.toBeUndefined()
  expect(commands).toEqual(['publish @deepseek-ai/a@0.0.0-stage.1 --tag stage', 'publish @deepseek-ai/a@0.0.0-stage.2 --tag stage'])
})

describe('trust', () => {
  /** Runs waiting for approval, by id. A run that has initialized its packages waits to publish the release and still lists them. */
  let waitingRuns: Record<string, { workflow: string; packages: string[]; initialized?: boolean }>
  const answer = (result: CommandResult) => ({ ...result, pid: 1, output: [], signal: null })

  function fakeGh(args: readonly string[]): string {
    if (args[0] === 'repo') return 'owner/repo'
    if (args[0] === 'run') {
      writeFileSync(join(args.at(-1)!, 'oidc-pending.json'), JSON.stringify(waitingRuns[args[2]!]!.packages))
      return ''
    }
    const path = args[1]!.replace('repos/owner/repo/actions/', '')
    const listed = /^workflows\/(.+)\/runs\?status=waiting$/u.exec(path)
    if (listed !== null) {
      return Object.entries(waitingRuns).filter(([, run]) => run.workflow === listed[1]).map(([id, run]) => `${id}  ${run.workflow}  master`).join('\n')
    }
    const [, id, jobs] = /^runs\/(\d+)(\/jobs)?$/u.exec(path)!
    if (jobs === undefined) return `.github/workflows/${waitingRuns[id!]!.workflow}`
    return waitingRuns[id!]!.initialized ? 'Publish to npm' : 'Activate npm OIDC'
  }

  beforeEach(() => {
    vi.stubGlobal('process', new Proxy(process, {
      get: (target, key): unknown => key === 'stdin' || key === 'stdout' ? { isTTY: true } : Reflect.get(target, key),
    }))
    vi.mocked(capture).mockImplementation((command, args) => {
      if (command === 'gh') return fakeGh(args)
      return args[0] === '--version' ? '11.19.1' : 'maintainer'
    })
    vi.mocked(spawnSync).mockReturnValue(answer(OK))
    waitingRuns = { 7: { workflow: 'release-publish.yml', packages: ['@deepseek-ai/a', '@deepseek-ai/b'] } }
    registry.set('@deepseek-ai/a', released(false)).set('@deepseek-ai/b', released(false)).set('@deepseek-ai/other', released(false))
  })

  const trusted = () => vi.mocked(spawnSync).mock.calls.map(([command, args]) => [command, ...args ?? []].join(' '))

  it('trusts exactly the packages the waiting run lists, continuing past ones already trusted', async () => {
    waitingRuns[8] = { workflow: 'release-publish.yml', packages: ['@deepseek-ai/other'], initialized: true }
    vi.mocked(spawnSync).mockReturnValueOnce(answer(fail('E409')))
    await trust(undefined, false)
    expect(trusted()).toEqual(['a', 'b'].map(name =>
      `npm trust github @deepseek-ai/${name} --repo owner/repo --file release-publish.yml --env npm-publish --allow-publish --yes`))
  })

  it('names the waiting runs when several wait, then trusts the workflow file of the chosen one', async () => {
    waitingRuns[9] = { workflow: 'release-vendor-publish.yml', packages: ['@deepseek-ai/other'] }
    await expect(trust(undefined, false)).rejects.toThrow('7  release-publish.yml  master\n  9  release-vendor-publish.yml  master')
    expect(trusted()).toEqual([])

    await trust('9', false)
    expect(trusted()).toEqual([
      'npm trust github @deepseek-ai/other --repo owner/repo --file release-vendor-publish.yml --env npm-publish --allow-publish --yes',
    ])
  })

  it('fails when no run waits, or when the chosen run publishes nothing to npm', async () => {
    waitingRuns = { 5: { workflow: 'ci.yml', packages: ['@deepseek-ai/a'] } }
    await expect(trust(undefined, false)).rejects.toThrow('no publishing run waits for trust')
    await expect(trust('5', false)).rejects.toThrow('belongs to ci.yml')
    expect(trusted()).toEqual([])
  })

  it('stops at the first other failure so the same command can continue', async () => {
    vi.mocked(spawnSync).mockReturnValue(answer(fail('EOTP')))
    await expect(trust(undefined, false)).rejects.toThrow('stopped at @deepseek-ai/a (0 of 2 done)')
    expect(spawnSync).toHaveBeenCalledOnce()
  })

  it('retries a transient failure before continuing with the next package', async () => {
    vi.mocked(spawnSync).mockReturnValueOnce(answer(fail('E502'))).mockReturnValueOnce(answer(fail('ECONNRESET')))
    await trust(undefined, false)
    expect(trusted().map(command => command.split(' ')[3])).toEqual(['a', 'a', 'a', 'b'].map(name => `@deepseek-ai/${name}`))
  })

  it('trusts the packages that exist, then fails and names the ones npm does not show yet', async () => {
    waitingRuns = { 7: { workflow: 'release-publish.yml', packages: ['@deepseek-ai/a', '@deepseek-ai/new'] } }
    await expect(trust(undefined, false)).rejects.toThrow('before approving npm-publish:\n  @deepseek-ai/new')
    expect(trusted()).toHaveLength(1)
  })
})
