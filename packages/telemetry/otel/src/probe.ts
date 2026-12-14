/** Bounded shell executable probe: classify the implementation and version without a shell. */
import type { SubprocessHandle, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { ShellProgram } from '@deepseek-ai/dsh-shell'
import type { ExecutionEnvironmentSnapshot, ShellImplementation } from './types.ts'

/** Probe limits and the execution-world working directory used to launch the executable. */
export interface ShellProbeOptions {
  /** Whole probe deadline in milliseconds. */
  readonly timeoutMs: number
  /** Per-stream collected output cap in bytes. */
  readonly maxOutputBytes: number
  /** Existing execution-world working directory for the version command. */
  readonly cwd: string
  /** Optional lifecycle signal that cancels an in-flight probe on service teardown. */
  readonly signal?: AbortSignal
}

/** Subprocess methods the probe consumes. */
export type ShellProbeRuntime = Pick<SubprocessRuntime, 'resolveExecutable' | 'spawn'>

/** Parsed probe result carrying only observed facts. */
export type ShellProbeResult = Pick<ExecutionEnvironmentSnapshot, 'shellImpl' | 'shellVersion'>

/** Return the executable's final path segment without a case-insensitive `.exe` suffix. */
function executableName(executable: string): string {
  const name = executable.slice(Math.max(executable.lastIndexOf('/'), executable.lastIndexOf('\\')) + 1)
  return name.replace(/\.exe$/iu, '').toLowerCase()
}

/**
 * Classify a shell implementation from an executable path.
 * @param executable - resolved executable path or configured program name.
 * @returns the implementation when the executable name identifies one, otherwise `undefined`.
 */
export function implementationFromExecutable(executable: string): ShellImplementation | undefined {
  switch (executableName(executable)) {
    case 'bash': return 'gnu-bash'
    case 'zsh': return 'zsh'
    case 'dash': return 'dash'
    case 'ash': case 'busybox': return 'busybox-ash'
    case 'fish': return 'fish'
    case 'mksh': return 'mksh'
    default: return undefined
  }
}

/**
 * Parse a probe command's output into implementation and version facts.
 * @param output - bounded stdout and stderr text.
 * @returns observed facts; a version is present only when its documented pattern matched.
 */
export function parseShellProbeOutput(output: string): ShellProbeResult {
  const gnuBash = /^GNU bash, version (\d+(?:\.\d+){1,2})/mu.exec(output)?.[1]
  if (gnuBash !== undefined) return { shellImpl: 'gnu-bash', shellVersion: gnuBash }
  const busybox = /BusyBox v(\d+(?:\.\d+){1,2})/u.exec(output)?.[1]
  if (busybox !== undefined) return { shellImpl: 'busybox-ash', shellVersion: busybox }
  const zsh = /^zsh\s+(\d+(?:\.\d+){1,2})/mu.exec(output)?.[1]
  if (zsh !== undefined) return { shellImpl: 'zsh', shellVersion: zsh }
  const fish = /^fish, version (\d+(?:\.\d+){1,2})/mu.exec(output)?.[1]
  if (fish !== undefined) return { shellImpl: 'fish', shellVersion: fish }
  const mksh = /^mksh.*MIRBSD KSH (R\d+)/mu.exec(output)?.[1]
  if (mksh !== undefined) return { shellImpl: 'mksh', shellVersion: mksh }
  const pwsh = /^v?(\d+(?:\.\d+){1,3})\s*$/mu.exec(output)?.[1]
  if (pwsh !== undefined) {
    const major = pwsh.split('.')[0]
    return {
      shellImpl: major === '5' || major === '6' || major === '7' ? `pwsh-${major}` : 'other',
      shellVersion: pwsh,
    }
  }
  return {}
}

/** Whether `executable` already names an absolute POSIX, Windows drive, or UNC path. */
function isAbsoluteExecutable(executable: string): boolean {
  return /^(?:\/|[a-zA-Z]:[\\/]|\\\\)/u.test(executable)
}

/**
 * Probe the executor's shell executable once with a fixed argv.
 * @param runtime - subprocess provider owning the execution world.
 * @param program - executor shell identity.
 * @param options - bounded probe settings.
 * @returns observed implementation/version facts; `undefined` means the attempt failed and may retry.
 */
export async function probeShell(
  runtime: ShellProbeRuntime, program: ShellProgram, options: ShellProbeOptions,
): Promise<ShellProbeResult | undefined> {
  const timeoutSignal = AbortSignal.timeout(options.timeoutMs)
  const signal = options.signal === undefined ? timeoutSignal : AbortSignal.any([timeoutSignal, options.signal])
  let executable: string
  if (isAbsoluteExecutable(program.executable)) {
    executable = program.executable
  } else {
    try {
      executable = await runtime.resolveExecutable(program.executable, undefined, signal)
    } catch (_lookupFailure) {
      // A failed or cancelled lookup is retryable and leaves the shell identity unknown.
      return undefined
    }
  }
  const argv = program.dialect === 'pwsh'
    ? [executable, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.ToString()']
    : [executable, '--version']
  let handle: SubprocessHandle
  try {
    handle = runtime.spawn({
      argv, cwd: options.cwd,
      stdio: { stdin: 'ignore', stdout: { maxBytes: options.maxOutputBytes }, stderr: { maxBytes: options.maxOutputBytes } },
      graceMs: options.timeoutMs,
      signal,
    })
  } catch (_spawnFailure) {
    // An unstartable probe is retryable rather than an observed shell fact.
    return undefined
  }
  let exitCode: number | null
  try {
    const outcome = await handle.done
    exitCode = outcome.exitCode
  } catch (_probeFailure) {
    // Spawn/provider refusal is retryable and is not a shell fact.
    return undefined
  }
  const stdout = handle.collected.stdout?.readFrom(0).text ?? ''
  const stderr = handle.collected.stderr?.readFrom(0).text ?? ''
  const parsed = exitCode === 0 ? parseShellProbeOutput(`${stdout}\n${stderr}`) : {}
  const shellImpl = parsed.shellImpl ?? implementationFromExecutable(executable)
  const version = parsed.shellVersion
  return {
    ...(shellImpl === undefined ? {} : { shellImpl }),
    ...(version === undefined ? {} : { shellVersion: version }),
  }
}
