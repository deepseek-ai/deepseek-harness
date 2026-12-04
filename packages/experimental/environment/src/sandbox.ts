/**
 * Sandbox negotiation and enforcement for the executing daemon: which runners this host can select, what one run's
 * policy becomes on that host, how a command's wrap is built and classified, and the coded failures a refusal carries.
 * Every bwrap argv comes from `@deepseek-ai/dsh-util-bwrap`, which `@deepseek-ai/dsh-sandbox-local` also builds its bwrap
 * rung from, so a remote run confines a command exactly as a local one.
 *
 * @module
 */

import { spawnSync } from 'node:child_process'
import { classifyRunnerFailure, matchesSignature, writableRoots } from '@deepseek-ai/dsh-sandbox'
import type {
  ConfinedArgv, ConfinedSandboxMode, SandboxExecutionPolicy, SandboxPolicy,
} from '@deepseek-ai/dsh-sandbox'
import { BWRAP_DENIAL_SIGNATURES, BWRAP_RUNNER_FAILURE_RULES, bwrapProfileArgs, bwrapRunnerArgv } from '@deepseek-ai/dsh-util-bwrap'
import type {
  EnvironmentExecSandbox, EnvironmentSandboxCapability, EnvironmentSandboxEnforcement, EnvironmentSandboxRunner,
} from './types.ts'

/**
 * Candidate runners per daemon platform, in preference order. A platform the table does not name has no candidate, so a
 * confined run's commands are refused there. The daemon ships as one JavaScript file, so it can carry only runners that are a program
 * plus argv: the Landlock launcher and the macOS and Windows runners need a native executable this artifact cannot ship.
 */
const PLATFORM_RUNNERS: { readonly [platform: string]: readonly EnvironmentSandboxRunner[] } = {
  linux: ['bwrap'],
}

/** Time one functional runner probe may take before that runner counts as unusable. */
const PROBE_TIMEOUT_MS = 5000

/**
 * Code of a file operation the run's sandbox policy refused. A denial is thrown inside the run, so it reaches the host
 * as the `code` of `EnvironmentError` `ENVIRONMENT_RUN_FAILED`'s `remote` failure.
 */
export const SANDBOX_DENIED = 'SANDBOX_DENIED'

/**
 * Code of a command a confined run started that the environment could not confine, so it did not run. Equal to
 * `@deepseek-ai/dsh-sandbox`'s
 * code of the same name: a caller that catches either package's failure routes on one string.
 */
export const SANDBOX_UNAVAILABLE = 'SANDBOX_UNAVAILABLE'

/**
 * A sandbox failure this daemon raises. The daemon ships as one file copied outside any package tree, so it cannot load
 * the harness error base: `@deepseek-ai/dsh-llm`'s entry reads its own `package.json` when imported. Only an error's
 * `name`, `message` and `code` cross the connection, so this carries the same facts a host observes.
 */
export class SandboxError extends Error {
  /** Stable machine-routable failure class: `SANDBOX_DENIED` or `SANDBOX_UNAVAILABLE`. */
  readonly code: string

  /**
   * @param message - human-readable failure naming the mode and the paths involved.
   * @param code - the failure class.
   * @param options - the runner's own failure as `cause`.
   */
  constructor(message: string, code: string, options?: ErrorOptions) {
    super(message, options)
    this.code = code
    this.name = 'SandboxError'
  }
}

/** The sandbox facts of a run that no runner confines: every path and every command is permitted. */
export interface UnconfinedRun {
  readonly mode: 'danger-full-access'
  readonly enforcement: 'none'
  readonly workspaceRoot: string
  readonly additionalWritableRoots: readonly string[]
  /** Empty: nothing is fenced. */
  readonly writableRoots: readonly string[]
}

/**
 * The sandbox facts of a confined run: the file guard fences every write of it, and each command it starts runs wrapped
 * by the runner, or is refused before it spawns where no runner is usable.
 */
export interface ConfinedRun {
  readonly mode: ConfinedSandboxMode
  /** `full` when a runner wraps the run's commands, `none` when they are refused; the file guard applies either way. */
  readonly enforcement: EnvironmentSandboxEnforcement
  /** The runner that wraps this run's commands; absent where none is usable on this daemon. */
  readonly runner: EnvironmentSandboxRunner | undefined
  /** The confined policy those commands run under. */
  readonly policy: SandboxPolicy
  readonly workspaceRoot: string
  readonly additionalWritableRoots: readonly string[]
  /** Canonical writable roots the run's file guard compares resolved paths against. */
  readonly writableRoots: readonly string[]
}

