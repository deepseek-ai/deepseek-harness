/**
 * SSH transport for the execution host. Each open starts a stdio execution
 * process on the destination through OpenSSH. SSH authenticates the channel; host keys are checked
 * strictly against known_hosts, and an unknown host key, fetched through ssh so
 * proxy settings apply, is trusted only by a pinned fingerprint or a person's confirmation.
 */

import { appendFile, mkdir } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, isAbsolute, posix } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { ExecHostChannel, ExecHostConfirmation, ExecHostCopyRequest, ExecHostOpenContext, ExecHostTransport } from '@deepseek-ai/dsh-exec-host'
import { SubprocessExecutableNotFoundError } from '@deepseek-ai/dsh-subprocess'
import { dshPath, expandHomePath } from '@deepseek-ai/dsh-home-paths'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import schema from '@deepseek-ai/schemastery'
import { z } from 'zod'
import {
  commandRunner, describeEnd, fetchHostKeys, isKnownHost, remoteCommand, resolveDestination, sshOptionQuote,
  type CommandRunner, type RemoteDaemon, type ScannedKey, type SshDestination,
} from './openssh.ts'
import { bootstrapDaemon, loadDaemon, type Installation } from './bootstrap.ts'
import { SshExecHostError } from './errors.ts'
import { RIPGREP_RELEASE } from './ripgrep.ts'
import { provisionNode } from './node-runtime.ts'
import { NODE_RUNTIME_VERSION } from './node-runtime-release.ts'
import { isRuntimeSource, NODE_RUNTIME_SOURCES } from './node-runtime-sources.ts'
import { probeRuntimeTarget, type RuntimeCommandRunner } from './runtime-target.ts'
import { EXEC_HOST_DAEMON_UPGRADE_REQUIRED } from '@deepseek-ai/dsh-exec-host'

export { SshExecHostError } from './bootstrap.ts'

/** Cordis plugin name. */
export const name = 'exec-host-ssh'
/** Services the transport registers with and starts OpenSSH through. */
export const inject = ['execHosts', 'subprocess']

/** Acquisition options shared by the managed executables. */
interface BinaryBootstrapConfig {
  /** At least one source base URL. Replaces the legacy Node source list or ripgrep registry. */
  sources?: string[]
  /** Absolute local path (or `~/` path) to a destination executable. Supplying a file skips downloads. */
  file?: string
  /** Download budget in milliseconds on the destination and then on this host. */
  downloadTimeoutMs?: number
}

/** One SSH execution host; no model argument selects these values. */
export interface Config {
  /** Provider-owned registry key; omission derives it from the SSH destination. */
  handle?: string
  /** User-facing name; omission uses the SSH destination. */
  displayName?: string
  /** OpenSSH configuration file; omission uses the normal OpenSSH search. */
  configFile?: string
  /** OpenSSH destination or `ssh_config` alias; user, key and proxy settings come from the user's OpenSSH configuration. */
  host: string
  /**
   * Absolute daemon destination. Omission uses `~/.cache/dsh/daemon/daemon-<protocol major>.js` on the remote
   * machine, so releases of different protocol majors share one destination.
   */
  daemonPath?: string
  /** Use this destination executable instead of provisioning Node. Omit for managed Node. Incompatible with a local Node file. */
  node?: string
  /** Managed executable options. Each omitted field uses the corresponding flat setting or its default. */
  bootstrap?: {
    /** Node sources are HTTPS distribution bases. The first supplies checksums for unpinned releases. */
    node?: BinaryBootstrapConfig & {
      /** Exact managed Node release, including when a local executable is supplied. */
      version?: string
    }
    /** Ripgrep sources are HTTP(S) npm registry bases for the pinned `@vscode/ripgrep` tarball. */
    ripgrep?: BinaryBootstrapConfig & {
      /**
       * Total ripgrep installation budget in milliseconds. Keep below the registry's `connectTimeoutMs`.
       * When it expires, the daemon starts without ripgrep.
       */
      installTimeoutMs?: number
    }
    /** Node source and checksum probe budget, and maximum time without data during a ripgrep download, in milliseconds. */
    downloadStallTimeoutMs?: number
  }
  /** Exact version of managed Node, including when a local executable is supplied. */
  nodeRuntimeVersion?: string
  /** HTTPS distribution bases, in checksum authority order. The first provides checksums for unpinned releases. */
  nodeRuntimeSources?: string[]
  /** Absolute local path (or `~/` path) to a trusted Node executable built for the destination. Skips downloads. */
  nodeRuntimeFile?: string
  /** Download budget in milliseconds, applied separately to the destination and Host. */
  nodeRuntimeDownloadTimeoutMs?: number
  /** `SHA256:` host-key fingerprints trusted without confirmation when the host is not yet in known_hosts. */
  hostKeys: string[]
  /** Absolute known_hosts file where trusted keys are recorded; read before the user's own files. Omission uses the DSH state directory. */
  knownHostsFile?: string
  /** `ssh` argv prefix; it cannot contain options, so the transport's host-key options always apply. Use ssh_config for options. */
  ssh: string[]
  /** `ssh-keygen` argv prefix. */
  sshKeygen: string[]
  /**
   * `scp` argv prefix without options, such as `['scp']`, which copies files with OpenSSH `scp`. The default, an empty
   * prefix, copies through the daemon, as a missing executable does.
   */
  scp?: string[]
  /** Grace between termination and forced kill of OpenSSH processes. */
  killGraceMs: number
  /** Retained bytes of OpenSSH standard error and helper output. */
  maxOutputBytes: number
  /**
   * npm registry base URL from which the destination, and failing that this host, downloads the pinned
   * `@vscode/ripgrep-<platform>-<arch>` tarball that `glob` and `grep` run on the destination.
   */
  npmRegistry: string
  /** Time one ripgrep tarball download may take, on the destination and then on this host. */
  downloadTimeoutMs: number
  /** Time one ripgrep tarball download may go without receiving bytes. */
  downloadStallTimeoutMs: number
  /**
   * Time the whole ripgrep installation may take: both downloads and the upload. It runs while the execution host connects,
   * so it stays below the registry's `connectTimeoutMs`; when it runs out, the daemon starts without ripgrep.
   */
  ripgrepInstallTimeoutMs: number
}

