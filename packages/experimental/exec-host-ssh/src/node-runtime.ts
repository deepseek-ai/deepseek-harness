/** Select and provision Node before the SSH host can start its daemon. */

import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { satisfies } from 'semver'
import { SshExecHostError } from './errors.ts'
import { NODE_RUNTIME_SHA256, NODE_RUNTIME_VERSION } from './node-runtime-release.ts'
import { runtimeCommand, type RuntimeOperation } from './runtime-platform.ts'
import type { RuntimeCommandRunner, RuntimeTarget } from './runtime-target.ts'

const maxBytes = 128 * 1024 * 1024
const maxManifestBytes = 64 * 1024
const sha256 = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex')

/** Managed runtime configuration after Loader validation. */
export interface NodeRuntimeOptions {
  readonly host: string
  readonly nodeRuntimeVersion: string
  readonly nodeRuntimeSources: readonly [string, ...string[]]
  readonly nodeRuntimeFile?: string | undefined
  readonly nodeRuntimeDownloadTimeoutMs: number
  readonly downloadStallTimeoutMs: number
}

function failure(message: string, cause?: unknown): SshExecHostError {
  return new SshExecHostError('EXEC_HOST_SSH_NODE_BOOTSTRAP_FAILED', message, { cause })
}

function transportFailure(error: unknown): boolean {
  return error instanceof SshExecHostError && error.code === 'EXEC_HOST_SSH_BOOTSTRAP_FAILED'
}

async function bytes(chunks: AsyncIterable<Uint8Array>, limit: number, signal: AbortSignal, progress?: () => void): Promise<Buffer> {
  const parts: Uint8Array[] = []
  let size = 0
  for await (const chunk of chunks) {
    signal.throwIfAborted()
    size += chunk.byteLength
    if (size > limit) throw failure(`Node runtime response exceeded ${limit} bytes.`)
    parts.push(chunk)
    if (chunk.byteLength > 0) progress?.()
  }
  return Buffer.concat(parts, size)
}

async function readRuntimeFile(path: string, signal: AbortSignal): Promise<Buffer> {
  // Nonblocking open avoids waiting indefinitely on a misconfigured FIFO before checking its type.
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    if (!(await file.stat()).isFile()) throw failure('nodeRuntimeFile must name a regular Node executable.')
    return await bytes(file.createReadStream({ autoClose: false, signal }), maxBytes, signal)
  } finally {
    await file.close()
  }
}

async function request(url: string, method: 'GET' | 'HEAD', signal: AbortSignal): Promise<Response> {
  let endpoint = new URL(url)
  for (let redirects = 0; redirects <= 5; redirects++) {
    const response = await fetch(endpoint.href, { method, signal, redirect: 'manual' })
    if (response.ok) return response
    await response.body?.cancel()
    const location = response.headers.get('location')
    if (![301, 302, 303, 307, 308].includes(response.status) || location === null) {
      throw failure(`Node distribution responded with HTTP ${response.status} for ${url}.`)
    }
    endpoint = new URL(location, endpoint)
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) {
      throw failure('Node distribution redirected outside authenticated HTTPS.')
    }
    endpoint.hash = ''
  }
  throw failure('Node distribution exceeded five redirects.')
}

async function download(url: string, limit: number, signal: AbortSignal, idleMs?: number): Promise<Buffer> {
  const idle = new AbortController()
  const stop = AbortSignal.any([signal, idle.signal])
  let timer: NodeJS.Timeout | undefined
  const progress = (): void => {
    if (idleMs === undefined) return
    clearTimeout(timer)
    timer = setTimeout(() => { idle.abort(new DOMException('Node distribution stopped sending data', 'TimeoutError')) }, idleMs).unref()
  }
  try {
    progress()
    const response = await request(url, 'GET', stop)
    if (response.body === null) throw failure(`Empty Node distribution response for ${url}.`)
    if (Number(response.headers.get('content-length')) > limit) {
      await response.body.cancel()
      throw failure(`Node distribution announced more than ${limit} bytes for ${url}.`)
    }
    return await bytes(response.body, limit, stop, progress)
  } finally {
    clearTimeout(timer)
  }
}

function fromManifest(text: string, filename: string, url: string): string {
  for (const line of text.split('\n')) {
    const match = /^([a-f0-9]{64})[ \t]+\*?(\S+)$/.exec(line.trim())
    if (match?.[2] === filename && match[1] !== undefined) return match[1]
  }
  throw failure(`The Node build ${filename} is not listed in ${url}.`)
}

