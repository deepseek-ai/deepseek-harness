/** Runs the GitLab CLI on the host with a scrubbed, non-interactive environment that cannot redirect it to another host. */

import { tmpdir } from 'node:os'
import { parse } from 'node:path'
import { scrubbedParentEnv, SubprocessExecutableNotFoundError } from '@deepseek-ai/dsh-subprocess'
import { execa } from 'execa'

/** Complete output of one `glab` invocation that ran to an exit code. */
export interface GlabOutput {
  /** Process exit code. */
  readonly exitCode: number
  /** Standard output without its final newline. */
  readonly stdout: string
  /** Standard error without its final newline. */
  readonly stderr: string
}

/** Runs `glab` with literal arguments; rejects when the process cannot run to an exit code. */
export type GlabRunner = (args: readonly string[], signal: AbortSignal, input?: string) => Promise<GlabOutput>

/**
 * Finds the executable file a command name stands for on the host `PATH`; rejects with
 * `SubprocessExecutableNotFoundError` when no file has the name, and with `signal.reason` once the signal aborts.
 */
export type ExecutableLookup = (command: string, signal: AbortSignal) => Promise<string>

/** Resolved executable and limits for `glab`. */
export interface GlabConfig {
  /** Executable name or absolute host path. */
  readonly glabCommand: string
  /** Deadline in milliseconds for one invocation. */
  readonly timeoutMs: number
  /** Maximum captured bytes per output stream. */
  readonly maxOutputBytes: number
}

/** Thrown when the `glab` executable cannot start. */
export class GlabUnavailableError extends Error {
  override name = 'GlabUnavailableError'
}

/** Thrown when no `glab` executable is found at the configured command. */
export class GlabMissingError extends GlabUnavailableError {
  override name = 'GlabMissingError'
}

/** Thrown when one invocation outlives `timeoutMs`; the process is killed. */
export class GlabTimeoutError extends Error {
  override name = 'GlabTimeoutError'
}

/** Thrown when an output stream exceeds `maxOutputBytes`; the process is killed. */
export class GlabOutputLimitError extends Error {
  override name = 'GlabOutputLimitError'
}

/**
 * Variables that make `glab` choose another host, repository, remote, or credentials than the `--hostname` and project
 * path each request names. Names that contain KEY, PASSWORD, SECRET, or TOKEN are already absent from the scrubbed
 * environment.
 */
const REDIRECTING = [
  'GITLAB_HOST', 'GITLAB_URI', 'GL_HOST', 'GITLAB_API_HOST', 'GITLAB_REPO', 'GITLAB_GROUP', 'GITLAB_HEAD_REPO',
  'GLAB_REMOTE_ALIAS', 'GIT_REMOTE_URL_VAR', 'GIT_REMOTE_ALIAS', 'REMOTE_ALIAS', 'REMOTE_NICKNAME', 'GIT_REMOTE_NICKNAME',
  'GLAB_ENABLE_CI_AUTOLOGIN', 'GITLAB_CI',
]

/**
 * Build a runner for `glab` on the host. The child inherits the scrubbed parent environment without the variables that
 * redirect `glab` to another host or repository, so `glab` authenticates from its own credential store; it runs in the
 * temporary directory, so no checkout's remotes choose a host. Prompts, update checks, telemetry, pagers, and colors
 * are disabled. A `glabCommand` that is a bare name is looked up before every run and the file found is started; a
 * `glabCommand` that is a path is started as given.
 * @param config - executable and limits.
 * @param lookUp - finds the file of a bare command name on the host `PATH`.
 * @returns the runner.
 */
export function glabRunner(config: GlabConfig, lookUp: ExecutableLookup): GlabRunner {
  return async (args, signal, input) => {
    const program = await programOf(config.glabCommand, lookUp, signal)
    const env = scrubbedParentEnv()
    for (const name of REDIRECTING) Reflect.deleteProperty(env, name)
    const result = await execa(program, args, {
      env: {
        ...env, GLAB_NO_PROMPT: '1', GLAB_CHECK_UPDATE: 'false', GLAB_SEND_TELEMETRY: 'false', GLAB_PAGER: 'cat',
        NO_COLOR: '1', GLAB_COLOR: 'never',
      },
      extendEnv: false,
      cwd: tmpdir(),
      ...input === undefined ? { stdin: 'ignore' as const } : { input },
      reject: false,
      timeout: config.timeoutMs,
      cancelSignal: signal,
      maxBuffer: config.maxOutputBytes,
      // A raw file read prints the file's bytes, whose final newline is content.
      stripFinalNewline: false,
    })
    const command = ['glab', ...args.slice(0, 1)].join(' ')
    if (result.isCanceled) throw signal.reason
    if (result.timedOut) throw new GlabTimeoutError(`${command} timed out after ${config.timeoutMs}ms`)
    if (result.isMaxBuffer) throw new GlabOutputLimitError(`${command} output exceeds maxOutputBytes`)
    // A result without an exit code failed before the process ran; execa then names the cause in originalMessage,
    // without the command line that shortMessage repeats.
    if (result.exitCode === undefined) {
      if (result.code === 'ENOENT') throw new GlabMissingError(`glab was not found: ${config.glabCommand}`)
      throw new GlabUnavailableError(`glab could not start: ${String(result.originalMessage)}`)
    }
    return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }
  }
}

/* jscpd:ignore-start -- each runner reports a missing tool as its own error; no package below both providers holds runner code. */
/**
 * Find the file to start for `glabCommand`. A bare name is looked up before any process starts, so a `glab` that is
 * not installed is reported the same way on every system: Windows starts a name it cannot resolve through `cmd.exe`,
 * which exits with its own message in the system code page where other systems fail to start.
 * @param command - the configured executable name or path.
 * @param lookUp - finds the file of a bare command name on the host `PATH`.
 * @param signal - cancellation of the lookup.
 * @returns the file found for a bare name, else `command`.
 * @throws {GlabMissingError} when no file has the bare name.
 */
async function programOf(command: string, lookUp: ExecutableLookup, signal: AbortSignal): Promise<string> {
  if (parse(command).dir !== '') return command
  try {
    return await lookUp(command, signal)
  } catch (error) {
    if (error instanceof SubprocessExecutableNotFoundError) throw new GlabMissingError(`glab was not found: ${command}`, { cause: error })
    throw error
  }
}
/* jscpd:ignore-end */
