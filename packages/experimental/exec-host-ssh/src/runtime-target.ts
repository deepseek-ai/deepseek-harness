/** Destination shell and architecture detection before Node is available. */
import { SshExecHostError } from './errors.ts'
import { powershellCommand, type SshCommandResult } from './openssh.ts'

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
