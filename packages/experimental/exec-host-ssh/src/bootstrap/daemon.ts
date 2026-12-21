/** Validates and atomically installs the bundled execution daemon on an SSH destination. */

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { posix } from 'node:path'
import { EXEC_HOST_DAEMON_UPGRADE_REQUIRED } from '@deepseek-ai/dsh-exec-host'
import type { BootstrapRelease } from '@deepseek-ai/dsh-exec-host/bootstrap-releases'
import { gt, satisfies, valid } from 'semver'
import { z } from 'zod'
import { installBinaryWithFallback, readBootstrapFile, tryBinarySources } from './binary-install.ts'
import { SshExecHostError } from '../errors.ts'
import { shellQuote, windowsNodeCommand, type SshCommandResult } from '../openssh.ts'
import { downloadRipgrep, RIPGREP_TARBALL_MAX_BYTES, type RipgrepDownload } from './ripgrep.ts'
import { SILENT_PROGRESS } from '../progress.ts'


const metadataPrefix = '// dsh-exec-host-daemon '

/** Wire protocol a daemon artifact speaks: both ends of a connection require an equal major. */
export interface DaemonProtocol {
  /** Protocol generation; a different major is never upgraded, replaced or downgraded automatically. */
  readonly major: number
  /** Capability generation; a release with a higher minor adds capabilities without changing existing behavior. */
  readonly minor: number
}

/** Installed daemon source and the metadata required for remote verification. */
export interface DaemonBundle {
  /** Complete UTF-8 JavaScript artifact, including its first-line metadata. */
  readonly source: string
  /** Exact package version. */
  readonly version: string
  /** Wire protocol the artifact speaks. */
  readonly protocol: DaemonProtocol
  /** Capabilities the artifact implements; an installed daemon lacking one of them is replaced. */
  readonly capabilities: readonly string[]
  /** Required Node engine range. */
  readonly node: string
  /** Lowercase SHA-256 digest of the complete UTF-8 source. */
  readonly digest: string
}

const protocolSchema = z.object({ major: z.number().int().nonnegative(), minor: z.number().int().nonnegative() }).strict()
const capabilitiesSchema = z.array(z.string().min(1)).refine(names => new Set(names).size === names.length, 'capability names repeat')
const metadataSchema = z.object({
  version: z.string().min(1), protocol: protocolSchema, capabilities: capabilitiesSchema, node: z.string().min(1),
}).strict()

/**
 * Read the installed execution host package's daemon artifact without executing it.
 * @returns source, validated first-line metadata, and its SHA-256 digest.
 * @throws SshExecHostError when the artifact is unavailable or its banner is invalid.
 */
export async function loadDaemon(): Promise<DaemonBundle> {
  try {
    const source = await readFile(new URL(import.meta.resolve('@deepseek-ai/dsh-exec-host/daemon.js')), 'utf8')
    const newline = source.indexOf('\n')
    const line = source.slice(0, newline)
    if (newline < 0 || !line.startsWith(metadataPrefix) || Buffer.byteLength(line) > 4096) throw new Error('missing or oversized daemon metadata banner')
    const metadata = metadataSchema.parse(JSON.parse(line.slice(metadataPrefix.length)))
    return { source, ...metadata, digest: createHash('sha256').update(source).digest('hex') }
  } catch (cause) {
    throw new SshExecHostError('EXEC_HOST_SSH_BOOTSTRAP_FAILED', 'Cannot read the installed execution host daemon artifact. Reinstall the matching Harness package.', { cause })
  }
}

/** Banner metadata, digest and resolved location of the daemon file a probe found. */
interface DaemonFile {
  readonly daemonPath: string
  readonly nodeVersion: string
  readonly version: string
  readonly protocol: DaemonProtocol
  readonly capabilities: readonly string[]
  readonly digest: string
}

const errorCodes = [
  'EXEC_HOST_SSH_NODE_NOT_FOUND', 'EXEC_HOST_SSH_DEPENDENCY_MISSING', 'EXEC_HOST_SSH_NODE_UNSUPPORTED',
  'EXEC_HOST_SSH_DAEMON_INCOMPATIBLE', 'EXEC_HOST_SSH_BOOTSTRAP_FAILED', EXEC_HOST_DAEMON_UPGRADE_REQUIRED,
] as const