interface DownloadPhase {
  readonly deadline: number
  readonly signal: AbortSignal
}

async function trySources<T>(
  sources: readonly string[], attempt: (source: string, remainingMs: number, idleMs: number) => Promise<T>,
  phase: DownloadPhase,
): Promise<T> {
  const errors: unknown[] = []
  for (const [index, source] of sources.entries()) {
    phase.signal.throwIfAborted()
    const remainingMs = Math.max(1, Math.floor(phase.deadline - performance.now()))
    // Keep time available for another source when this one has made no progress.
    const idleMs = Math.max(1, Math.floor(remainingMs / (sources.length - index)))
    try {
      return await attempt(source, remainingMs, idleMs)
    } catch (error) {
      if (transportFailure(error)) throw error
      errors.push(error)
    }
  }
  phase.signal.throwIfAborted()
  throw failure(errors.map(error => String(error)).join('; '), errors)
}

async function prefer(
  sources: readonly string[], probe: (source: string, signal: AbortSignal) => Promise<unknown>, signal: AbortSignal,
): Promise<readonly string[]> {
  if (sources.length === 1) return sources
  const finished = new AbortController()
  const stop = AbortSignal.any([signal, finished.signal])
  const probes = sources.map(async (source) => { await probe(source, stop); return source })
  const first = await Promise.any(probes).catch(() => undefined)
  finished.abort()
  await Promise.allSettled(probes)
  signal.throwIfAborted()
  return first === undefined ? sources : [first, ...sources.filter(source => source !== first)]
}

/**
 * Reuse a managed executable or provision it through an authenticated pre-daemon SSH command. A configured local file
 * is an explicit trusted executable and takes no network download path. Cancellation never selects another source.
 * @param run - SSH command runner retaining the provider's host-key checks.
 * @param target - OS, Node architecture and release target reported by the SSH machine.
 * @param config - exact release, sources, optional predownloaded executable and operation limits.
 * @param engine - Node semver range in the bundled daemon's metadata.
 * @param signal - lifetime of this host connection.
 * @returns absolute executable path on the destination.
 */
