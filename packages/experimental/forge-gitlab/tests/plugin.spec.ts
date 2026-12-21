import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import ForgeService from '@deepseek-ai/dsh-experimental-forge'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import type { ForgeCommandRule } from '@deepseek-ai/dsh-experimental-forge-session'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GLAB_COMMANDS } from '../src/commands.ts'
import * as ForgeGitLab from '../src/index.ts'
import { liveConfig, omitsGeneratedPage } from '../../../settings/settings/tests/live-config.ts'
import { HOST, merge } from './fixtures.ts'
import { mergeRequestNode } from './status.spec.ts'

let ctx: Context | undefined

/** A `glab` that does not exist, so no test reads the sign-ins of the machine's GitLab CLI. */
const NO_GLAB = { glabCommand: join(tmpdir(), 'forge-gitlab-plugin-spec', 'no-such-glab') }

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
})

/** Command rules registered with {@link RecordingForgeSession} whose registering fiber is live. */
const registered = new Set<ForgeCommandRule>()

/** A `forgeSession` service that records command rule registrations in {@link registered}. */
class RecordingForgeSession extends Service {
  constructor(ctx: Context) {
    super(ctx, 'forgeSession')
  }

  registerCommands(rule: ForgeCommandRule): () => void {
    const dispose = this.ctx.effect(() => {
      registered.add(rule)
      return () => { registered.delete(rule) }
    })
    return () => void dispose()
  }
}

async function forge(): Promise<Context> {
  ctx = new Context()
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(ForgeService)
  return ctx
}