/** Facts every response states about the destination process. */
const machine = { nodeVersion: z.string(), platform: z.string(), arch: z.string() }
/**
 * The versioned ripgrep path beside the daemon, the SHA-256 digest of the regular file there, null when there is none,
 * whether its directory admits a new file, and the `rg` on the destination's `PATH` with the ripgrep version it
 * reports, null when none answers there.
 */
const ripgrepFile = z.object({
  path: z.string().min(1), digest: z.string().nullable(), writable: z.boolean(),
  onPath: z.object({ path: z.string().min(1), version: z.string() }).strict().nullable(),
}).strict()
/**
 * ripgrep releases whose `rg` on a destination's `PATH` is used. Earlier releases accept `--sort` but print `--files`
 * results unsorted, and `glob` returns paths in the order ripgrep prints them.
 */
const ripgrepOnPathRange = '>=14.0.0'
const responseSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('ready'), daemonPath: z.string().min(1), ...machine }).strict(),
  z.object({ status: z.literal('missing'), daemonPath: z.string().min(1), ...machine, ripgrep: ripgrepFile }).strict(),
  z.object({
    status: z.literal('existing'), daemonPath: z.string().min(1), ...machine, ripgrep: ripgrepFile,
    version: z.string().min(1), protocol: protocolSchema, capabilities: capabilitiesSchema, digest: z.string(),
  }).strict(),
  z.object({ status: z.literal('error'), code: z.enum(errorCodes), message: z.string(), daemonPath: z.string().optional(), ...machine }).strict(),
])