export async function provisionNode(
  run: RuntimeCommandRunner, target: RuntimeTarget, config: NodeRuntimeOptions, engine: string, signal: AbortSignal,
): Promise<string> {
  const { host, nodeRuntimeVersion: version, nodeRuntimeSources: sources, nodeRuntimeFile, nodeRuntimeDownloadTimeoutMs } = config
  if (!satisfies(version, engine)) {
    throw failure(`Node ${version} cannot run the execution host daemon on ${host}; select a nodeRuntimeVersion matching ${engine}.`)
  }
  const probeMs = Math.min(config.downloadStallTimeoutMs, nodeRuntimeDownloadTimeoutMs)
  // Cap HEAD request timers separately from the overall download phase.
  const sourceProbeMs = Math.min(probeMs, Math.max(1, Math.floor(nodeRuntimeDownloadTimeoutMs / 2)))
  const remote = async (operation: RuntimeOperation, stop: AbortSignal, input?: Uint8Array): Promise<string> => {
    stop.throwIfAborted()
    const result = await run(runtimeCommand(target, operation), input, stop)
    stop.throwIfAborted()
    if (result.exitCode === 255 || result.exitCode === null) {
      throw new SshExecHostError('EXEC_HOST_SSH_BOOTSTRAP_FAILED', `SSH connection failed while preparing Node on ${host}: ${result.stderr}`)
    }
    if (result.exitCode !== 0) throw failure(`SSH Node ${operation.kind} on ${host} exited ${result.exitCode}: ${result.stderr}`)
    return result.stdout.trim()
  }
  const path = target.platform === 'win32' ? win32 : posix
  const checkedPath = (value: string): string => {
    if (!path.isAbsolute(value) || /[\r\n\0]/.test(value)) throw failure(`Invalid Node executable path reported by ${host}.`)
    return value
  }
  try {
    const input = nodeRuntimeFile === undefined ? undefined : await readRuntimeFile(nodeRuntimeFile, signal)
    const filename = target.platform === 'win32' ? `${target.distribution}/node.exe` : `node-v${version}-${target.distribution}.tar.gz`
    const archiveMember = target.platform === 'win32' || input !== undefined ? undefined : `${filename.slice(0, -7)}/bin/node`
    const pinnedDigest = NODE_RUNTIME_SHA256[target.distribution]
    if (input === undefined && version === NODE_RUNTIME_VERSION && pinnedDigest === undefined) {
      throw failure(`Node ${version} does not publish ${target.distribution}; configure nodeRuntimeFile for that destination.`)
    }
    const localDigest = input === undefined ? undefined : sha256(input)
    const pinnedRelease = version === NODE_RUNTIME_VERSION ? pinnedDigest : undefined
    const cacheIdentity = localDigest === undefined ? ['release', pinnedRelease ?? sources] : ['executable', localDigest]
    const key = `${version}-${target.distribution}-${sha256(JSON.stringify(cacheIdentity))}`
    const executableDigest = localDigest ?? (target.platform === 'win32' ? pinnedRelease : undefined)
    const cached = await remote({ kind: 'cached', key, ...(executableDigest === undefined ? {} : { digest: executableDigest }) }, signal)
    if (cached !== '') return checkedPath(cached)
    const common = { kind: 'install', key, version, maxBytes, ...(archiveMember === undefined ? {} : { archiveMember }) } as const
    if (input !== undefined && localDigest !== undefined) {
      return checkedPath(await remote({ ...common, digest: localDigest, acquisition: { kind: 'upload' } }, signal, input))
    }

    const url = (source: string, file: string): string => `${source.replace(/\/+$/, '')}/v${version}/${file}`
    // The first configured origin supplies checksums for alternate versions, regardless of mirror latency.
    const authority = url(sources[0], 'SHASUMS256.txt')
    const budget = (ms = nodeRuntimeDownloadTimeoutMs): AbortSignal => AbortSignal.any([signal, AbortSignal.timeout(ms)])
    let expected = pinnedRelease
    if (expected === undefined) {
      // Reachability of the checksum authority may differ from that of the mirrors serving the binary.
      try {
        const manifest = await remote({ kind: 'manifest', url: authority, timeoutSeconds: Math.ceil(probeMs / 1000) }, budget(probeMs))
        expected = fromManifest(manifest, filename, authority)
      } catch (error) {
        signal.throwIfAborted()
        if (transportFailure(error)) throw error
        expected = fromManifest((await download(authority, maxManifestBytes, budget(probeMs))).toString('utf8'), filename, authority)
      }
    }
    const digest = expected
    const newPhase = (): DownloadPhase => ({ deadline: performance.now() + nodeRuntimeDownloadTimeoutMs, signal: budget() })
    const remotePhase = newPhase()
    try {
      const favored = await prefer(sources, (source, stop) => remote({
        kind: 'probeSource', url: url(source, filename), timeoutSeconds: Math.ceil(sourceProbeMs / 1000),
      }, AbortSignal.any([stop, AbortSignal.timeout(sourceProbeMs)])), remotePhase.signal)
      return checkedPath(await trySources(favored, (source, remainingMs, idleMs) => {
        let stop = remotePhase.signal
        // curl's low-speed timer takes whole seconds. Preserve very short reserves in the SSH caller instead.
        if (idleMs < 1000) stop = AbortSignal.any([stop, AbortSignal.timeout(idleMs)])
        return remote({
          ...common, digest,
          acquisition: { kind: 'download', url: url(source, filename), timeoutSeconds: Math.ceil(remainingMs / 1000), idleMs },
        }, stop)
      }, remotePhase))
    } catch (remoteError) {
      signal.throwIfAborted()
      if (transportFailure(remoteError)) throw remoteError
      const hostPhase = newPhase()
      try {
        const favored = await prefer(sources, (source, stop) => request(
          url(source, filename), 'HEAD', AbortSignal.any([stop, AbortSignal.timeout(sourceProbeMs)]),
        ), hostPhase.signal)
        const local = await trySources(favored, async (source, _remainingMs, idleMs) => {
          const file = url(source, filename)
          const payload = await download(file, maxBytes, hostPhase.signal, idleMs)
          if (sha256(payload) !== digest) throw failure(`SHA-256 mismatch for ${file}.`)
          return payload
        }, hostPhase)
        return checkedPath(await remote({ ...common, digest, acquisition: { kind: 'upload' } }, signal, local))
      } catch (localError) {
        signal.throwIfAborted()
        throw failure(`Node runtime acquisition failed for ${host} (${target.distribution}): remote download: ${String(remoteError)}; local download and upload: ${String(localError)}. Check nodeRuntimeSources or configure nodeRuntimeFile.`,
          [remoteError, localError])
      }
    }
  } catch (cause) {
    signal.throwIfAborted()
    if (cause instanceof SshExecHostError) throw cause
    throw failure(`Cannot provision Node ${version} on ${host}: ${String(cause)}. Check destination permissions and nodeRuntimeFile.`, cause)
  }
}
