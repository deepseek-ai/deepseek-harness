import { describe, expect, it, vi } from 'vitest'
import type { GlabOutput, GlabRunner } from '../src/glab.ts'
import { GlabMissingError, GlabTimeoutError } from '../src/glab.ts'
import { HOST, readCliHosts, SignedInHosts, SignedInServing } from '../src/sign-ins.ts'
import { json, output } from './fixtures.ts'

const signal = new AbortController().signal

/** One host of the JSON report glab prints for `auth status`. */
interface Reported {
  readonly host: string
  readonly state: 'success' | 'error'
  readonly token_source?: string
  readonly subfolder?: string
}

/** The JSON report of a glab that lists `hosts`; glab exits with 1 when any host fails its check. */
function report(hosts: readonly Reported[]): GlabOutput {
  const failed = hosts.some(entry => entry.state === 'error')
  return output(JSON.stringify({ hosts: hosts.map(entry => ({ ...entry, api_endpoint: `https://${entry.host}/api/v4/` })) }), failed ? 1 : 0)
}

/** A glab that answers each call with the next of `answers`, then repeats the last, and records its arguments. */
function scripted(...answers: (GlabOutput | Error)[]): { readonly run: GlabRunner; readonly calls: (readonly string[])[] } {
  const calls: (readonly string[])[] = []
  const run: GlabRunner = async (args) => {
    calls.push(args)
    const answer = answers[Math.min(calls.length, answers.length) - 1]!
    if (answer instanceof Error) throw answer
    return await Promise.resolve(answer)
  }
  return { run, calls }
}

const signedIn = (host: string): Reported => ({ host, state: 'success', token_source: 'keyring' })
const unreachable = (host: string): Reported => ({ host, state: 'error', token_source: 'keyring' })
const signedOut = (host: string): Reported => ({ host, state: 'error', token_source: 'none' })

describe('host names', () => {
  it.each(['gitlab.com', 'git.example.test:8443', 'GitLab.Example.test', 'localhost'])('accepts %s', (host) => {
    expect(HOST.test(host)).toBe(true)
  })

  it.each(['https://gitlab.com', 'gitlab.com/group', '-gitlab.com', 'gitlab..com', ''])('refuses %j', (host) => {
    expect(HOST.test(host)).toBe(false)
  })
})

describe('GitLab CLI sign-in report', () => {
  it('asks glab for the JSON status of every host and names what it holds for each', async () => {
    const glab = scripted(report([
      signedIn('GitLab.Example.test'), signedOut('gitlab.com'), unreachable('git.example.test:8443'),
      // A token store that could not be read names no source.
      { host: 'locked.example.test', state: 'error' },
    ]))

    await expect(readCliHosts(glab.run, signal)).resolves.toEqual([
      { host: 'gitlab.example.test', signIn: 'verified' },
      { host: 'gitlab.com', signIn: 'none' },
      { host: 'git.example.test:8443', signIn: 'unverified' },
      { host: 'locked.example.test', signIn: 'unverified' },
    ])
    expect(glab.calls).toEqual([['auth', 'status', '--all', '--output', 'json']])
  })

  it('leaves out a GitLab under a path prefix and a host name the provider could not list', async () => {
    const glab = scripted(report([
      { ...signedIn('prefixed.example.test'), subfolder: 'gitlab' }, signedIn('bad host'), { ...signedIn('plain.example.test'), subfolder: '' },
    ]))

    await expect(readCliHosts(glab.run, signal)).resolves.toEqual([{ host: 'plain.example.test', signIn: 'verified' }])
  })

  it.each([
    ['is missing', new GlabMissingError('glab was not found: glab')],
    ['is older than the JSON report', output('', 1, 'Unknown flag: --output.')],
    ['prints another JSON value', json({ hosts: 'gitlab.com' })],
    ['prints a report without hosts', json({})],
  ])('gives no report when glab %s', async (_label, answer) => {
    await expect(readCliHosts(scripted(answer).run, signal)).resolves.toBeUndefined()
  })

  it('gives no report for a read its signal ended', async () => {
    const ended = new AbortController()
    const run: GlabRunner = async () => {
      ended.abort()
      return await Promise.reject(new Error('cancelled'))
    }

    await expect(readCliHosts(run, ended.signal)).resolves.toBeUndefined()
  })

  it('rejects when glab did not run to an exit code', async () => {
    await expect(readCliHosts(scripted(new GlabTimeoutError('glab auth timed out after 30000ms')).run, signal)).rejects.toThrow('glab auth timed out after 30000ms')
  })
})