// This script runs in a separate Node process; the daemon source is only read as bytes. Its one report ends the process,
// so a download it abandoned cannot keep the process waiting. The no-op `__name` serves esbuild `keepNames` output.
const remoteScript = String.raw`
((request, readPayload) => {
const __name = (target) => target;
let daemonPath = request.daemonPath;
const report = (value) => process.stdout.write(JSON.stringify({
  ...value, daemonPath, nodeVersion: process.versions.node, platform: process.platform, arch: process.arch,
}) + '\n', () => process.exit());
const fail = (code, message) => { const error = new Error(message); error.bootstrapCode = code; throw error; };
const downloadRipgrep = ${downloadRipgrep.toString()};
(async () => { try {
  const dependencies = {};
  for (const name of ['fs', 'fs/promises', 'path', 'crypto', 'os', 'stream', 'util', 'v8', 'vm', 'child_process', 'worker_threads']) {
    try { dependencies[name] = require('node:' + name); }
    catch (error) { fail('EXEC_HOST_SSH_DEPENDENCY_MISSING', 'Node builtin node:' + name + ' is unavailable: ' + error.message); }
  }
  const { fs, path, crypto, os, child_process: childProcess } = dependencies;
  // A daemon serves the protocol major it was built for, so releases of different majors keep their own file.
  daemonPath = daemonPath || path.join(os.homedir(), '.cache', 'dsh', 'daemon', 'daemon-' + request.protocol.major + '.js');
  // The name carries the release and target, so Harness releases that pin different ripgrep releases keep their own file.
  const ripgrepPath = path.join(path.dirname(daemonPath), 'rg-' + request.ripgrep + '-' + process.platform + '-' + process.arch);
  const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
  // Hash an open file from its start without loading it whole.
  const hashFile = (fd) => {
    const digest = crypto.createHash('sha256');
    const chunk = Buffer.alloc(65536);
    let position = 0;
    for (;;) {
      const bytes = fs.readSync(fd, chunk, 0, chunk.length, position);
      if (bytes === 0) break;
      digest.update(chunk.subarray(0, bytes));
      position += bytes;
    }
    return digest.digest('hex');
  };
  // The digest of the regular file at a path, never following a symlink; null when no regular file is there.
  const regularDigest = (file) => {
    try { if (!fs.lstatSync(file).isFile()) return null; }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try { return hashFile(fd); } finally { fs.closeSync(fd); }
  };
  // A missing daemon directory is created by the daemon installation that precedes ripgrep's.
  const writable = (directory) => {
    try { fs.accessSync(directory, fs.constants.W_OK | fs.constants.X_OK); return true; }
    catch (error) { return error.code === 'ENOENT'; }
  };
  // The first executable rg file in an absolute PATH directory and the ripgrep version it reports; null when there is
  // none, it reports no ripgrep version, or it does not exit within the limit. The name has no extension, so a Windows
  // destination finds none.
  const ripgrepOnPath = (timeout) => {
    const found = (process.env.PATH || '').split(path.delimiter).map((directory) => path.join(directory, 'rg')).find((candidate) => {
      try { fs.accessSync(candidate, fs.constants.X_OK); return path.isAbsolute(candidate) && fs.statSync(candidate).isFile(); }
      catch (error) { return false; }
    });
    if (found === undefined) return null;
    let reported;
    try { reported = childProcess.execFileSync(found, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout, killSignal: 'SIGKILL' }); }
    catch (error) { return null; }
    const version = /^ripgrep (\d+\.\d+\.\d+)/.exec(reported);
    return version === null ? null : { path: found, version: version[1] };
  };
  const incompatible = (detail) => fail('EXEC_HOST_SSH_DAEMON_INCOMPATIBLE', daemonPath + ': ' + detail + '. Choose an absent daemon path or remove the incompatible file after inspection.');
  const parseBanner = (line) => {
    let metadata;
    try { metadata = JSON.parse(line); }
    catch (error) { incompatible('invalid daemon metadata JSON: ' + error.message); }
    const fields = metadata !== null && typeof metadata === 'object' && !Array.isArray(metadata) ? Object.keys(metadata).sort().join(',') : '';
    // Releases before protocol 1.0 name one integer protocol; their daemon serves no host of this protocol.
    if (fields === 'node,protocol,version' && Number.isInteger(metadata.protocol) && typeof metadata.version === 'string') {
      const speaks = request.protocol.major + '.' + request.protocol.minor;
      fail('EXEC_HOST_DAEMON_UPGRADE_REQUIRED', daemonPath + ' holds daemon version ' + metadata.version + ' speaking single-integer protocol '
        + metadata.protocol + ', which releases before protocol 1.0 use; this Harness speaks protocol ' + speaks + ' and never replaces it.'
        + ' Upgrade the Harness that installed it to a release that speaks protocol ' + request.protocol.major
        + ', or configure a distinct daemonPath for each Harness; remove the file after inspection only when no Harness uses it.');
    }
    if (fields !== 'capabilities,node,protocol,version') incompatible('invalid daemon metadata fields');
    if (typeof metadata.version !== 'string' || metadata.version === '' || typeof metadata.node !== 'string') incompatible('invalid daemon metadata fields');
    const protocol = metadata.protocol;
    if (protocol === null || typeof protocol !== 'object' || Array.isArray(protocol)
      || Object.keys(protocol).sort().join(',') !== 'major,minor'
      || !Number.isInteger(protocol.major) || protocol.major < 0 || !Number.isInteger(protocol.minor) || protocol.minor < 0) incompatible('invalid daemon metadata protocol');
    if (!Array.isArray(metadata.capabilities)
      || metadata.capabilities.some((name) => typeof name !== 'string' || name === '')
      || new Set(metadata.capabilities).size !== metadata.capabilities.length) incompatible('invalid daemon metadata capabilities');
    return { version: metadata.version, protocol: { major: protocol.major, minor: protocol.minor }, capabilities: metadata.capabilities };
  };
  const inspect = () => {
    let stat;
    try { stat = fs.lstatSync(daemonPath); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    if (!stat.isFile() || stat.isSymbolicLink()) incompatible('expected a regular file without a symlink');
    const fd = fs.openSync(daemonPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      if (!fs.fstatSync(fd).isFile()) incompatible('expected a regular file');
      const first = Buffer.alloc(4096);
      const count = fs.readSync(fd, first, 0, first.length, 0);
      const newline = first.subarray(0, count).indexOf(10);
      if (newline < 0) incompatible('missing or oversized daemon metadata banner');
      const line = first.subarray(0, newline).toString('utf8');
      const prefix = '// dsh-exec-host-daemon ';
      const legacyPrefix = '// dsh-environment-daemon ';
      let matched;
      if (line.startsWith(prefix)) matched = prefix;
      else if (line.startsWith(legacyPrefix)) matched = legacyPrefix;
      if (matched === undefined) incompatible('unrecognized daemon metadata banner');
      const metadata = parseBanner(line.slice(matched.length));
      if (matched === legacyPrefix) incompatible('unrecognized daemon metadata banner');
      return { ...metadata, digest: hashFile(fd) };
    } finally { fs.closeSync(fd); }
  };
  const matchesBundle = (current) => current !== null && current.version === request.version
    && current.protocol.major === request.protocol.major && current.protocol.minor === request.protocol.minor
    && current.digest === request.digest;
  const matchesPrevious = (current) => current !== null && request.previous !== undefined
    && current.version === request.previous.version && current.digest === request.previous.digest;
  const initial = inspect();
  if (request.mode === 'probe') {
    const ripgrep = {
      path: ripgrepPath, digest: regularDigest(ripgrepPath), writable: writable(path.dirname(ripgrepPath)),
      onPath: request.ripgrep === undefined ? null : ripgrepOnPath(request.lookupTimeoutMs),
    };
    report(initial === null ? { status: 'missing', ripgrep } : { status: 'existing', ...initial, ripgrep });
  } else if (request.mode === 'ripgrep') {
    // Both the downloaded and the uploaded executable must have the pinned digest.
    const executable = request.download === undefined ? readPayload() : await downloadRipgrep(request.download);
    const actual = sha256(executable);
    if (actual !== request.sha256) fail('EXEC_HOST_SSH_BOOTSTRAP_FAILED', 'ripgrep SHA-256 mismatch: expected ' + request.sha256 + ', found ' + actual);
    // The file stays private until it is complete; a rename replaces a symlink at the path rather than following it.
    const temporary = ripgrepPath + '.upload-' + crypto.randomUUID();
    try {
      fs.writeFileSync(temporary, executable, { flag: 'wx', mode: 0o600 });
      fs.chmodSync(temporary, 0o755);
      fs.renameSync(temporary, ripgrepPath);
    } finally { fs.rmSync(temporary, { force: true }); }
    report({ status: 'ready' });
  } else if (matchesBundle(initial)) {
    report({ status: 'ready' });
  } else {
    const source = readPayload();
    const actual = sha256(source);
    if (actual !== request.digest) fail('EXEC_HOST_SSH_BOOTSTRAP_FAILED', 'Upload SHA-256 mismatch: expected ' + request.digest + ', found ' + actual);
    fs.mkdirSync(path.dirname(daemonPath), { recursive: true, mode: 0o700 });
    const temporary = daemonPath + '.upload-' + crypto.randomUUID();
    const fd = fs.openSync(temporary, 'wx', 0o600);
    const lock = daemonPath + '.install-lock';
    let locked = false;
    try {
      try { fs.writeFileSync(fd, source); } finally { fs.closeSync(fd); }
      try { fs.mkdirSync(lock, { mode: 0o700 }); locked = true; }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        if (!matchesBundle(inspect())) fail('EXEC_HOST_SSH_BOOTSTRAP_FAILED', 'Daemon installation is busy at ' + lock + '. Retry after the installer finishes; inspect a leftover lock before removing it.');
      }
      if (locked) {
        const current = inspect();
        if (!matchesBundle(current)) {
          if (current === null) {
            try { fs.linkSync(temporary, daemonPath); }
            catch (error) { if (error.code !== 'EEXIST') throw error; }
          } else if (matchesPrevious(current)) {
            fs.renameSync(temporary, daemonPath);
          } else incompatible('daemon changed during installation; retry to check its version');
          if (!matchesBundle(inspect())) incompatible('published daemon does not match the requested version, protocol and digest');
        }
      }
      report({ status: 'ready' });
    } finally {
      try { fs.rmSync(temporary, { force: true }); } finally { if (locked) fs.rmdirSync(lock); }
    }
  }
} catch (error) {
  report({ status: 'error', code: error.bootstrapCode || 'EXEC_HOST_SSH_BOOTSTRAP_FAILED', message: error.message });
} })();
})
`

