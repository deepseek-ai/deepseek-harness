/** Select and provision Node before the SSH host can start its daemon. */

import { createHash } from 'node:crypto'
import { posix, win32 } from 'node:path'
import { satisfies } from 'semver'
import { BOOTSTRAP_RELEASES } from '@deepseek-ai/dsh-exec-host/bootstrap-releases'
import { bootstrapBytes, installBinaryWithFallback, readBootstrapFile, tryBinarySources } from './binary-install.ts'
import { SshExecHostError } from '../errors.ts'
import { runtimeCommand, type RuntimeCommandRunner, type RuntimeOperation, type RuntimeTarget } from './runtime-platform.ts'
import { SILENT_PROGRESS } from '../progress.ts'

const maxBytes = 128 * 1024 * 1024
const maxManifestBytes = 64 * 1024
const sha256 = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex')

/** Managed runtime configuration after Loader validation. */
export interface NodeRuntimeOptions {
  readonly host: string
  readonly version: string
  readonly sources: readonly [string, ...string[]]
  readonly file?: string | undefined
  readonly downloadTimeoutMs: number
  readonly downloadStallTimeoutMs: number
}

const nodeBootstrapFailed = 'EXEC_HOST_SSH_NODE_BOOTSTRAP_FAILED'

function failure(message: string, cause?: unknown): SshExecHostError {
  return new SshExecHostError(nodeBootstrapFailed, message, { cause })
}