/** The sandbox facts of one run, as the daemon resolved them and the run's worker enforces them. */
export type RunSandbox = UnconfinedRun | ConfinedRun

/** The confinement of one command of a confined run: the facts it runs under and the wrap it is spawned with. */
export interface ConfinedCommand {
  readonly run: ConfinedRun & { readonly enforcement: 'full'; readonly runner: EnvironmentSandboxRunner }
  readonly wrap: ConfinedArgv
}

/**
 * Probe whether one runner can confine a command on this machine. The probe runs the real read-only profile around
 * `true`, because a host may carry the program and still refuse to create the namespaces the profile needs.
 * @param runner - the runner to probe.
 * @returns whether a command runs confined under it here.
 */
export function probeRunner(runner: EnvironmentSandboxRunner): boolean {
  switch (runner) {
    case 'bwrap': {
      const probe = spawnSync('bwrap', [...bwrapProfileArgs({ mode: 'read-only', workspaceRoot: '/' }), '--', 'true'], {
        timeout: PROBE_TIMEOUT_MS, stdio: 'ignore',
      })
      return probe.status === 0
    }
    case 'landlock':
      // No native launcher travels in the daemon artifact, so this runner is never usable there.
      return false
  }
}

/**
 * Decide what a daemon can enforce, from its platform and the verdicts for that platform's candidates.
 * @param platform - the daemon machine's `process.platform`.
 * @param usable - whether one runner confines a command there.
 * @returns the usable runners in preference order, and `full` enforcement exactly when one is usable.
 */
export function sandboxCapability(
  platform: string, usable: (runner: EnvironmentSandboxRunner) => boolean,
): EnvironmentSandboxCapability {
  const runners = (PLATFORM_RUNNERS[platform] ?? []).filter(usable)
  return { runners, enforcement: runners.length === 0 ? 'none' : 'full' }
}

/**
 * What this daemon process can enforce, probing its platform's candidates once per call.
 * @returns the capability the handshake reports to the host.
 */
export function daemonCapability(): EnvironmentSandboxCapability {
  return sandboxCapability(process.platform, probeRunner)
}

/**
 * Resolve one run's sandbox facts on this daemon. A confined policy is admitted without a usable runner: the run's file
 * guard fences its writes either way, and {@link confinedExec} refuses each command it cannot wrap.
 * @param policy - the policy the caller sent; absent means `danger-full-access`.
 * @param capability - what this daemon can enforce.
 * @param cwd - the daemon's working directory, the root reported when the caller names no policy.
 * @returns the facts the run's worker enforces.
 */
export function runSandbox(
  policy: SandboxExecutionPolicy | undefined, capability: EnvironmentSandboxCapability, cwd: string,
): RunSandbox {
  if (policy === undefined || policy.mode === 'danger-full-access') {
    return {
      mode: 'danger-full-access',
      enforcement: 'none',
      workspaceRoot: policy?.workspaceRoot ?? cwd,
      additionalWritableRoots: policy?.additionalWritableRoots ?? [],
      writableRoots: [],
    }
  }
  const { mode } = policy
  const runner = capability.runners[0]
  const confined: SandboxPolicy = {
    mode,
    workspaceRoot: policy.workspaceRoot,
    ...policy.additionalWritableRoots === undefined ? {} : { additionalWritableRoots: policy.additionalWritableRoots },
  }
  return {
    mode,
    enforcement: runner === undefined ? 'none' : 'full',
    runner,
    policy: confined,
    workspaceRoot: confined.workspaceRoot,
    additionalWritableRoots: confined.additionalWritableRoots ?? [],
    // The one derivation of what `workspace-write` grants, shared with every other enforcement layer: the workspace,
    // its extra roots, and the same temp areas a confined command can write.
    writableRoots: writableRoots(confined),
  }
}

/**
 * The coded failure of a command a confined run started where no runner is usable.
 * @param mode - the confined mode the run holds.
 * @param platform - the daemon machine's `process.platform`.
 * @returns the error to throw; the command did not run.
 */
