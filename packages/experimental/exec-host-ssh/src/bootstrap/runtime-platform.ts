/**
 * Destination detection before Node is available, and installer commands for downloading and installing Node there.
 * Each shell has one static installer body; an operation reaches it only as argument strings, so standard input stays
 * free for executable bytes.
 */
import { deflateRawSync } from 'node:zlib'
import { SshExecHostError } from '../errors.ts'
import { powershellCommand, powershellLiteral, shellQuote, type SshCommandResult } from '../openssh.ts'
import { POSIX_NODE_INSTALLER } from './node-installer-posix.ts'
import { WINDOWS_NODE_INSTALLER } from './node-installer-windows.ts'

/** Runs one command over a trusted SSH connection with optional binary input. */
export type RuntimeCommandRunner = (
  command: string, input: string | Uint8Array | undefined, signal: AbortSignal,
) => Promise<SshCommandResult>

/** Destination platform, Node process architecture, and Node distribution suffix. */
export interface RuntimeTarget {
  readonly platform: 'darwin' | 'linux' | 'win32' | 'posix'
  readonly arch: string
  readonly distribution: string
}

const posixWithoutUname = 'DSH_POSIX_UNAME_UNAVAILABLE'
const posixProbe = `system=$(uname -s) && machine=$(uname -m) || { printf '%s\\n' '${posixWithoutUname}'; exit 1; }
printf '%s\\n' "$system" "$machine"
if [ "$system" = Linux ]; then
  if command -v ldd >/dev/null 2>&1; then
    case "$(LC_ALL=C ldd --version 2>&1)" in *musl*) printf '%s\\n' musl ;; esac
  else
    for libc in /lib/ld-musl-*.so.1; do
      if [ -f "$libc" ]; then printf '%s\\n' musl; break; fi
    done
  fi
fi`

/**
 * Detect the SSH destination target without running Node.
 * @param run - runner using the verified connection's SSH options.
 * @param signal - bounds both probes and propagates cancellation.
 * @param allowUnmanaged - admit other Unix or Windows targets when the caller only needs the shell family.
 * @returns the destination platform, reported CPU architecture if known, and distribution suffix (empty for an unmanaged target).
 * @throws SshExecHostError when SSH fails or the target cannot be determined.
 */
export async function probeRuntimeTarget(run: RuntimeCommandRunner, signal: AbortSignal, allowUnmanaged = false): Promise<RuntimeTarget> {
  const probe = async (command: string): Promise<SshCommandResult> => {
    signal.throwIfAborted()
    const result = await run(command, undefined, signal)
    signal.throwIfAborted()
    if (result.exitCode === 255 || result.exitCode === null) {
      throw new SshExecHostError('EXEC_HOST_SSH_BOOTSTRAP_FAILED', `SSH failed while detecting the Node runtime target: ${result.stderr}`)
    }
    return result
  }
  const posix = await probe(posixProbe)
  if (posix.exitCode === 1 && posix.stdout.trim() === posixWithoutUname) {
    if (allowUnmanaged) return { platform: 'posix', arch: '', distribution: '' }
    throw new SshExecHostError('EXEC_HOST_SSH_NODE_UNSUPPORTED', 'Cannot detect a managed Node target without uname. Install uname or configure a supported Node executable.')
  }
  if (posix.exitCode === 0 && !/^(?:MINGW|MSYS|CYGWIN)/.test(posix.stdout)) {
    const [system, machine, libc] = posix.stdout.trimEnd().split(/\r?\n/)
    let arch = machine
    if (arch === 'x86_64') arch = 'x64'
    if (arch === 'aarch64') arch = 'arm64'
    if (system === 'Darwin' && (arch === 'x64' || arch === 'arm64')) return { platform: 'darwin', arch, distribution: `darwin-${arch}` }
    if (system === 'Linux') {
      const suffix = libc === 'musl' ? '-musl' : ''
      switch (arch) {
        case 'x64': case 'arm64': case 'riscv64': case 's390x': return { platform: 'linux', arch, distribution: `linux-${arch}${suffix}` }
        case 'ppc64le': return { platform: 'linux', arch: 'ppc64', distribution: `linux-ppc64le${suffix}` }
        case 'armv7l': return { platform: 'linux', arch: 'arm', distribution: `linux-armv7l${suffix}` }
        default: break
      }
    }
    if (allowUnmanaged && system && machine) return { platform: 'posix', arch: machine, distribution: '' }
    throw new SshExecHostError('EXEC_HOST_SSH_NODE_UNSUPPORTED', `No managed Node target for ${system || 'unknown OS'} ${machine ?? 'unknown architecture'}. Configure a supported Node executable.`)
  }
  const windows = await probe(powershellCommand('[Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToLowerInvariant()'))
  const arch = windows.stdout.trim()
  if (windows.exitCode === 0) {
    if (arch === 'x64' || arch === 'arm64') return { platform: 'win32', arch, distribution: `win-${arch}` }
    if (allowUnmanaged && arch) return { platform: 'win32', arch, distribution: '' }
  }
  throw new SshExecHostError('EXEC_HOST_SSH_NODE_UNSUPPORTED', 'Cannot detect a supported Node target with uname or Windows PowerShell. Configure a supported Node executable.')
}