function transportFailure(error: unknown): boolean {
  return error instanceof SshExecHostError && error.code === 'EXEC_HOST_SSH_BOOTSTRAP_FAILED'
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
    return await bootstrapBytes(response.body, limit, stop, nodeBootstrapFailed, progress)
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

/** Milliseconds left in the phase, and the share one source may spend without progress so later sources keep time. */
function sourceBudget(phase: DownloadPhase, sourcesLeft: number): { remainingMs: number; idleMs: number } {
  const remainingMs = Math.max(1, Math.floor(phase.deadline - performance.now()))
  return { remainingMs, idleMs: Math.max(1, Math.floor(remainingMs / sourcesLeft)) }
}

async function prefer(
  sources: readonly [string, ...string[]], probe: (source: string, signal: AbortSignal) => Promise<unknown>, signal: AbortSignal,
): Promise<readonly [string, ...string[]]> {
  if (sources.length === 1) return sources
  const finished = new AbortController()
  const stop = AbortSignal.any([signal, finished.signal])
  const probes = sources.map(async (source) => { await probe(source, stop); return source })
  const first = await Promise.any(probes).catch(() => undefined)
  finished.abort()
  await Promise.allSettled(probes)
  signal.throwIfAborted()
  if (first === undefined) return sources
  return [first, ...sources.filter(source => source !== first)]
}

/**
 * Use the Node on the destination's `PATH` when its version satisfies `engine`, which transfers and installs nothing.
 * Otherwise reuse a managed executable or provision it through an authenticated pre-daemon SSH command; a target
 * without a managed Node build fails instead. A configured local file is an explicit trusted executable and takes no
 * network download path. Cancellation never selects another source.
 * @param run - SSH command runner retaining the provider's host-key checks.
 * @param target - OS, Node architecture, release target and `PATH` Node reported by the SSH machine.
 * @param config - exact release, sources, optional predownloaded executable and operation limits.
 * @param engine - Node semver range in the bundled daemon's metadata.
 * @param signal - lifetime of this host connection.
 * @param progress - receives diagnostic lines.
 * @returns absolute executable path on the destination.
 * @throws SshExecHostError when the configured release cannot run the daemon, the target has neither a compatible
 * Node nor a managed build, or acquisition fails; the reason of `signal` when it aborts.
 */
export async function provisionNode(
  run: RuntimeCommandRunner, target: RuntimeTarget, config: NodeRuntimeOptions, engine: string, signal: AbortSignal,
  progress = SILENT_PROGRESS,
): Promise<string> {
  const { host, version, sources, file, downloadTimeoutMs } = config
  if (!satisfies(version, engine)) {
    throw failure(`Node ${version} cannot run the execution host daemon on ${host}; select a bootstrap.node.version matching ${engine}.`)
  }
  if (target.node !== undefined) {
    if (satisfies(target.node.version, engine)) {
      progress.log('info', `Use Node.js ${target.node.version} at ${target.node.path} on ${host}`)
      return target.node.path
    }
    if (target.distribution === '') {
      throw new SshExecHostError('EXEC_HOST_SSH_NODE_UNSUPPORTED', `Node ${target.node.version} at ${target.node.path} on ${host} does not satisfy ${engine}, and ${host} has no managed Node target. Install a compatible Node there or configure a supported Node executable.`)
    }
    progress.log('info', `Node.js ${target.node.version} at ${target.node.path} on ${host} does not satisfy ${engine}`)
  }
  const probeMs = Math.min(config.downloadStallTimeoutMs, downloadTimeoutMs)
  // Cap HEAD request timers separately from the overall download phase.
  const sourceProbeMs = Math.min(probeMs, Math.max(1, Math.floor(downloadTimeoutMs / 2)))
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
    let input: Buffer | undefined
    if (file !== undefined) {
      progress.log('info', `Read local Node.js executable ${file}`)
      input = await readBootstrapFile(file, { label: 'Node', maxBytes, code: nodeBootstrapFailed }, signal)
    }
    const [pinned] = BOOTSTRAP_RELEASES
    const pinnedBuild = version === pinned.version ? pinned.builds.find(build => build.target === target.distribution) : undefined
    const pinnedArtifact = pinnedBuild?.artifact
    if (input === undefined && version === pinned.version && pinnedArtifact === undefined) {
      throw failure(`Node ${version} does not publish ${target.distribution}; configure bootstrap.node.file for that destination.`)
    }
    // Another release follows the distribution layout of the target's platform.
    const platformLayout = target.platform === 'win32' ? { format: 'executable' } as const : { format: 'tar.gz', member: 'bin/node' } as const
    const layout = pinnedArtifact ?? platformLayout
    const directory = `node-v${version}-${target.distribution}`
    const filename = layout.format === 'executable' ? `${target.distribution}/node.exe` : `${directory}.tar.gz`
    const archiveMember = layout.format === 'executable' || input !== undefined ? undefined : `${directory}/${layout.member}`
    const localDigest = input === undefined ? undefined : sha256(input)
    const pinnedRelease = pinnedArtifact?.sha256
    const cacheIdentity = localDigest === undefined ? ['release', pinnedRelease ?? sources] : ['executable', localDigest]
    const key = `${version}-${target.distribution}-${sha256(JSON.stringify(cacheIdentity))}`
    const executableDigest = localDigest ?? (layout.format === 'executable' ? pinnedRelease : undefined)
    const cached = await remote({ kind: 'cached', key, ...(executableDigest === undefined ? {} : { digest: executableDigest }) }, signal)
    if (cached !== '') {
      const executable = checkedPath(cached)
      progress.log('info', `Reuse cached Node.js at ${executable}`)
      return executable
    }
    progress.log('info', `No cached Node.js ${version} (${target.distribution})`)
    const common = { kind: 'install', key, version, maxBytes, ...(archiveMember === undefined ? {} : { archiveMember }) } as const
    const upload = async (bytes: Uint8Array, digest: string): Promise<string> =>
      checkedPath(await remote({ ...common, digest, acquisition: { kind: 'upload' } }, signal, bytes))
    if (input !== undefined && localDigest !== undefined) {
      const installed = await upload(input, localDigest)
      progress.log('info', `Node.js installed at ${installed}`)
      return installed
    }

    const url = (source: string, asset: string): string => `${source.replace(/\/+$/, '')}/v${version}/${asset}`
    // The first configured origin supplies checksums for alternate versions, regardless of mirror latency.
    const authority = url(sources[0], 'SHASUMS256.txt')
    const budget = (ms = downloadTimeoutMs): AbortSignal => AbortSignal.any([signal, AbortSignal.timeout(ms)])
    let expected = pinnedRelease
    if (expected === undefined) {
      progress.log('info', `Read Node.js checksums from ${sources[0]}`)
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
    const newPhase = (): DownloadPhase => ({ deadline: performance.now() + downloadTimeoutMs, signal: budget() })
    progress.log('info', `Download Node.js ${version} on ${host}`)
    const acquired = await installBinaryWithFallback({
      async remote() {
        const phase = newPhase()
        const favored = await prefer(sources, (source, probeStop) => remote({
          kind: 'probeSource', url: url(source, filename), timeoutSeconds: Math.ceil(sourceProbeMs / 1000),
        }, AbortSignal.any([probeStop, AbortSignal.timeout(sourceProbeMs)])), phase.signal)
        return checkedPath(await tryBinarySources(favored, (source, sourcesLeft) => {
          const { remainingMs, idleMs } = sourceBudget(phase, sourcesLeft)
          let stop = phase.signal
          // curl's low-speed timer takes whole seconds. Preserve very short reserves in the SSH caller instead.
          if (idleMs < 1000) stop = AbortSignal.any([stop, AbortSignal.timeout(idleMs)])
          return remote({
            ...common, digest,
            acquisition: { kind: 'download', url: url(source, filename), timeoutSeconds: Math.ceil(remainingMs / 1000), idleMs },
          }, stop)
        }, phase.signal, nodeBootstrapFailed, transportFailure))
      },
      async download() {
        const phase = newPhase()
        const favored = await prefer(sources, (source, probeStop) => request(
          url(source, filename), 'HEAD', AbortSignal.any([probeStop, AbortSignal.timeout(sourceProbeMs)]),
        ), phase.signal)
        return await tryBinarySources(favored, async (source, sourcesLeft) => {
          const asset = url(source, filename)
          const payload = await download(asset, maxBytes, phase.signal, sourceBudget(phase, sourcesLeft).idleMs)
          if (sha256(payload) !== digest) throw failure(`SHA-256 mismatch for ${asset}.`)
          return payload
        }, phase.signal, nodeBootstrapFailed)
      },
      upload: bytes => upload(bytes, digest),
      cannotFallback: transportFailure,
    }, signal, (remoteError) => {
      progress.log('warn', `Downloading Node.js on ${host} failed: ${String(remoteError)}`)
      progress.log('info', `Download Node.js on this host and upload it to ${host}`)
    })
    if (acquired.ok) {
      progress.log('info', `Node.js installed at ${acquired.value}`)
      return acquired.value
    }
    const { remoteError, hostError } = acquired
    throw failure(`Node runtime acquisition failed for ${host} (${target.distribution}): remote download: ${String(remoteError)}; local download and upload: ${String(hostError)}. Check bootstrap.node.sources or configure bootstrap.node.file.`,
      [remoteError, hostError])
  } catch (cause) {
    signal.throwIfAborted()
    if (cause instanceof SshExecHostError) throw cause
    throw failure(`Cannot provision Node ${version} on ${host}: ${String(cause)}. Check destination permissions and bootstrap.node.file.`, cause)
  }
}