const posixScript = `${remoteScript}(JSON.parse(process.argv[1]), () => require('node:fs').readFileSync(0));`

// Windows OpenSSH can start commands through cmd.exe, where the full bootstrap script does not fit.
// Node reads one JSON header followed by the unchanged payload bytes, without a PowerShell text reader.
const windowsScript = `
const bytes = require('node:fs').readFileSync(0);
const end = bytes.indexOf(10);
const { script, request } = JSON.parse(bytes.subarray(0, end).toString());
eval(script)(request, () => bytes.subarray(end + 1));
`

/** Version and protocol of one daemon, as bootstrap messages name them. */
function describe(version: string, protocol: DaemonProtocol): string {
  return `version ${version} protocol ${protocol.major}.${protocol.minor}`
}

/** A capability list as a sentence names it, or the absence of any. */
function describeCapabilities(names: readonly string[]): string {
  return names.length === 0 ? 'no capabilities' : `capabilities ${names.join(', ')}`
}

/**
 * Order a found daemon against the local bundle by protocol identity and then by version.
 * @param file - the daemon found at the destination.
 * @param bundle - locally installed artifact.
 * @returns whether the found daemon comes from a newer release than the bundle.
 */
function isNewer(file: DaemonFile, bundle: DaemonBundle): boolean {
  if (file.protocol.minor !== bundle.protocol.minor) return file.protocol.minor > bundle.protocol.minor
  return gt(file.version, bundle.version)
}

