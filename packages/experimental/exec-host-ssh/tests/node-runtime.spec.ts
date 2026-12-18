import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { provisionNode } from '../src/bootstrap/node-runtime.ts'
import { BOOTSTRAP_RELEASES } from '@deepseek-ai/dsh-exec-host/bootstrap-releases'
import type { RuntimeCommandRunner } from '../src/bootstrap/runtime-platform.ts'
import { installerRequest } from './fixtures/installer.ts'

const [pinnedNode] = BOOTSTRAP_RELEASES
const target = { platform: 'linux', arch: 'x64', distribution: 'linux-x64' } as const
const path = '/home/dsh/runtime/node'
const success = (stdout = '') => ({ exitCode: 0, stdout, stderr: '' })
const failure = { exitCode: 42, stdout: '', stderr: 'remote network unavailable' }
const archive = Buffer.from('test archive bytes')
const digest = createHash('sha256').update(archive).digest('hex')
const registry = 'https://trusted.example/download'
const config = {
  host: 'build', version: '26.14.0', sources: [registry] as const,
  downloadTimeoutMs: 1000, downloadStallTimeoutMs: 25,
}
const filename = 'node-v26.14.0-linux-x64.tar.gz'
const manifest = `9${digest.slice(1)}  unrelated.tar.gz\n${digest}  ${filename}\n`
const engine = '^24.22.3 || >=26.13.1'
const active = () => new AbortController().signal

afterEach(() => { vi.unstubAllGlobals() })

it('reuses a verified remote cache without probing a distribution', async () => {
  const run = vi.fn<RuntimeCommandRunner>().mockResolvedValue(success(`${path}\n`))
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  await expect(provisionNode(run, target, config, engine, active())).resolves.toBe(path)
  expect(run).toHaveBeenCalledTimes(1)
  expect(fetch).not.toHaveBeenCalled()
})

it('uses a compatible Node on the destination PATH without a cache lookup, download or upload', async () => {
  const run = vi.fn<RuntimeCommandRunner>()
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const found = { ...target, node: { path: '/usr/local/bin/node', version: '26.13.1' } }
  await expect(provisionNode(run, found, config, engine, active())).resolves.toBe(found.node.path)
  // Neither a configured local executable nor a pinned release without a build for the target is needed.
  await expect(provisionNode(run, found, { ...config, file: '/nonexistent/node' }, engine, active())).resolves.toBe(found.node.path)
  await expect(provisionNode(run, { ...found, distribution: 'linux-riscv64' }, { ...config, version: pinnedNode.version }, engine, active()))
    .resolves.toBe(found.node.path)
  expect(run).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
})

it.each(['24.22.2', '25.9.0', 'v26.14.0-nightly', ''])('provisions managed Node when the Node on PATH reports %j', async (version) => {
  const run = vi.fn<RuntimeCommandRunner>().mockResolvedValue(success(`${path}\n`))
  await expect(provisionNode(run, { ...target, node: { path: '/usr/bin/node', version } }, config, engine, active())).resolves.toBe(path)
  expect(run).toHaveBeenCalledTimes(1)
})

it('starts only a compatible Node on a target without a managed Node build', async () => {
  const run = vi.fn<RuntimeCommandRunner>()
  const unmanaged = { platform: 'posix', arch: 'amd64', distribution: '' } as const
  await expect(provisionNode(run, { ...unmanaged, node: { path: '/usr/local/bin/node', version: '24.22.3' } }, config, engine, active()))
    .resolves.toBe('/usr/local/bin/node')
  await expect(provisionNode(run, { ...unmanaged, node: { path: '/usr/local/bin/node', version: '22.11.0' } }, config, engine, active())).rejects.toMatchObject({
    code: 'EXEC_HOST_SSH_NODE_UNSUPPORTED',
    message: 'Node 22.11.0 at /usr/local/bin/node on build does not satisfy ^24.22.3 || >=26.13.1, and build has no managed Node target. '
      + 'Install a compatible Node there or configure a supported Node executable.',
  })
  expect(run).not.toHaveBeenCalled()
})