const nodeRuntimeDownloadTimeoutMs = 12_000
const nodeVersionPattern = /^\d+\.\d+\.\d+$/
const nodeSourcePattern = /^https:\/\/[^/?#@\\\s]+(?:\/[^?#\\\s]*)?$/
const registrySourcePattern = /^https?:\/\/[^/?#@\\\s]+(?:\/[^?#\\\s]*)?$/
const nodeSourceError = 'Expected a plain HTTPS base URL'
const registrySourceError = 'Expected a plain HTTP or HTTPS npm registry base URL'

function sourceUrl(pattern: RegExp, message: string): schema<string> {
  return schema.transform(schema.string().pattern(pattern), (value) => {
    if (!URL.canParse(value)) throw new schema.ValidationError(message, {})
    return value
  })
}

/* v8 ignore next -- SSH provider execution is POSIX-tested; retain Windows host-path syntax for the bootstrap files. */
const localFilePattern = process.platform === 'win32' ? /^(?:~?[\\/]|[a-zA-Z]:[\\/])/ : /^~?\//
const bootstrapTimeout = schema.natural().min(1).max(2_147_483_647)
const binaryBootstrapFields = {
  file: schema.string().pattern(localFilePattern),
  downloadTimeoutMs: bootstrapTimeout,
}

/** Loader configuration with defaults. */
export const Config: schema<Partial<Config>, Config> = schema.object({
  handle: schema.string().min(1),
  displayName: schema.string().min(1),
  configFile: schema.string().min(1),
  host: schema.string().min(1).pattern(/^[^-]/).required(),
  daemonPath: schema.string().pattern(/^(?:\/|[a-zA-Z]:[\\/]|\\\\)/),
  node: schema.string().min(1),
  // Clear Schemastery's implicit empty defaults so omitted bootstrap fields fall back to the flat settings.
  bootstrap: schema.object({
    node: schema.object({
      ...binaryBootstrapFields,
      sources: schema.array(sourceUrl(nodeSourcePattern, nodeSourceError)).min(1).extra('default', undefined),
      version: schema.string().pattern(nodeVersionPattern),
    }).extra('default', undefined),
    ripgrep: schema.object({
      ...binaryBootstrapFields,
      sources: schema.array(sourceUrl(registrySourcePattern, registrySourceError)).min(1).extra('default', undefined),
      installTimeoutMs: bootstrapTimeout,
    }).extra('default', undefined),
    downloadStallTimeoutMs: bootstrapTimeout,
  }).extra('default', undefined),
  nodeRuntimeVersion: schema.string().pattern(nodeVersionPattern).default(NODE_RUNTIME_VERSION),
  nodeRuntimeSources: schema.array(schema.string().pattern(/^https:\/\//)).min(1).default(NODE_RUNTIME_SOURCES),
  nodeRuntimeFile: schema.string().min(1),
  nodeRuntimeDownloadTimeoutMs: bootstrapTimeout.default(nodeRuntimeDownloadTimeoutMs),
  hostKeys: schema.array(schema.string().pattern(/^SHA256:/)).default([]),
  /* v8 ignore next -- SSH provider execution is POSIX-tested; retain Windows host-path syntax for config compatibility. */
  knownHostsFile: schema.string().pattern(process.platform === 'win32' ? /^(?:[a-zA-Z]:[\\/]|\\\\|\/)/ : /^\//),
  ssh: schema.array(schema.string().min(1).pattern(/^[^-]/)).min(1).default(['ssh']),
  sshKeygen: schema.array(schema.string().min(1).pattern(/^[^-]/)).min(1).default(['ssh-keygen']),
  scp: schema.array(schema.string().min(1).pattern(/^[^-]/)).default([]),
  killGraceMs: schema.natural().min(1).max(2_147_483_647).default(2000),
  maxOutputBytes: schema.natural().min(1).max(Number.MAX_SAFE_INTEGER).default(64 * 1024),
  npmRegistry: schema.string().pattern(/^https?:\/\//).default('https://registry.npmjs.org'),
  downloadTimeoutMs: bootstrapTimeout.default(10_000),
  downloadStallTimeoutMs: bootstrapTimeout.default(5000),
  ripgrepInstallTimeoutMs: bootstrapTimeout.default(20_000),
})

// OpenSSH keeps the first value of each option, so a prefix option could override the enforced ones.
const argv = z.tuple([z.string().min(1)], z.string().refine(word => !word.startsWith('-'), 'tool prefixes must not contain options'))
const runtimeSource = z.string().refine(isRuntimeSource, 'nodeRuntimeSources must contain plain HTTPS base URLs')
const nodeSource = z.string().refine(value => nodeSourcePattern.test(value) && URL.canParse(value), nodeSourceError)
const registrySource = z.string().refine(value => registrySourcePattern.test(value) && URL.canParse(value), registrySourceError)
const timeoutMs = z.number().int().positive().max(2_147_483_647)
const binaryBootstrapShape = {
  file: z.string().refine(value => localFilePattern.test(value) && !value.includes('\0'), 'File must be absolute or start with ~/')
    .transform(expandHomePath).optional(),
  downloadTimeoutMs: timeoutMs.optional(),
}
const configSchema = z.object({
  handle: z.string().min(1).optional(), displayName: z.string().min(1).optional(), configFile: z.string().min(1).optional(), host: z.string().min(1).refine(host => !host.startsWith('-'), 'host must not start with a dash'),
  daemonPath: z.string().regex(/^(?:\/|[a-zA-Z]:[\\/]|\\\\)/, 'daemonPath must be an absolute path on the destination').optional(),
  node: z.string().min(1).optional(),
  bootstrap: z.strictObject({
    node: z.strictObject({
      ...binaryBootstrapShape,
      sources: z.tuple([nodeSource], nodeSource).optional(),
      version: z.string().regex(nodeVersionPattern).optional(),
    }).optional(),
    ripgrep: z.strictObject({
      ...binaryBootstrapShape,
      sources: z.tuple([registrySource], registrySource).optional(),
      installTimeoutMs: timeoutMs.optional(),
    }).optional(),
    downloadStallTimeoutMs: timeoutMs.optional(),
  }).optional(),
  nodeRuntimeVersion: z.string().regex(nodeVersionPattern).default(NODE_RUNTIME_VERSION),
  nodeRuntimeSources: z.tuple([runtimeSource], runtimeSource).default(NODE_RUNTIME_SOURCES),
  nodeRuntimeFile: z.string().transform(expandHomePath)
    .refine(isAbsolute, 'nodeRuntimeFile must be absolute or start with ~/').optional(),
  nodeRuntimeDownloadTimeoutMs: timeoutMs.default(nodeRuntimeDownloadTimeoutMs),
  hostKeys: z.array(z.string().startsWith('SHA256:')),
  knownHostsFile: z.string().refine(isAbsolute, 'knownHostsFile must be an absolute path').optional(),
  ssh: argv, sshKeygen: argv, scp: z.union([z.tuple([]), argv]).default([]),
  killGraceMs: z.number().int().positive().max(2_147_483_647), maxOutputBytes: z.number().int().positive(),
  npmRegistry: z.url({ protocol: /^https?$/, error: 'npmRegistry must be an http or https URL' }),
  downloadTimeoutMs: timeoutMs,
  downloadStallTimeoutMs: timeoutMs,
  ripgrepInstallTimeoutMs: timeoutMs,
}).strict().superRefine((value, context) => {
  if (value.node === undefined) return
  if (value.bootstrap?.node?.file !== undefined) {
    context.addIssue({ code: 'custom', path: ['bootstrap', 'node', 'file'], message: 'Configure either node or bootstrap.node.file, not both.' })
  } else if (value.nodeRuntimeFile !== undefined) {
    context.addIssue({ code: 'custom', path: ['nodeRuntimeFile'], message: 'Configure either node or nodeRuntimeFile, not both.' })
  }
})

function resolveBootstrap(config: z.infer<typeof configSchema>) {
  const { node, ripgrep, downloadStallTimeoutMs = config.downloadStallTimeoutMs } = config.bootstrap ?? {}
  const ripgrepSources: readonly [string, ...string[]] = ripgrep?.sources ?? [config.npmRegistry]
  return {
    node: {
      host: config.host,
      version: node?.version ?? config.nodeRuntimeVersion,
      sources: node?.sources ?? config.nodeRuntimeSources,
      file: node?.file ?? config.nodeRuntimeFile,
      downloadTimeoutMs: node?.downloadTimeoutMs ?? config.nodeRuntimeDownloadTimeoutMs,
      downloadStallTimeoutMs,
    },
    ripgrep: {
      ripgrepSources,
      ripgrepFile: ripgrep?.file,
      downloadTimeoutMs: ripgrep?.downloadTimeoutMs ?? config.downloadTimeoutMs,
      downloadStallTimeoutMs,
      ripgrepInstallTimeoutMs: ripgrep?.installTimeoutMs ?? config.ripgrepInstallTimeoutMs,
    },
  }
}

/** No trusted host key was available and no person confirmed one; code `EXEC_HOST_SSH_HOST_KEY_UNTRUSTED`. */
export class SshHostKeyUntrustedError extends HarnessError {
  /** @param message - the host and the fingerprints to verify and pin. */
  constructor(message: string) {
    super(message, 'EXEC_HOST_SSH_HOST_KEY_UNTRUSTED')
  }
}

/**
 * Register the configured SSH execution host.
 * @param ctx - execution host and subprocess provider.
 * @param config - destination, daemon location and trust settings.
 */
export function apply(ctx: Context, config: Config): void {
  const parsed = configSchema.parse(config)
  const bootstrap = resolveBootstrap(parsed)
  const configArgs = parsed.configFile === undefined ? [] : ['-F', expandHomePath(parsed.configFile)]
  const ssh: [string, ...string[]] = [parsed.ssh[0], ...parsed.ssh.slice(1), ...configArgs]
  const info = { handle: ctx.execHosts.handle(parsed.handle ?? `ssh-${parsed.host}`), displayName: parsed.displayName ?? parsed.host }
  const resolved = { ...parsed, ssh }
  const knownHostsFile = resolved.knownHostsFile ?? dshPath('state', 'exec-host-ssh', 'known_hosts')
  const cwd = dirname(knownHostsFile)
  const run = commandRunner(ctx.subprocess, cwd, resolved.killGraceMs, resolved.maxOutputBytes)
  const prepareConnection = async (context: Pick<ExecHostOpenContext, 'signal' | 'confirm'>): Promise<readonly string[]> => {
    await mkdir(cwd, { recursive: true, mode: 0o700 })
    const destination = await resolveDestination(run, ssh, resolved.host, context.signal)
    await trust(run, resolved, knownHostsFile, destination, context)
    return sshConnectionOptions([knownHostsFile, ...destination.userKnownHostsFiles])
  }
  // A daemon this provider cannot reconcile is reported once: later opens fail with that report instead of repeating
  // the SSH round trips, and only a provider reload clears it, including after the file is replaced.
  let refused: SshExecHostError | undefined
  // A failed ripgrep installation is reported once: later connections start the daemon without ripgrep and download
  // nothing, until a provider reload clears it.
  let ripgrepFailure: string | undefined
  const transport: ExecHostTransport = {
    async open(context) {
      if (refused !== undefined) throw refused
      const connection = await prepareConnection(context)
      const remoteRun: RuntimeCommandRunner = (command, input, signal) => run(ssh, [
        '-T', ...connection, '--', resolved.host, command,
      ], { signal, ...input === undefined ? {} : { input } })
      const bundle = await loadDaemon()
      const target = await probeRuntimeTarget(remoteRun, context.signal, resolved.node !== undefined)
      const shell = target.platform === 'win32' ? 'windows' : 'posix'
      if (resolved.daemonPath !== undefined && !(shell === 'windows'
        ? /^(?:[a-zA-Z]:[\\/]|\\\\)/.test(resolved.daemonPath) : posix.isAbsolute(resolved.daemonPath))) {
        throw new SshExecHostError('EXEC_HOST_SSH_BOOTSTRAP_FAILED', `daemonPath must be an absolute path on ${resolved.host}.`)
      }
      const node = resolved.node ?? await provisionNode(remoteRun, target, bootstrap.node, bundle.node, context.signal)
      let installed: Installation
      try {
        const release = ripgrepFailure === undefined ? RIPGREP_RELEASE : undefined
        installed = await bootstrapDaemon(remoteRun, {
          host: resolved.host, daemonPath: resolved.daemonPath, node, shell, ...bootstrap.ripgrep,
        }, bundle, release, context.signal)
      } catch (error) {
        if (error instanceof SshExecHostError && error.code === EXEC_HOST_DAEMON_UPGRADE_REQUIRED) refused = error
        throw error
      }
      const { daemonPath, digest, ripgrep } = installed
      if (ripgrep !== undefined && 'failure' in ripgrep) {
        ripgrepFailure = ripgrep.failure
        ctx.logger.warn('exec-host-ssh: %s, so glob and grep fail in execution host "%s" until this provider reloads', ripgrep.failure, info.handle)
      }
      const remote = { ...resolved, node, shell, daemonPath, digest, ripgrep: ripgrep !== undefined && 'path' in ripgrep ? ripgrep.path : undefined } satisfies RemoteDaemon
      return connect(ctx, remote, cwd, connection, context.signal)
    },
    async copy(request, options) {
      const { signal, maxBytesPerSecond, compression, onProgress } = options
      signal.throwIfAborted()
      const [program, ...prefix] = resolved.scp
      const operands = scpOperands(resolved.host, request)
      const kibibits = maxBytesPerSecond === undefined ? undefined : Math.floor(maxBytesPerSecond / 128)
      // scp's -S accepts one executable, not an argv prefix. Do not silently select another SSH client.
      if (program === undefined || operands === undefined || parsed.ssh.length !== 1 || kibibits === 0) return 'unsupported'
      let executable: string
      try {
        executable = await ctx.subprocess.resolveExecutable(program, undefined, signal)
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof SubprocessExecutableNotFoundError) return 'unsupported'
        throw error
      }
      const connection = await prepareConnection(options)
      const sshExecutable = await ctx.subprocess.resolveExecutable(parsed.ssh[0], undefined, signal)
      const args = ['-s', '-S', sshExecutable, ...configArgs, ...connection, '-o', 'ControlPath=none',
        '-o', compression === true ? 'Compression=yes' : 'Compression=no']
      if (kibibits !== undefined) args.push('-l', String(Math.min(kibibits, 2_147_483_647)))
      // scp prints each acknowledged SFTP write and each received range only as debug output, whose wording can change
      // between OpenSSH versions; an unrecognized line reports nothing, and the exit status alone decides the copy.
      // -vvv also prints these status lines without a debug prefix; they are not part of a failure.
      const verbose = /^(debug\d: |Executing: program |Authenticated to |Transferred: |Bytes per second: )/
      const record = request.direction === 'upload' ? /ack for \d+ (\d+) bytes at \d+$/ : /Received data (\d+) -> (\d+)$/
      let bytes = 0
      const progress = onProgress === undefined ? {} : { stderrLine: (line: string): boolean => {
        const [, first, last] = record.exec(line) ?? []
        if (first !== undefined) {
          bytes += last === undefined ? Number(first) : Number(last) - Number(first) + 1
          onProgress(bytes)
        }
        return !verbose.test(line)
      } }
      if (onProgress !== undefined) args.push('-vvv')
      const result = await run([executable, ...prefix], [...args, '--', ...operands], { signal, ...progress })
      signal.throwIfAborted()
      if (result.exitCode === 0) return 'copied'
      const status = result.exitCode === null ? 'terminated' : `exit code ${result.exitCode}`
      throw new SshExecHostError('EXEC_HOST_SSH_COPY_FAILED',
        `Secure copy ${request.direction} for ${resolved.host} did not complete (${status}). `
        + `The destination may be incomplete.${result.stderr === '' ? '' : ` ${result.stderr}`}`)
    },
  }
  ctx.effect(() => ctx.execHosts.register(info, transport), 'exec-host-ssh.exec-host')
}

async function trust(
  run: CommandRunner, config: z.infer<typeof configSchema>,
  knownHostsFile: string, destination: SshDestination, context: Pick<ExecHostOpenContext, 'signal' | 'confirm'>,
): Promise<void> {
  const files = [knownHostsFile, ...destination.userKnownHostsFiles, ...destination.globalKnownHostsFiles]
  // A recorded key, matching or not, is left to ssh's strict check: a changed key must fail, never be re-trusted here.
  if (await isKnownHost(run, config.sshKeygen, destination.knownHostsName, files, context.signal)) return
  const scratch = `${knownHostsFile}.fetch-${randomUUID()}`
  const keys = await fetchHostKeys(run, config, config.host, destination, scratch, context.signal)
  const pinned = keys.filter(key => config.hostKeys.includes(key.fingerprint))
  if (pinned.length > 0) {
    await record(knownHostsFile, pinned)
    return
  }
  const listing = keys.map(key => `${key.type} ${key.fingerprint}`).join('\n')
  const question: ExecHostConfirmation = {
    hostname: destination.hostname,
    port: Number(destination.port),
    keys: keys.map(({ type, fingerprint }) => ({ type, fingerprint })),
    detail: `Trust the SSH host key of ${destination.knownHostsName}? Compare with \`ssh-keygen -lf\` of the host's /etc/ssh/ssh_host_*_key.pub:\n${listing}`,
  }
  const accepted = context.confirm !== undefined && await context.confirm(question)
  context.signal.throwIfAborted()
  if (accepted) {
    await record(knownHostsFile, keys)
    return
  }
  throw new SshHostKeyUntrustedError(
    `SSH host key of ${destination.knownHostsName} is not trusted. After verifying it on the host, add its fingerprint to hostKeys:\n${listing}`,
  )
}

async function record(file: string, keys: readonly ScannedKey[]): Promise<void> {
  await appendFile(file, keys.map(key => `${key.line}\n`).join(''), { mode: 0o600 })
}

function sshConnectionOptions(knownHostsFiles: readonly string[]): string[] {
  return ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', `UserKnownHostsFile=${knownHostsFiles.map(sshOptionQuote).join(' ')}`]
}

function scpOperands(host: string, { localPath, remotePath, direction }: ExecHostCopyRequest): readonly [string, string] | undefined {
  // Only use destinations that both ssh and scp interpret as the same user and host.
  if (!/^(?:[\w.][\w.-]*@)?[\w][\w.-]*$/.test(host) || !localPath.startsWith('/') || !remotePath.startsWith('/')) return
  // SFTP-mode scp globs remote sources but takes a file upload's destination literally.
  if (direction === 'upload') return [localPath, `${host}:${remotePath}`]
  return [`${host}:${remotePath.replaceAll(/[\\[*?]/g, '\\$&')}`, localPath]
}

async function connect(
  ctx: Context, config: z.infer<typeof configSchema> & RemoteDaemon,
  cwd: string, connection: readonly string[], signal: AbortSignal,
): Promise<ExecHostChannel> {
  const [program, ...prefix] = config.ssh
  const executable = await ctx.subprocess.resolveExecutable(program, undefined, signal)
  const remote = remoteCommand(config)
  signal.throwIfAborted()
  const handle = ctx.subprocess.spawn({
    argv: [executable, ...prefix, '-T', ...connection, '--', config.host, remote],
    cwd, graceMs: config.killGraceMs,
    stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: config.maxOutputBytes } },
  })
  /* v8 ignore next 3 -- 'pipe' dispositions expose both streams by the subprocess contract. */
  if (handle.stdin === undefined || handle.stdout === undefined) {
    throw new Error('exec-host-ssh: the subprocess provider dropped a piped stream')
  }
  /* v8 ignore next -- the collect disposition always exposes a stderr reader. */
  const ended = describeEnd(config.host, handle.done, () => handle.collected.stderr?.readFrom(0).text ?? '')
  return { input: handle.stdout, output: handle.stdin, security: { kind: 'authenticated-transport' }, ended, close: () => { handle.terminate() } }
}