function sandboxUnavailable(mode: ConfinedSandboxMode, platform: string): SandboxError {
  return new SandboxError(
    `sandbox mode "${mode}" is requested on a ${platform} daemon, which has no usable sandbox runner; `
    + 'refusing to run the command unconfined. Install bubblewrap on that host, or switch the caller to danger-full-access.',
    SANDBOX_UNAVAILABLE,
  )
}

/**
 * Wrap one command for the run's policy.
 * @param argv - the exact program and arguments the caller asked for.
 * @param run - the run's resolved sandbox facts.
 * @returns the command's confinement, or undefined when the run is unconfined.
 * @throws {SandboxError} `SANDBOX_UNAVAILABLE` when the run is confined and no runner is usable here; the command did not
 *   run.
 */
export function confinedExec(argv: readonly string[], run: RunSandbox): ConfinedCommand | undefined {
  if (run.mode === 'danger-full-access') return undefined
  const { runner } = run
  if (runner === undefined) throw sandboxUnavailable(run.mode, process.platform)
  const wrap: ConfinedArgv = {
    argv: [...bwrapRunnerArgv(run.policy), '--', ...argv],
    enforcement: 'full',
    denialSignatures: BWRAP_DENIAL_SIGNATURES,
    runnerFailureRules: BWRAP_RUNNER_FAILURE_RULES,
  }
  return { run: { ...run, enforcement: 'full', runner }, wrap }
}

/**
 * The sandbox facts of one settled command: the run's enforcement, and whether this command's own failure was a file
 * effect its runner refused.
 * @param command - the command's confinement, or undefined when the run left it unconfined.
 * @param run - the run's resolved sandbox facts.
 * @param exitCode - the command's exit code.
 * @param stderr - the command's standard error as `exec` retains it: its last bytes when it was truncated.
 * @returns the facts for the exec result.
 */
export function execFacts(
  command: ConfinedCommand | undefined, run: RunSandbox, exitCode: number | null, stderr: string,
): EnvironmentExecSandbox {
  if (command === undefined) return { mode: run.mode, denied: false }
  return { mode: run.mode, enforcement: run.enforcement, denied: matchesSignature(exitCode, stderr, command.wrap.denialSignatures) }
}

/**
 * Attribute a failure a confined command's runner reported before the command itself ran, which must never read as a
 * command failure or as an unconfined run.
 * @param command - the command's confinement, or undefined when the run left it unconfined.
 * @param exitCode - the exit code the runner or the command left, or null after a signal.
 * @param stderr - the process's standard error as `exec` retains it: its last bytes when it was truncated.
 * @returns the coded failure, or undefined when the runner started the command.
 */
export function runnerFailure(
  command: ConfinedCommand | undefined, exitCode: number | null, stderr: string,
): SandboxError | undefined {
  if (command === undefined) return undefined
  const { run, wrap } = command
  const failure = classifyRunnerFailure(exitCode, stderr, wrap.runnerFailureRules)
  return failure === undefined ? undefined : runnerUnavailable(run.runner, run.mode, failure.detail)
}

/**
 * Attribute a spawn failure of a confined command to its runner. Under confinement the runner starts first, so a
 * rejection here means the command never ran.
 * @param command - the command's confinement, or undefined when the run left it unconfined.
 * @param error - the rejection the spawn reported.
 * @returns the coded runner failure, or the rejection unchanged when the command ran unconfined.
 */
export function spawnFailure(command: ConfinedCommand | undefined, error: Error): Error {
  if (command === undefined) return error
  const { run } = command
  return runnerUnavailable(run.runner, run.mode, error.message, error)
}

/**
 * The coded failure of a runner that could not confine one command of an otherwise confined run.
 * @param runner - the runner that failed.
 * @param mode - the confined mode the run holds.
 * @param detail - the runner's own diagnostic, or the spawn rejection's message.
 * @param cause - the failure behind the diagnostic, when there is one.
 * @returns the error to reject the command with.
 */
function runnerUnavailable(
  runner: EnvironmentSandboxRunner, mode: ConfinedSandboxMode, detail: string, cause?: unknown,
): SandboxError {
  return new SandboxError(
    `the ${runner} runner failed before the command ran under sandbox mode "${mode}": ${detail}. `
    + 'The command did not run; repair that runner on the daemon host, or switch the caller to danger-full-access.',
    SANDBOX_UNAVAILABLE,
    cause === undefined ? undefined : { cause },
  )
}