it('probes the remote networks and downloads the pinned build there first', async () => {
  const run = vi.fn<RuntimeCommandRunner>(async (command, input) => {
    expect(input).toBeUndefined()
    const request = installerRequest(command)
    if (request.operation === 'probe') return request.url.includes('npmmirror.com') ? success() : failure
    if (request.operation === 'install') {
      expect(request.url).toContain('npmmirror.com')
      expect(request.digest).toBe('061ec3e3062115705b56b51fa9cc330ab50d34b6969387d4e4b1a50c6809acc2')
      return success(path)
    }
    return success()
  })
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const pinned = { ...config, version: pinnedNode.version, sources: ['https://nodejs.org/dist', 'https://npmmirror.com/mirrors/node'] as const }
  await expect(provisionNode(run, target, pinned, engine, active())).resolves.toBe(path)
  expect(run).toHaveBeenCalledTimes(4)
  expect(fetch).not.toHaveBeenCalled()
})

it.each([
  ['remote', 'stall'], ['host', 'stall'], ['remote', 'progress'], ['host', 'progress'],
] as const)('uses available mirrors when the %s primary shows %s after a successful HEAD', async (phase, outcome) => {
  const backup = 'https://backup.example/dist'
  const attempts: string[] = []
  const delay = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })
  const stall = (signal: AbortSignal): Promise<never> => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => { reject(new DOMException('mirror stalled', 'AbortError')) }, { once: true })
  })
  const run = vi.fn<RuntimeCommandRunner>(async (command, input) => {
    if (input !== undefined) return success(path)
    const request = installerRequest(command)
    if (request.operation === 'manifest') return success(manifest)
    if (request.operation !== 'install') return success()
    if (phase === 'host') return failure
    const first = request.url.startsWith(registry)
    attempts.push(first ? 'primary' : 'backup')
    if (!first) return outcome === 'stall' ? success(path) : failure
    if (outcome === 'progress') {
      // Longer than half the overall budget, but active and still within the phase.
      await delay(8000)
      return success(path)
    }
    await delay(Number(request.idleSeconds) * 1000)
    return failure
  })
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (phase !== 'host') return new Response(null, { status: 503 })
    if (init?.method === 'HEAD') return new Response(null, { status: 200 })
    const href = url instanceof Request ? url.url : url
    const first = new URL(href).href.startsWith(registry)
    attempts.push(first ? 'primary' : 'backup')
    if (!first) return outcome === 'stall' ? new Response(archive) : new Response(null, { status: 503 })
    if (!init?.signal) throw new Error('Fixture needs the download cancellation signal')
    if (outcome === 'stall') return await stall(init.signal)
    return new Response(new ReadableStream<Uint8Array>({
      async start(stream) {
        stream.enqueue(archive.subarray(0, 6))
        await delay(4000)
        stream.enqueue(new Uint8Array())
        stream.enqueue(archive.subarray(6, 12))
        await delay(4000)
        stream.enqueue(archive.subarray(12))
        stream.close()
      },
    }))
  })
  vi.stubGlobal('fetch', fetch)
  vi.useFakeTimers()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const timed = new AbortController()
    setTimeout(() => { timed.abort(new DOMException('test budget elapsed', 'TimeoutError')) }, ms)
    return timed.signal
  })
  try {
    const options = { ...config, sources: [registry, backup] as const, downloadTimeoutMs: 12_000 }
    const completed = provisionNode(run, target, options, engine, active()).then(value => ({ value }), (error: unknown) => ({ error }))
    await vi.runAllTimersAsync()
    await expect(completed).resolves.toEqual({ value: path })
    expect(attempts).toEqual(outcome === 'stall' ? ['primary', 'backup'] : ['primary'])
    if (phase === 'host') expect(run.mock.lastCall?.[1]).toEqual(archive)
    else expect(fetch).not.toHaveBeenCalled()
  } finally {
    timeout.mockRestore()
    vi.useRealTimers()
  }
})

it('verifies a local download before sending the same archive over SSH stdin', async () => {
  const run = vi.fn<RuntimeCommandRunner>().mockResolvedValueOnce(success()).mockResolvedValueOnce(success(manifest))
    .mockResolvedValueOnce(failure).mockResolvedValueOnce(success(path))
  const redirected = 'https://cdn.example/real.tar.gz?signature=signed-by-cdn'
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: `${redirected}#fragment` } }))
    .mockResolvedValueOnce(new Response(archive))
  vi.stubGlobal('fetch', fetch)
  await expect(provisionNode(run, target, config, engine, active())).resolves.toBe(path)
  expect(fetch.mock.calls.map(call => call[0])).toEqual([`${registry}/v26.14.0/${filename}`, redirected])
  expect(installerRequest(run.mock.lastCall![0]).digest).toBe(digest)
  expect(run.mock.lastCall?.[1]).toEqual(archive)
})