/** The daemon found at the destination cannot be upgraded automatically; no retry can change that. */
function upgradeRequired(host: string, file: DaemonFile, bundle: DaemonBundle, detail: string, action: string): SshExecHostError {
  return new SshExecHostError(
    EXEC_HOST_DAEMON_UPGRADE_REQUIRED,
    `The execution daemon on ${host} at ${file.daemonPath} speaks ${describe(file.version, file.protocol)} and provides ${describeCapabilities(file.capabilities)}; this Harness speaks ${describe(bundle.version, bundle.protocol)} and requires ${describeCapabilities(bundle.capabilities)}. ${detail} ${action}`,
  )
}

/**
 * Decide how the daemon a probe found relates to the local bundle.
 *
 * An equal protocol major with every capability the bundle requires is reused as it stands, including a newer same-major
 * minor and different patch releases, so one destination serves several Harness versions. A same-release file with
 * different bytes, or one that predates a required capability, is replaced. A different major, and a file that a
 * capability gap would force this older Harness to overwrite with a lower protocol, fail instead: neither is silently
 * downgraded.
 * @param file - the daemon found at the destination.
 * @param bundle - locally installed artifact.
 * @param host - destination named in refusals.
 * @returns whether the found file is reused or replaced by the bundle.
 * @throws SshExecHostError with `EXEC_HOST_DAEMON_UPGRADE_REQUIRED` for a protocol a person must upgrade, and
 * `EXEC_HOST_SSH_DAEMON_INCOMPATIBLE` for a file this provider cannot identify or order.
 */
function decide(host: string, file: DaemonFile, bundle: DaemonBundle): 'reuse' | 'replace' {
  if (file.protocol.major !== bundle.protocol.major) {
    const action = file.protocol.major < bundle.protocol.major
      ? `Upgrade the Harness that installed this daemon to protocol ${bundle.protocol.major} and reload it, or configure a distinct daemonPath for each Harness; remove ${file.daemonPath} after inspection only when no Harness uses it.`
      : `Upgrade this Harness to one that speaks protocol ${file.protocol.major}, or configure a distinct daemonPath for each Harness; remove ${file.daemonPath} after inspection only when no Harness uses it.`
    throw upgradeRequired(host, file, bundle, 'A protocol major difference is never upgraded, replaced or downgraded automatically, and one connection never mixes majors.', action)
  }
  const missing = bundle.capabilities.filter(name => !file.capabilities.includes(name))
  if (missing.length === 0) {
    return file.version === bundle.version && file.digest !== bundle.digest ? 'replace' : 'reuse'
  }
  if (valid(file.version) === null) {
    throw new SshExecHostError('EXEC_HOST_SSH_DAEMON_INCOMPATIBLE', `Daemon on ${host} at ${file.daemonPath} speaks protocol ${file.protocol.major}.${file.protocol.minor} of version ${file.version}, which is not a semantic version, and lacks ${missing.join(', ')}. Its release cannot be ordered against ${bundle.version}; remove the file after inspection or configure an absent daemon path.`)
  }
  if (isNewer(file, bundle)) {
    throw upgradeRequired(host, file, bundle, `It lacks ${missing.join(', ')}, so it would have to be replaced, and it comes from a newer release: this Harness never downgrades a daemon in place.`, `Upgrade this Harness to ${file.version} or later, configure a distinct daemonPath for each Harness, or remove ${file.daemonPath} after inspection and let this Harness install its own.`)
  }
  return 'replace'
}

/** What bootstrap leaves installed on a destination. */
export interface Installation {
  /** Resolved absolute path of a daemon that covers every required capability. */
  readonly daemonPath: string
  /** Lowercase SHA-256 digest of the daemon bytes verified or installed at `daemonPath`. */
  readonly digest: string
  /**
   * Absolute path of the destination's ripgrep executable, found on its `PATH` or installed beside the daemon, or why
   * none could be installed there; undefined when bootstrap was given no release to install.
   */
  readonly ripgrep: { readonly path: string } | { readonly failure: string } | undefined
}