describe('signed-in hosts', () => {
  it('admits the hosts glab verified, in name order', async () => {
    const hosts = new SignedInHosts(scripted(report([signedIn('b.example.test'), signedOut('gitlab.com'), signedIn('a.example.test'), unreachable('c.example.test')])).run)
    expect(hosts.hosts).toEqual([])

    await expect(hosts.read(signal)).resolves.toBe(true)

    expect(hosts.hosts).toEqual(['a.example.test', 'b.example.test'])
  })

  it('reports no change when glab lists the same hosts in another order', async () => {
    const hosts = new SignedInHosts(scripted(
      report([signedIn('a.example.test'), signedIn('b.example.test')]),
      report([signedIn('b.example.test'), signedIn('a.example.test'), signedIn('A.example.test')]),
    ).run)
    await hosts.read(signal)

    await expect(hosts.read(signal)).resolves.toBe(false)
    expect(hosts.hosts).toEqual(['a.example.test', 'b.example.test'])
  })

  it('keeps an admitted host glab could not reach and drops one it holds no token for or no longer lists', async () => {
    const hosts = new SignedInHosts(scripted(
      report([signedIn('a.example.test'), signedIn('b.example.test'), signedIn('c.example.test')]),
      report([unreachable('a.example.test'), signedOut('b.example.test')]),
    ).run)
    await hosts.read(signal)

    await expect(hosts.read(signal)).resolves.toBe(true)

    expect(hosts.hosts).toEqual(['a.example.test'])
  })

  it.each([
    ['gives no report', output('', 1, 'Unknown flag: --output.')],
    ['is missing', new GlabMissingError('glab was not found: glab')],
  ])('keeps the admitted hosts when glab %s', async (_label, answer) => {
    const hosts = new SignedInHosts(scripted(report([signedIn('a.example.test')]), answer).run)
    await hosts.read(signal)

    await expect(hosts.read(signal)).resolves.toBe(false)
    expect(hosts.hosts).toEqual(['a.example.test'])
  })

  it('keeps the admitted hosts and rejects when glab did not run to an exit code', async () => {
    const hosts = new SignedInHosts(scripted(report([signedIn('a.example.test')]), new GlabTimeoutError('glab auth timed out after 30000ms')).run)
    await hosts.read(signal)

    await expect(hosts.read(signal)).rejects.toThrow('glab auth timed out after 30000ms')
    expect(hosts.hosts).toEqual(['a.example.test'])
  })

  it('admits nothing from a report that arrives after the read was ended', async () => {
    const ended = new AbortController()
    const run: GlabRunner = async () => {
      ended.abort()
      return await Promise.resolve(report([signedIn('a.example.test')]))
    }
    const hosts = new SignedInHosts(run)

    await expect(hosts.read(ended.signal)).resolves.toBe(false)
    expect(hosts.hosts).toEqual([])
  })
})