it.each([
  [new Response('wrong bytes'), 'SHA-256 mismatch'],
  [new Response(null, { status: 302, headers: { location: 'http://cdn.example/plain.tar.gz' } }), 'redirected outside'],
  [new Response('oversize', { headers: { 'Content-Length': `${129 * 1024 * 1024}` } }), 'announced more'],
  [new Response(null, { status: 503 }), 'HTTP 503'],
])('rejects a failed or invalid Host download without uploading it', async (response, message) => {
  const run = vi.fn<RuntimeCommandRunner>().mockResolvedValueOnce(success())
    .mockResolvedValueOnce(success(manifest)).mockResolvedValueOnce(failure)
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))
  await expect(provisionNode(run, target, config, engine, active())).rejects.toThrow(message)
  expect(run).toHaveBeenCalledTimes(3)
})

it('uses the Host for a missing checksum without skipping reachable remote mirrors', async () => {
  const mirror = 'https://regional.example/dist'
  const run = vi.fn<RuntimeCommandRunner>()
    .mockResolvedValueOnce(success()).mockResolvedValueOnce(failure)
    .mockResolvedValueOnce(failure).mockResolvedValueOnce(success()).mockResolvedValueOnce(success(path))
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(manifest))
  vi.stubGlobal('fetch', fetch)
  await expect(provisionNode(run, target, { ...config, sources: [registry, mirror] }, engine, active())).resolves.toBe(path)
  expect(fetch.mock.calls.map(call => call[0])).toEqual([`${registry}/v26.14.0/SHASUMS256.txt`])
  expect(installerRequest(run.mock.lastCall![0]).url).toBe(`${mirror}/v26.14.0/${filename}`)
  expect(run.mock.lastCall?.[1]).toBeUndefined()
})

it('streams a configured local executable without probing a distribution', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-local-runtime-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'node')
  await writeFile(file, archive)
  const run = vi.fn<RuntimeCommandRunner>().mockResolvedValueOnce(success()).mockResolvedValueOnce(success(path))
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  await expect(provisionNode(run, target, { ...config, file: file }, engine, active())).resolves.toBe(path)
  expect(fetch).not.toHaveBeenCalled()
  expect(installerRequest(run.mock.lastCall![0]).digest).toBe(digest)
  expect(run.mock.lastCall?.[1]).toEqual(archive)
  await expect(provisionNode(run, target, { ...config, file: root }, engine, active())).rejects.toThrow('regular Node executable')
})

it('cancels at the remote phase without starting a Host fallback', async () => {
  const stopped = new AbortController()
  const reason = new DOMException('test cancellation', 'AbortError')
  const run = vi.fn<RuntimeCommandRunner>().mockResolvedValueOnce(success()).mockImplementationOnce(async () => {
    stopped.abort(reason)
    return failure
  })
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  await expect(provisionNode(run, target, config, engine, stopped.signal)).rejects.toBe(reason)
  expect(fetch).not.toHaveBeenCalled()
})

it('fails explicitly for a release without a target build or a compatible Node version', async () => {
  const run = vi.fn<RuntimeCommandRunner>()
  await expect(provisionNode(run, { ...target, distribution: 'linux-riscv64' }, { ...config, version: pinnedNode.version }, engine, active()))
    .rejects.toThrow('does not publish linux-riscv64')
  await expect(provisionNode(run, target, { ...config, version: '24.0.0' }, engine, active())).rejects.toThrow('cannot run the execution host daemon')
  expect(run).not.toHaveBeenCalled()
})

it('probes mirrors independently on the Host after both remote probes fail', async () => {
  const mirror = 'https://regional.example/dist'
  const run = vi.fn<RuntimeCommandRunner>(async (command, input) => {
    const request = installerRequest(command)
    if (request.operation === 'manifest') return success(manifest)
    if (request.operation === 'probe' || request.url !== '') return failure
    return input === undefined ? success() : success(path)
  })
  const fetch = vi.fn(async (url: string, { method }: RequestInit) => {
    if (method === 'HEAD') return new Response(null, { status: url.startsWith(mirror) ? 200 : 404 })
    expect(url).toBe(`${mirror}/v26.14.0/${filename}`)
    return new Response(archive)
  })
  vi.stubGlobal('fetch', fetch)
  await expect(provisionNode(run, target, { ...config, sources: [registry, mirror] }, engine, active())).resolves.toBe(path)
  expect(fetch.mock.calls.map(call => call[1].method)).toEqual(['HEAD', 'HEAD', 'GET'])
  expect(run.mock.calls.filter(call => installerRequest(call[0]).operation === 'probe')).toHaveLength(2)
  expect(run.mock.lastCall?.[1]).toEqual(archive)
})