/** Destination settings bootstrap reads. */
export interface BootstrapConfig {
  /** SSH destination named in messages. */
  readonly host: string
  /** Node executable on the destination. */
  readonly node: string
  /** Detected login shell family. */
  readonly shell: 'posix' | 'windows'
  /** Absolute daemon path; omission uses the protocol major's default path in the remote home directory. */
  readonly daemonPath?: string | undefined
  /** npm registry base URLs of the pinned ripgrep tarball, in retry order. */
  readonly ripgrepSources: readonly [string, ...string[]]
  /** Predownloaded ripgrep executable on this host. */
  readonly ripgrepFile?: string | undefined
  /** Time one tarball download may take. */
  readonly downloadTimeoutMs: number
  /** Time one tarball download may go without receiving bytes, and time the `rg` on `PATH` may take to report its version. */
  readonly downloadStallTimeoutMs: number
  /** Time the whole ripgrep setup may take: every download attempt, verification, the upload and installation. */
  readonly ripgrepSetupTimeoutMs: number
}

type Response = z.infer<typeof responseSchema>

/** A mirror change cannot repair a failed SSH command runner or connection. */
class RipgrepSshUnavailable extends SshExecHostError {}

const sshUnavailable = (error: unknown): boolean => error instanceof RipgrepSshUnavailable

/**
 * Resolve the remote daemon path and reconcile the daemon there with the local bundle: install a missing one, reuse one
 * that covers every required capability, or atomically replace one that predates a required capability or is a
 * different build of the same release. The probe that inspects the daemon also asks the `rg` on the destination's
 * `PATH` for its version, within `downloadStallTimeoutMs`: one that reports ripgrep 14.0.0 or later is used where it
 * is, and nothing is installed. Otherwise make the pinned ripgrep available beside the daemon, at
 * `rg-<version>-<platform>-<arch>`: a regular file there with the pinned SHA-256 digest is reused; otherwise, when that
 * directory admits a new file, a configured local executable is checked against the pinned digest and uploaded without
 * downloading. Without one, the destination downloads and verifies the tarball first; if it fails, this host downloads
 * and verifies it and uploads the executable. The destination verifies the digest before atomically publishing the
 * executable with mode 0755. A symlink at its path is replaced, never followed. `ripgrepSetupTimeoutMs` bounds the
 * entire installation.
 * @param run - strict-host-key SSH command runner; omitted input leaves stdin unused, and the signal ends the command.
 * @param config - destination, Node executable, optional absolute daemon path and the ripgrep download settings.
 * @param bundle - locally loaded daemon artifact.
 * @param release - pinned ripgrep release; undefined looks for no ripgrep and installs none.
 * @param signal - cancellation checked before each remote phase and after it settles.
 * @param progress - receives the daemon and ripgrep stages and their diagnostic lines.
 * @returns the daemon's path and SHA-256 digest, and ripgrep's path or why it could not be installed. Without a usable
 * `rg` on `PATH`, a destination whose platform and architecture the release has no build for, a directory that admits no
 * new file, a failure of both downloads and an installation that outlasts its budget leave the daemon usable.
 * @throws SshExecHostError for incompatible prerequisites, artifacts, a protocol a person must upgrade, or a failed
 * daemon installation; the reason of `signal` when it aborts.
 */