describe('forge-gitlab plugin', () => {
  it('registers the GitLab provider for the configured hosts', async () => {
    const context = await forge()
    await context.plugin(ForgeGitLab, { ...NO_GLAB, hosts: ['gitlab.com', 'GitLab.Example.test'] })

    expect(context.forge.changeRequestFromUrl('https://gitlab.example.test/group/sub/app/-/merge_requests/6')).toEqual({
      repository: { forge: 'gitlab', host: 'gitlab.example.test', owner: 'group/sub', name: 'app' },
      number: 6,
    })
    expect(context.forge.describe('gitlab')).toEqual({ forge: 'gitlab', label: 'GitLab', changeRequestNoun: 'merge-request' })
  })

  it('serves gitlab.com by default', async () => {
    const context = await forge()
    await context.plugin(ForgeGitLab, NO_GLAB)

    expect(context.forge.repositoryFromRemote('git@gitlab.com:group/app.git')).toEqual({ forge: 'gitlab', host: 'gitlab.com', owner: 'group', name: 'app' })
    expect(context.forge.repositoryFromRemote('git@gitlab.example.test:group/app.git')).toBeUndefined()
  })

  it('answers a readiness probe without a glab and keeps serving the configured hosts', async () => {
    const context = await forge()
    await context.plugin(ForgeGitLab, NO_GLAB)

    const readiness = await context.forge.readiness({ forge: 'gitlab', host: 'gitlab.com' }, new AbortController().signal)

    // Windows reports a command path that does not exist as a failed start, the other platforms as a missing tool.
    expect(['tool-missing', 'unavailable']).toContain(readiness.state)
    expect(readiness.signIn).toBeNull()
    expect(context.forge.repositoryFromRemote('git@gitlab.com:group/app.git')).toMatchObject({ forge: 'gitlab', host: 'gitlab.com' })
  })

  it('reports tool-missing on every platform when the host PATH holds no file for a bare glabCommand', async () => {
    const context = await forge()
    await context.plugin(ForgeGitLab, { glabCommand: 'dsh-forge-gitlab-spec-absent-glab' })

    await expect(context.forge.readiness({ forge: 'gitlab', host: 'gitlab.com' }, new AbortController().signal)).resolves.toEqual({
      state: 'tool-missing', message: 'glab was not found: dsh-forge-gitlab-spec-absent-glab', signIn: null,
    })
  })

  it('registers the glab commands with forge-session while both run', async () => {
    const context = await forge()
    await context.plugin(RecordingForgeSession)
    const fiber = context.plugin(ForgeGitLab, NO_GLAB)
    await fiber

    expect([...registered]).toEqual([GLAB_COMMANDS])
    await fiber.dispose()
    expect(registered.size).toBe(0)
  })

  it('unregisters the provider when its fiber is disposed', async () => {
    const context = await forge()
    const fiber = context.plugin(ForgeGitLab, NO_GLAB)
    await fiber

    await fiber.dispose()

    expect(context.forge.changeRequestFromUrl('https://gitlab.com/group/app/-/merge_requests/1')).toBeUndefined()
  })

  it.each([
    [{ glabCommand: '  ' }, 'forge-gitlab: glabCommand must not be empty'],
    [{ hosts: [] }, '$.hosts expected array length >= 1 but got 0'],
    [{ hosts: ['https://gitlab.com'] }, '$.hosts[0] expect string to match regexp'],
    [{ timeoutMs: 0 }, 'forge-gitlab: timeoutMs must be a positive integer no greater than 2147483647'],
    [{ timeoutMs: 2_147_483_648 }, 'forge-gitlab: timeoutMs must be a positive integer no greater than 2147483647'],
    [{ maxOutputBytes: 0 }, 'forge-gitlab: maxOutputBytes must be a positive safe integer'],
    [{ maxReviewThreads: 1.5 }, 'forge-gitlab: maxReviewThreads must be a positive safe integer'],
    [{ maxCommits: 0 }, 'forge-gitlab: maxCommits must be a positive safe integer'],
    [{ statusBatchSize: 0 }, 'forge-gitlab: statusBatchSize must be a positive safe integer'],
    [{ maxConcurrentRequests: -1 }, 'forge-gitlab: maxConcurrentRequests must be a positive safe integer'],
    [{ maxCachedVersionBytes: Number.MAX_SAFE_INTEGER + 1 }, 'forge-gitlab: maxCachedVersionBytes must be a positive safe integer'],
  ])('refuses the configuration %j', async (config, message) => {
    const context = await forge()
    await expect(context.plugin(ForgeGitLab, config)).rejects.toThrow(message)
  })

  it('serves the host list a live edit sets without mounting again', async () => {
    const context = await forge()
    const live = await liveConfig(context, ForgeGitLab, NO_GLAB)
    expect(context.forge.repositoryFromRemote('git@gitlab.example.test:group/app.git')).toBeUndefined()

    await live.update({ hosts: ['gitlab.com', 'gitlab.example.test'] })

    expect(context.forge.repositoryFromRemote('git@gitlab.example.test:group/app.git')).toEqual({ forge: 'gitlab', host: 'gitlab.example.test', owner: 'group', name: 'app' })
    expect(context.forge.repositoryFromRemote('git@gitlab.com:group/app.git')).toBeDefined()
    // Identity only: printing a Fiber walks Context proxies.
    expect(Object.is(live.entry.fiber, live.fiber)).toBe(true)

    await live.update({ hosts: ['gitlab.com'] })
    expect(context.forge.repositoryFromRemote('git@gitlab.example.test:group/app.git')).toBeUndefined()
  })

  it('keeps serving its previous hosts when a live edit adds one another provider serves', async () => {
    const context = await forge()
    context.forge.register({ ...otherProvider(), hosts: ['code.example.test'] })
    const live = await liveConfig(context, ForgeGitLab, NO_GLAB)
    const warned = vi.spyOn(context.logger, 'warn').mockImplementation(() => {})

    await live.update({ hosts: ['gitlab.com', 'code.example.test'] })

    expect(context.forge.repositoryFromRemote('git@gitlab.com:group/app.git')).toMatchObject({ forge: 'gitlab', host: 'gitlab.com' })
    expect(context.forge.changeRequestFromUrl('https://code.example.test/group/app/-/merge_requests/1')).toBeUndefined()
    expect(warned.mock.calls.map((call): unknown => call[0]).some(value => value instanceof AggregateError
      && value.errors.some(member => member instanceof Error
        && member.message === 'forge: host "code.example.test" is already served by the "github" provider'))).toBe(true)
  })

  it('keeps its own instance off the generated Settings pages', async () => {
    await omitsGeneratedPage(async (context) => {
      await context.plugin(LocalSubprocessRuntime)
      await context.plugin(ForgeService)
      return context.plugin(ForgeGitLab, NO_GLAB)
    })
  })

  it('refuses a host the GitHub provider already serves', async () => {
    const context = await forge()
    context.forge.register({ ...otherProvider(), hosts: ['code.example.test'] })

    await expect(context.plugin(ForgeGitLab, { ...NO_GLAB, hosts: ['code.example.test'] }))
      .rejects.toThrow('forge: host "code.example.test" is already served by the "github" provider')
  })
})