it.each([['cache lookup', []], ['checksum', [success()]], ['archive', [success(), success(manifest)]]] as const)(
  'does not switch to a Host download on SSH transport loss during %s', async (_phase, answers) => {
    const run = vi.fn<RuntimeCommandRunner>()
    for (const answer of answers) run.mockResolvedValueOnce(answer)
    run.mockResolvedValue({ exitCode: 255, stdout: '', stderr: 'host key verification failed' })
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    await expect(provisionNode(run, target, config, engine, active())).rejects.toMatchObject({ code: 'EXEC_HOST_SSH_BOOTSTRAP_FAILED' })
    expect(fetch).not.toHaveBeenCalled()
  },
)

it('uses a pinned Windows executable and rejects a relative path reported by a destination', async () => {
  const windows = { platform: 'win32', arch: 'arm64', distribution: 'win-arm64' } as const
  const run = vi.fn<RuntimeCommandRunner>().mockResolvedValueOnce(success()).mockResolvedValueOnce(success('C:\\Users\\Example\\node.exe'))
  await expect(provisionNode(run, windows, { ...config, version: pinnedNode.version }, engine, active())).resolves.toBe('C:\\Users\\Example\\node.exe')
  for (const [command] of run.mock.calls) {
    expect(installerRequest(command).digest).toBe('172e320db179ce416fc012b96b9917dacfb442beb081de57c4deaed7b5a24644')
  }
  run.mockResolvedValue(success('relative/node'))
  await expect(provisionNode(run, target, config, engine, active())).rejects.toThrow('Invalid Node executable path')
})

it('refuses to download an alternate build not named in the trusted manifest', async () => {
  const run = vi.fn<RuntimeCommandRunner>().mockResolvedValueOnce(success()).mockResolvedValueOnce(success('stale remote manifest'))
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response('missing'))
  vi.stubGlobal('fetch', fetch)
  await expect(provisionNode(run, target, config, engine, active())).rejects.toThrow(`${filename} is not listed`)
  expect(fetch.mock.calls.map(call => call[0])).toEqual([`${registry}/v26.14.0/SHASUMS256.txt`])
  expect(run).toHaveBeenCalledTimes(2)
})

it('bounds manifest bytes even when the server does not announce a length', async () => {
  const run = vi.fn<RuntimeCommandRunner>().mockResolvedValueOnce(success()).mockResolvedValueOnce(failure)
  const body = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(65537)); controller.close() } })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body)))
  await expect(provisionNode(run, target, config, engine, active())).rejects.toThrow('exceeded 65536 bytes')
})

it('bounds redirect chains and does not upload a response without a body', async () => {
  for (const [status, message] of [[302, 'exceeded five redirects'], [204, 'Empty Node distribution response']] as const) {
    const run = vi.fn<RuntimeCommandRunner>().mockResolvedValueOnce(success())
      .mockResolvedValueOnce(success(manifest)).mockResolvedValueOnce(failure)
    const fetch = vi.fn(async () => new Response(null, { status, headers: { location: '/again' } }))
    vi.stubGlobal('fetch', fetch)
    await expect(provisionNode(run, target, config, engine, active())).rejects.toThrow(message)
    expect(fetch).toHaveBeenCalledTimes(status === 302 ? 6 : 1)
    expect(run).toHaveBeenCalledTimes(3)
  }
})

it('reports a missing local override without attempting the network', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-missing-runtime-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const run = vi.fn<RuntimeCommandRunner>()
  await expect(provisionNode(run, target, { ...config, file: join(root, 'missing') }, engine, active())).rejects.toMatchObject({ code: 'EXEC_HOST_SSH_NODE_BOOTSTRAP_FAILED', cause: { code: 'ENOENT' } })
  expect(run).not.toHaveBeenCalled()
})