type RuntimeFetch = { readonly url: string; readonly timeoutSeconds: number }

/** One bounded request before a Node runtime is available on the destination. */
export type RuntimeOperation =
  | { readonly kind: 'cached'; readonly key: string; readonly digest?: string }
  | (RuntimeFetch & { readonly kind: 'probeSource' })
  | (RuntimeFetch & { readonly kind: 'manifest' })
  | {
    readonly kind: 'install'
    readonly key: string
    readonly version: string
    readonly digest: string
    readonly maxBytes: number
    /** Exact tar member on POSIX; absent when the payload is the executable. */
    readonly archiveMember?: string
    readonly acquisition: (RuntimeFetch & { readonly kind: 'download'; readonly idleMs: number }) | { readonly kind: 'upload' }
  }

const manifestLimit = 64 * 1024

/**
 * Positional installer arguments; an empty string stands for an absent value. A download's idle limit is in whole
 * seconds because curl's low-speed timer takes seconds.
 */
function installerArguments(target: RuntimeTarget, operation: RuntimeOperation): string[] {
  if (operation.kind === 'probeSource') return ['probe', operation.url, String(operation.timeoutSeconds)]
  if (operation.kind === 'manifest') return ['manifest', operation.url, String(operation.timeoutSeconds), String(manifestLimit)]
  if (operation.kind === 'cached') return ['cached', operation.key, operation.digest ?? '']
  const { acquisition } = operation
  const download = acquisition.kind === 'download'
    ? [acquisition.url, String(acquisition.timeoutSeconds), String(Math.max(1, Math.floor(acquisition.idleMs / 1000)))]
    : ['', '', '']
  return [
    'install', operation.key, operation.version, operation.digest, String(operation.maxBytes), operation.archiveMember ?? '',
    `${target.platform}/${target.arch}`, ...download,
  ]
}



/**
 * Build a pre-Node command for the destination's shell. Cache files live in the trusted SSH user's home.
 * Cache reuse requires the supplied executable digest when available; a receipt alone, as for an archive-backed
 * executable, detects accidental corruption and does not establish trust independently of that home directory.
 * @param target - detected destination platform.
 * @param operation - cache lookup, HTTPS probe, checksum request or checked install.
 * @returns SSH command whose stdout is empty, one absolute executable path, or manifest bytes.
 * @throws SshExecHostError when the Windows command exceeds the length that cmd.exe accepts.
 */
export function runtimeCommand(target: RuntimeTarget, operation: RuntimeOperation): string {
  const args = installerArguments(target, operation)
  if (target.platform !== 'win32') return ['sh', '-c', POSIX_NODE_INSTALLER, 'dsh-node-installer', ...args].map(shellQuote).join(' ')
  // The command carries the installer deflated: in plain text it exceeds the cmd.exe line once encoded for -EncodedCommand.
  // Deflating per command keeps module evaluation free of zlib, which browser-worker deployments of this module lack.
  const installer = deflateRawSync(WINDOWS_NODE_INSTALLER, { level: 9 }).toString('base64')
  const command = powershellCommand(`$a = @(${args.map(powershellLiteral).join(', ')})
$z = [IO.Compression.DeflateStream]::new([IO.MemoryStream]::new([Convert]::FromBase64String('${installer}')), [IO.Compression.CompressionMode]::Decompress)
. ([ScriptBlock]::Create([IO.StreamReader]::new($z).ReadToEnd()))`)
  // Windows OpenSSH can route the command through cmd.exe, whose command line holds at most 8191 characters, with an
  // additional command prefix.
  if (command.length > 8000) {
    throw new SshExecHostError('EXEC_HOST_SSH_NODE_BOOTSTRAP_FAILED', 'Windows SSH cannot run this Node bootstrap command. Configure a shorter Node runtime source URL or use a local Node runtime file.')
  }
  return command
}