/** A provider of the `github` family that serves nothing it is asked. */
function otherProvider(): Parameters<Context['forge']['register']>[0] {
  const never = (): never => { throw new Error('not called') }
  return {
    forge: 'github', hosts: [], label: 'GitHub', changeRequestNoun: 'pull-request',
    repositoryFromRemote: () => undefined, changeRequestFromUrl: () => undefined, changeRequestUrl: never, fetch: never,
    findByHead: never, readiness: never, markReady: never, merge: never, diff: never, fileText: never, fileUrl: never,
  }
}

// The recording `glab` starts through a POSIX shell script.
describe.skipIf(process.platform === 'win32')('forge-gitlab plugin status queries', () => {
  const cleanups: (() => Promise<void>)[] = []

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  })

  /**
   * A `glab` that appends the merge request numbers of each status query to a log and answers a mergeable merge request
   * for each; every other request answers an empty list.
   */
  async function recordingGlab(): Promise<{ readonly command: string; readonly queries: () => Promise<string[][]> }> {
    const root = await mkdtemp(join(tmpdir(), 'forge-gitlab-status-'))
    cleanups.push(async () => { await rm(root, { recursive: true, force: true }) })
    const log = join(root, 'queries.log')
    const script = join(root, 'glab.mjs')
    await writeFile(script, [
      'import { appendFileSync, readFileSync } from \'node:fs\'',
      'if (!process.argv.includes(\'graphql\')) { process.stdout.write(\'[]\'); process.exit(0) }',
      'const { variables } = JSON.parse(readFileSync(0, \'utf8\'))',
      'const numbers = Object.keys(variables).filter(name => /^i\\d+$/.test(name)).map(name => variables[name])',
      `appendFileSync(${JSON.stringify(log)}, numbers.join(' ') + '\\n')`,
      `const project = ${JSON.stringify({ mergeRequestsFfOnlyEnabled: false, mergeRequest: mergeRequestNode() })}`,
      'process.stdout.write(JSON.stringify({ data: Object.fromEntries(numbers.map((_number, index) => [\'m\' + index, project])) }))',
      '',
    ].join('\n'))
    const command = join(root, 'glab')
    await writeFile(command, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`)
    await chmod(command, 0o755)
    return { command, queries: async () => (await readFile(log, 'utf8')).trim().split('\n').map(line => line.split(' ')) }
  }

  it.each([
    ['one merge request each by default', {}, [['1'], ['2'], ['3']]],
    ['the configured number of merge requests', { statusBatchSize: 2 }, [['1', '2'], ['3']]],
  ])('polls the watches of the forge service in status queries of %s', async (_label, config, batches) => {
    const glab = await recordingGlab()
    const context = new Context()
    cleanups.push(async () => { await context.fiber.dispose() })
    await context.plugin(LocalSubprocessRuntime)
    await context.plugin(ForgeService)
    await context.plugin(ForgeGitLab, { glabCommand: glab.command, hosts: [HOST], ...config })
    const mergeable = new Map<number, boolean>()

    for (const number of [1, 2, 3]) {
      context.forge.watch(merge(number), (update) => { if ('snapshot' in update) mergeable.set(number, update.snapshot.mergeReady) })
    }

    await vi.waitFor(() => { expect(mergeable.size).toBe(3) }, { timeout: 10_000 })
    expect([...mergeable.values()]).toEqual([true, true, true])
    // The queries of one poll run side by side, so their order in the log varies.
    expect((await glab.queries()).sort((left, right) => left[0]!.localeCompare(right[0]!))).toEqual(batches)
  })
})

// The reporting `glab` starts through a POSIX shell script.
describe.skipIf(process.platform === 'win32')('forge-gitlab plugin signed-in hosts', () => {
  const cleanups: (() => Promise<void>)[] = []
  const signal = new AbortController().signal
  const REFUSED = 'forge-gitlab: the hosts glab is signed in to are not served: Error: forge: host "code.example.test" is already served by the "github" provider'

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  })

  /**
   * A `glab` whose JSON status report names the hosts last given to `signIn` as signed in and gitlab.com as never signed
   * in. `reads` counts the reports it was asked for and `finished` waits until it has printed that many. Every other
   * request answers a user, and `hang` makes the report never end.
   */
  async function reportingGlab(hang = false): Promise<{
    readonly command: string
    readonly signIn: (...hosts: string[]) => Promise<void>
    readonly reads: () => Promise<number>
    readonly finished: (count: number) => Promise<void>
  }> {
    const root = await mkdtemp(join(tmpdir(), 'forge-gitlab-sign-ins-'))
    cleanups.push(async () => { await rm(root, { recursive: true, force: true }) })
    const report = join(root, 'report.json')
    const log = join(root, 'reads.log')
    await writeFile(log, '')
    const script = join(root, 'glab.mjs')
    await writeFile(script, [
      'import { appendFileSync, readFileSync } from \'node:fs\'',
      'if (process.argv[2] !== \'auth\') { process.stdout.write(JSON.stringify({ username: \'lin\' })); process.exit(0) }',
      `appendFileSync(${JSON.stringify(log)}, 'asked\\n')`,
      `process.on('exit', () => { appendFileSync(${JSON.stringify(log)}, 'printed\\n') })`,
      hang ? 'setInterval(() => {}, 1000)' : `process.stdout.write(readFileSync(${JSON.stringify(report)}, 'utf8')); process.exitCode = 1`,
      '',
    ].join('\n'))
    const command = join(root, 'glab')
    await writeFile(command, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`)
    await chmod(command, 0o755)
    const signIn = async (...hosts: string[]): Promise<void> => {
      await writeFile(report, JSON.stringify({ hosts: [
        { host: 'gitlab.com', state: 'error', token_source: 'none' },
        ...hosts.map(host => ({ host, state: 'success', user: 'lin', token_source: 'keyring' })),
      ] }))
    }
    await signIn()
    const logged = async (line: string): Promise<number> => (await readFile(log, 'utf8')).split('\n').filter(entry => entry === line).length
    const finished = async (count: number): Promise<void> => {
      await vi.waitFor(async () => { expect(await logged('printed')).toBe(count) }, { timeout: 10_000 })
    }
    return { command, signIn, reads: async () => await logged('asked'), finished }
  }

  /** The hosts the GitLab provider lists change requests on. */
  function served(context: Context): readonly string[] {
    return context.forge.viewerSources().find(source => source.forge === 'gitlab')?.hosts ?? []
  }

  async function mounted(): Promise<Context> {
    const context = new Context()
    cleanups.push(async () => { await context.fiber.dispose() })
    await context.plugin(LocalSubprocessRuntime)
    await context.plugin(ForgeService)
    return context
  }

  it('serves the hosts glab is signed in to beside the configured ones', async () => {
    const glab = await reportingGlab()
    await glab.signIn('GitLab.Example.test')
    const context = await mounted()
    await context.plugin(ForgeGitLab, { glabCommand: glab.command })

    await vi.waitFor(() => { expect(served(context)).toEqual(['gitlab.com', 'gitlab.example.test']) }, { timeout: 10_000 })
    expect(context.forge.repositoryFromRemote('git@gitlab.example.test:group/app.git')).toEqual({ forge: 'gitlab', host: 'gitlab.example.test', owner: 'group', name: 'app' })
  })

  it('reads the sign-ins again after each readiness probe', async () => {
    const glab = await reportingGlab()
    const context = await mounted()
    await context.plugin(ForgeGitLab, { glabCommand: glab.command })
    await glab.finished(1)
    expect(served(context)).toEqual(['gitlab.com'])

    await glab.signIn('gitlab.example.test')
    await expect(context.forge.readiness({ forge: 'gitlab', host: 'gitlab.com' }, signal)).resolves.toMatchObject({ state: 'ready' })

    await vi.waitFor(() => { expect(served(context)).toEqual(['gitlab.com', 'gitlab.example.test']) }, { timeout: 10_000 })
    // The same report changes nothing, and a host glab signed out of is no longer served.
    await context.forge.readiness({ forge: 'gitlab', host: 'gitlab.com' }, signal)
    await glab.finished(3)
    expect(served(context)).toEqual(['gitlab.com', 'gitlab.example.test'])
    await glab.signIn()
    await context.forge.readiness({ forge: 'gitlab', host: 'gitlab.com' }, signal)
    await vi.waitFor(() => { expect(served(context)).toEqual(['gitlab.com']) }, { timeout: 10_000 })
  })

  it('keeps serving the signed-in hosts when a live edit changes the configured ones', async () => {
    const glab = await reportingGlab()
    await glab.signIn('gitlab.example.test')
    const context = await mounted()
    const live = await liveConfig(context, ForgeGitLab, { glabCommand: glab.command })
    await vi.waitFor(() => { expect(served(context)).toEqual(['gitlab.com', 'gitlab.example.test']) }, { timeout: 10_000 })

    await live.update({ hosts: ['git.example.test'] })

    expect(served(context)).toEqual(['git.example.test', 'gitlab.example.test'])
  })

  it('serves only the configured hosts while another provider serves a signed-in host', async () => {
    const glab = await reportingGlab()
    await glab.signIn('code.example.test', 'gitlab.example.test')
    const context = await mounted()
    context.forge.register({ ...otherProvider(), hosts: ['code.example.test'] })
    const warned = vi.spyOn(context.logger, 'warn').mockImplementation(() => {})
    const live = await liveConfig(context, ForgeGitLab, { glabCommand: glab.command })

    await vi.waitFor(() => { expect(warned).toHaveBeenCalledWith(REFUSED) }, { timeout: 10_000 })
    expect(served(context)).toEqual(['gitlab.com'])

    // A live edit of the configured hosts is served without the refused signed-in hosts.
    warned.mockClear()
    await live.update({ hosts: ['gitlab.com', 'git.example.test'] })
    expect(served(context)).toEqual(['gitlab.com', 'git.example.test'])
    expect(warned).toHaveBeenCalledWith(REFUSED)

    // A configured host another provider serves is still refused, and the previous hosts keep being served.
    await live.update({ hosts: ['gitlab.com', 'code.example.test'] })
    expect(served(context)).toEqual(['gitlab.com', 'git.example.test'])
  })

  it('keeps serving its hosts and warns when glab did not run to an exit code', async () => {
    const glab = await reportingGlab()
    await glab.signIn('gitlab.example.test')
    const context = await mounted()
    const warned = vi.spyOn(context.logger, 'warn').mockImplementation(() => {})
    // The report is longer than the output limit.
    await context.plugin(ForgeGitLab, { glabCommand: glab.command, maxOutputBytes: 16 })

    await vi.waitFor(() => {
      expect(warned).toHaveBeenCalledWith('forge-gitlab: the hosts glab is signed in to were not read: GlabOutputLimitError: glab auth output exceeds maxOutputBytes')
    }, { timeout: 10_000 })
    expect(served(context)).toEqual(['gitlab.com'])
  })

  it('ends a sign-in read under way when its fiber is disposed', async () => {
    const glab = await reportingGlab(true)
    const context = await mounted()
    const fiber = context.plugin(ForgeGitLab, { glabCommand: glab.command })
    await fiber
    await vi.waitFor(async () => { expect(await glab.reads()).toBe(1) }, { timeout: 10_000 })

    await fiber.dispose()

    expect(context.forge.viewerSources()).toEqual([])
  })
})