export async function bootstrapDaemon(
  run: (command: string, input: string | Uint8Array | undefined, signal: AbortSignal) => Promise<SshCommandResult>,
  config: BootstrapConfig,
  bundle: DaemonBundle,
  release: BootstrapRelease<'ripgrep'> | undefined,
  signal: AbortSignal,
  progress = SILENT_PROGRESS,
): Promise<Installation> {
  let daemonPath = config.daemonPath
  const phase = async <S extends Response['status']>(
    fields: { readonly mode: 'probe' | 'upload' | 'ripgrep' } & Record<string, unknown>, statuses: readonly S[],
    input?: string | Uint8Array, stop = signal,
  ): Promise<Extract<Response, { status: S }>> => {
    stop.throwIfAborted()
    const request = {
      daemonPath, version: bundle.version, protocol: bundle.protocol, capabilities: bundle.capabilities, digest: bundle.digest,
      ripgrep: release?.version, ...fields,
    }
    let command: string
    let stdin = input
    if (config.shell === 'windows') {
      command = windowsNodeCommand(config.node, 'commonjs', windowsScript)
      const header = Buffer.from(`${JSON.stringify({ script: remoteScript, request })}\n`)
      let payload = input
      if (typeof payload === 'string') payload = Buffer.from(payload)
      stdin = header
      if (payload !== undefined) stdin = Buffer.concat([header, payload])
    } else {
      const executable = shellQuote(config.node)
      command = `command -v ${executable} >/dev/null 2>&1 || { printf '%s\\n' 'DSH_NODE_NOT_FOUND' >&2; exit 127; }; exec ${executable} -e ${shellQuote(posixScript)} ${shellQuote(JSON.stringify(request))}`
    }
    let result: SshCommandResult
    try {
      result = await run(command, stdin, stop)
    } catch (cause) {
      stop.throwIfAborted()
      const Failure = fields.mode === 'ripgrep' ? RipgrepSshUnavailable : SshExecHostError
      throw new Failure('EXEC_HOST_SSH_BOOTSTRAP_FAILED', `SSH daemon bootstrap on ${config.host} failed. Check the SSH connection and destination permissions.`, { cause })
    }
    stop.throwIfAborted()
    if (fields.mode === 'ripgrep' && (result.exitCode === 255 || result.exitCode === null)) {
      throw new RipgrepSshUnavailable('EXEC_HOST_SSH_BOOTSTRAP_FAILED', `SSH connection failed on ${config.host}: ${result.stderr}`)
    }
    if (result.exitCode === 127 && result.stderr.trim() === 'DSH_NODE_NOT_FOUND') {
      throw new SshExecHostError('EXEC_HOST_SSH_NODE_NOT_FOUND', `Node executable ${config.node} was not found on ${config.host}. Install Node ${bundle.node} or configure its executable path.`)
    }
    try {
      if (result.exitCode !== 0) throw new Error(`SSH exited with code ${result.exitCode}: ${result.stderr}`)
      const response = responseSchema.parse(JSON.parse(result.stdout))
      if (!satisfies(response.nodeVersion, bundle.node)) {
        throw new SshExecHostError('EXEC_HOST_SSH_NODE_UNSUPPORTED', `Node ${response.nodeVersion} on ${config.host} is unsupported; expected ${bundle.node}. Configure a supported Node executable.`)
      }
      if (response.status === 'error') throw new SshExecHostError(response.code, `SSH daemon bootstrap on ${config.host}: ${response.message}`)
      if (!(statuses as readonly string[]).includes(response.status)) throw new Error(`a ${fields.mode} phase answered ${response.status}`)
      daemonPath = response.daemonPath
      return response as Extract<Response, { status: S }>
    } catch (cause) {
      if (cause instanceof SshExecHostError) throw cause
      throw new SshExecHostError('EXEC_HOST_SSH_BOOTSTRAP_FAILED', `Invalid daemon bootstrap response from ${config.host}: ${String(cause)}. Check the SSH connection and remote Node executable.`, { cause })
    }
  }

  const installRipgrep = async (
    pinned: BootstrapRelease<'ripgrep'>, { platform, arch, ripgrep }: Extract<Response, { status: 'missing' | 'existing' }>,
  ): Promise<NonNullable<Installation['ripgrep']>> => {
    if (ripgrep.onPath !== null) {
      const { path, version } = ripgrep.onPath
      if (satisfies(version, ripgrepOnPathRange)) {
        progress.log('info', `Use ripgrep ${version} at ${path} on ${config.host}`)
        return { path }
      }
      progress.log('info', `ripgrep ${version} at ${path} on ${config.host} does not satisfy ${ripgrepOnPathRange}`)
    }
    const target = `${platform}-${arch}`
    const build = pinned.builds.find(candidate => candidate.target === target)?.artifact
    if (build === undefined) return { failure: `${config.host} runs ${target}, for which @vscode/ripgrep ${pinned.version} has no build` }
    if (ripgrep.digest === build.executableSha256) {
      progress.log('info', `Reuse installed ripgrep ${pinned.version} at ${ripgrep.path}`)
      return { path: ripgrep.path }
    }
    if (!ripgrep.writable) {
      return { failure: `ripgrep cannot be installed on ${config.host}, because ${posix.dirname(ripgrep.path)} admits no new file` }
    }
    const failed = 'EXEC_HOST_SSH_BOOTSTRAP_FAILED'
    const unscoped = build.package.slice(build.package.lastIndexOf('/') + 1)
    const download = (source: string): RipgrepDownload => ({
      integrity: build.integrity, member: build.member, executableSha256: build.executableSha256,
      url: `${source.replace(/\/+$/, '')}/${build.package}/-/${unscoped}-${pinned.version}.tgz`,
      maxBytes: RIPGREP_TARBALL_MAX_BYTES, timeoutMs: config.downloadTimeoutMs, stallTimeoutMs: config.downloadStallTimeoutMs,
    })
    const budget = new AbortController()
    const timer = setTimeout(() => {
      budget.abort(new SshExecHostError(failed, `the ripgrep setup did not finish within bootstrap.ripgrep.setupTimeoutMs (${config.ripgrepSetupTimeoutMs} ms)`))
    }, config.ripgrepSetupTimeoutMs)
    const stop = AbortSignal.any([signal, budget.signal])
    const upload = (input: Uint8Array) => phase({ mode: 'ripgrep', sha256: build.executableSha256 }, ['ready'], input, stop)
    const describeError = (error: unknown) => {
      if (error instanceof Error) return error.message
      return String(error)
    }
    try {
      if (config.ripgrepFile !== undefined) {
        try {
          progress.log('info', `Read local ripgrep executable ${config.ripgrepFile}`)
          const bytes = await readBootstrapFile(config.ripgrepFile, { label: 'ripgrep', maxBytes: RIPGREP_TARBALL_MAX_BYTES, code: failed }, stop)
          const actual = createHash('sha256').update(bytes).digest('hex')
          if (actual !== build.executableSha256) throw new SshExecHostError(failed, `ripgrep SHA-256 mismatch: expected ${build.executableSha256}, found ${actual}`)
          await upload(bytes)
          progress.log('info', `ripgrep installed at ${ripgrep.path}`)
          return { path: ripgrep.path }
        } catch (error) {
          signal.throwIfAborted()
          return { failure: `ripgrep could not be installed on ${config.host} from bootstrap.ripgrep.file: ${describeError(error)}` }
        }
      }
      progress.log('info', `Download ripgrep ${pinned.version} on ${config.host}`)
      const acquired = await installBinaryWithFallback({
        remote: () => tryBinarySources(config.ripgrepSources,
          source => phase({ mode: 'ripgrep', sha256: build.executableSha256, download: download(source) }, ['ready'], undefined, stop), stop, failed, sshUnavailable),
        download: () => tryBinarySources(config.ripgrepSources, source => downloadRipgrep(download(source), stop), stop, failed),
        upload,
        cannotFallback: sshUnavailable,
      }, signal, (remoteError) => {
        progress.log('warn', `Downloading ripgrep on ${config.host} failed: ${describeError(remoteError)}`)
        progress.log('info', `Download ripgrep on this host and upload it to ${config.host}`)
      })
      if (acquired.ok) {
        progress.log('info', `ripgrep installed at ${ripgrep.path}`)
        return { path: ripgrep.path }
      }
      return {
        failure: `ripgrep could not be installed on ${config.host}; downloading on the destination failed: ${describeError(acquired.remoteError)}; `
          + `downloading on this host and uploading failed: ${describeError(acquired.hostError)}`,
      }
    } catch (error) {
      signal.throwIfAborted()
      return { failure: `ripgrep could not be installed on ${config.host}; ${describeError(error)}` }
    } finally {
      clearTimeout(timer)
    }
  }

  progress.stage('daemon')
  const current = await phase({ mode: 'probe', lookupTimeoutMs: config.downloadStallTimeoutMs }, ['missing', 'existing'])
  let digest = bundle.digest
  if (current.status === 'missing' || decide(config.host, current, bundle) === 'replace') {
    const previous = current.status === 'existing' ? { version: current.version, digest: current.digest } : undefined
    progress.log('info', `Upload execution daemon to ${current.daemonPath}`)
    await phase({ mode: 'upload', previous }, ['ready'], bundle.source)
  } else {
    digest = current.digest
    progress.log('info', `Reuse execution daemon at ${current.daemonPath}`)
  }
  if (release === undefined) return { daemonPath: current.daemonPath, digest, ripgrep: undefined }
  progress.stage('ripgrep')
  const ripgrep = await installRipgrep(release, current)
  if ('failure' in ripgrep) progress.log('warn', ripgrep.failure)
  return { daemonPath: current.daemonPath, digest, ripgrep }
}