describe('signed-in serving', () => {
  const REFUSAL = 'forge: host "a.example.test" is already served by the "github" provider'

  /**
   * A serving over a scripted glab that records the signed-in hosts it was asked to serve and its warnings; `refuse`
   * names the calls the registry refuses.
   */
  function serving(refuse: (signedIn: readonly string[]) => boolean, ...answers: (GlabOutput | Error)[]) {
    const glab = scripted(...answers)
    const served: (readonly string[])[] = []
    const warned: string[] = []
    const subject = new SignedInServing(new SignedInHosts(glab.run), (signedIn) => {
      if (refuse(signedIn)) throw new Error(REFUSAL)
      served.push(signedIn)
    }, { warn: (message) => { warned.push(message) } })
    return { subject, served, warned, calls: glab.calls }
  }
  const never = (): boolean => false

  it('serves the hosts a read changes, and nothing after a read that changes none', async () => {
    const { subject, served, calls } = serving(never, report([signedIn('a.example.test')]))

    subject.refresh()
    await vi.waitFor(() => { expect(served).toEqual([['a.example.test']]) })
    subject.refresh()
    await vi.waitFor(() => { expect(calls).toHaveLength(2) })
    await subject.stop()

    expect(served).toEqual([['a.example.test']])
  })

  it('runs one read at a time', async () => {
    const answer = Promise.withResolvers<GlabOutput>()
    const calls: (readonly string[])[] = []
    const served: (readonly string[])[] = []
    const subject = new SignedInServing(new SignedInHosts(async (args) => {
      calls.push(args)
      return await answer.promise
    }), (hosts) => { served.push(hosts) }, { warn: () => {} })

    subject.refresh()
    subject.refresh()
    expect(calls).toHaveLength(1)
    answer.resolve(report([signedIn('a.example.test')]))
    await vi.waitFor(() => { expect(served).toEqual([['a.example.test']]) })
    subject.refresh()

    expect(calls).toHaveLength(2)
    await subject.stop()
  })

  it('warns when the registry refuses a signed-in host a read admitted', async () => {
    const { subject, served, warned } = serving(hosts => hosts.length > 0, report([signedIn('a.example.test')]))

    subject.refresh()

    await vi.waitFor(() => { expect(warned).toEqual([`forge-gitlab: the hosts glab is signed in to are not served: Error: ${REFUSAL}`]) })
    expect(served).toEqual([])
  })

  it('warns when glab did not run to an exit code', async () => {
    const { subject, served, warned } = serving(never, new GlabTimeoutError('glab auth timed out after 30000ms'))

    subject.refresh()

    await vi.waitFor(() => {
      expect(warned).toEqual(['forge-gitlab: the hosts glab is signed in to were not read: GlabTimeoutError: glab auth timed out after 30000ms'])
    })
    expect(served).toEqual([])
  })

  it('serves changed configured hosts with the signed-in ones', async () => {
    const { subject, served } = serving(never, report([signedIn('a.example.test')]))
    subject.configured()
    subject.refresh()
    await vi.waitFor(() => { expect(served).toHaveLength(2) })

    subject.configured()

    expect(served).toEqual([[], ['a.example.test'], ['a.example.test']])
  })

  it('serves changed configured hosts alone and warns while the registry refuses a signed-in host', async () => {
    const { subject, served, warned } = serving(hosts => hosts.length > 0, report([signedIn('a.example.test')]))
    subject.refresh()
    await vi.waitFor(() => { expect(warned).toHaveLength(1) })

    subject.configured()

    expect(served).toEqual([[]])
    expect(warned[1]).toBe(`forge-gitlab: the hosts glab is signed in to are not served: Error: ${REFUSAL}`)
  })

  it('rejects changed configured hosts the registry refuses, with and without signed-in hosts', async () => {
    const refused = serving(() => true, report([signedIn('a.example.test')]))
    expect(() => { refused.subject.configured() }).toThrow(REFUSAL)
    refused.subject.refresh()
    await vi.waitFor(() => { expect(refused.warned).toHaveLength(1) })

    expect(() => { refused.subject.configured() }).toThrow(REFUSAL)
    expect(refused.warned).toHaveLength(1)
    expect(refused.served).toEqual([])
  })

  it('ends the read under way when stopped and serves nothing from it', async () => {
    const answer = Promise.withResolvers<GlabOutput>()
    const served: (readonly string[])[] = []
    const ended: AbortSignal[] = []
    const subject = new SignedInServing(new SignedInHosts(async (_args, signal) => {
      ended.push(signal)
      return await answer.promise
    }), (hosts) => { served.push(hosts) }, { warn: () => {} })
    subject.refresh()

    const stopped = subject.stop()
    expect(ended.map(signal => signal.aborted)).toEqual([true])
    answer.resolve(report([signedIn('a.example.test')]))
    await stopped

    expect(served).toEqual([])
  })
})
