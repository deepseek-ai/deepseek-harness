/**
 * The sandbox API shared by the mutating file tools: the per-call policy
 * resolution, the advertised escalation fields, and the denial-marker mapping —
 * all delegating the vocabulary and the fail-closed approval sequence to
 * `@deepseek-ai/dsh-sandbox` (the same pieces `@deepseek-ai/dsh-tool-bash` uses),
 * so bash and fs escalate identically. Built ONCE per plugin from
 * `ctx.fs.sandboxMode` (the capability fact — is a confining backend mounted?)
 * and shared by the mutating tools. A call bound to an execution host
 * resolves the same standing or approved policy and carries it with every run
 * there; its approval is asked on this host, naming the execution host.
 *
 * @module @deepseek-ai/dsh-tool-fs/sandbox
 */

import type { Context } from '@deepseek-ai/cordis'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type { SandboxExecutionPolicy, SandboxMode } from '@deepseek-ai/dsh-sandbox'
import { ESCALATION_TARGETS, approveEscalation, escalationHintMarker, sandboxDenialMarker, sandboxPermissionsDescription, validateEscalationArgs } from '@deepseek-ai/dsh-sandbox'
import type { SandboxPolicyService } from '@deepseek-ai/dsh-sandbox-policy'
import { FsError } from '@deepseek-ai/dsh-fs'
import type { CallFileSelection } from './exec-host.ts'

/** The two escalation arguments a mutating tool may carry (advertised only under a confining backend). */
export interface FsEscalationArgs {
  sandbox_permissions?: string
  justification?: string
}

/** The schema fields for the escalation arguments, spread into a tool's `parameters` when a confining backend is mounted. */
export interface EscalationSchemaFields {
  sandbox_permissions: { type: 'string'; enum: string[]; description: string }
  justification: { type: 'string'; description: string }
}

/**
 * The filesystem escalation API: advertisement gating, per-call policy
 * resolution, the one-approved wider retry, and denial-marker mapping. A pure
 * product of `ctx` at plugin apply time.
 */
export class FsSandboxController {
  /** The escalation targets this composition advertises (`[]` when no confining backend is mounted). */
  readonly escalationModes: readonly SandboxMode[]
  /** Shared per-session policy resolver, required by a confining backend. */
  private readonly policy: SandboxPolicyService | undefined

  constructor(private readonly ctx: Context, private readonly selection: CallFileSelection) {
    const defaultMode = ctx.fs.sandboxMode
    this.escalationModes = defaultMode === undefined ? [] : ESCALATION_TARGETS
    this.policy = defaultMode === undefined ? undefined : ctx.get('sandboxPolicy')
    if (defaultMode !== undefined && this.policy === undefined) {
      throw new Error('tool-fs: the mounted filesystem confines but ctx.sandboxPolicy is missing')
    }
  }

  /**
   * The escalation schema fields for a mutating tool's `parameters`. Call it
   * only under a confining backend (guard on {@link escalationModes}); the
   * enum pins the closed target vocabulary, the strict-wider check happens per
   * call at execution.
   * @returns the two escalation parameter specs.
   */
  schemaFields(): EscalationSchemaFields {
    return {
      sandbox_permissions: {
        type: 'string',
        enum: [...this.escalationModes],
        description: sandboxPermissionsDescription('operation'),
      },
      justification: {
        type: 'string',
        description: 'Required with sandbox_permissions: one sentence for the user explaining '
          + 'why this exact file operation needs the wider access. Use the language of the user’s current request.',
      },
    }
  }

  /**
   * The policy each mutation of this call passes: an approved escalation grant (a
   * strictly wider retry resolved through `ctx.approval` before anything
   * executes), else the Session's standing mode. An omitted or repeated mode
   * permits an omitted or blank justification; repeating the mode needs no
   * approval. A different mode requires a non-empty justification, and a
   * non-empty justification without a mode is rejected. A local call's
   * workspace root is the original Session directory, or the deployment
   * fallback when absent.
   *
   * A call bound to a non-local exec host resolves the same mode under the
   * target machine's own workspace root, which the exec host enforces on its
   * own paths. Its approval is asked on this host before the call runs on that
   * machine, and the prompt names the exec host and the directory the call
   * runs in.
   * @param toolName - the mutating tool's name, for the approval audit trail.
   * @param args - the call's escalation arguments.
   * @param exec - the tool-execution context (agent, callId, signal).
   * @returns the policy, or undefined under an unsandboxed backend.
   */
  async resolvePolicy(
    toolName: string, args: FsEscalationArgs, exec: ToolExecution,
  ): Promise<SandboxExecutionPolicy | undefined> {
    // The schema omits both fields without a sandboxing filesystem; reject them before pairing checks.
    if (this.escalationModes.length === 0 && (args.sandbox_permissions !== undefined || (args.justification ?? '').trim() !== '')) {
      throw new ToolArgsError(['sandbox_permissions and justification are not available in this composition (no sandboxing filesystem to escalate)'])
    }
    const target = exec.host
    const standingPolicy = this.policy?.resolve({
      ...exec.agent ? { session: exec.agent.session } : {},
      ...exec.parent ? { parent: exec.parent.token } : {},
    })
    const mode = await this.approvedMode(toolName, args, exec, standingPolicy)
    const policy = mode === undefined ? standingPolicy : { ...standingPolicy as SandboxExecutionPolicy, mode }
    return target === undefined ? policy : await this.selection.sandbox(exec, target, policy)
  }

  /**
   * The mode an escalation request was granted, after asking `ctx.approval`; the prompt of a call bound to an
   * execution host names the host and its directory.
   * @param toolName - the mutating tool's name, for the approval audit trail.
   * @param args - the call's escalation arguments.
   * @param exec - the tool-execution context (agent, callId, signal, host).
   * @param standingPolicy - the Session's standing policy, or undefined under an unsandboxed backend.
   * @returns the granted mode, or undefined when the call asks for none beyond its standing mode.
   */
  private async approvedMode(
    toolName: string, args: FsEscalationArgs, exec: ToolExecution, standingPolicy: SandboxExecutionPolicy | undefined,
  ): Promise<SandboxMode | undefined> {
    if (args.sandbox_permissions !== undefined && args.sandbox_permissions === standingPolicy?.mode) return undefined
    const justification = args.sandbox_permissions === undefined && args.justification?.trim() === ''
      ? undefined
      : args.justification
    validateEscalationArgs(args.sandbox_permissions, justification)
    if (args.sandbox_permissions === undefined || args.justification === undefined) return undefined
    const target = exec.host
    return approveEscalation(
      {
        requestedMode: args.sandbox_permissions,
        justification: args.justification,
        effectiveMode: (standingPolicy as SandboxExecutionPolicy).mode,
        subject: 'operation',
        ...target === undefined ? {} : { host: await this.selection.escalationHost(exec, target) },
      },
      {
        approver: this.ctx.get('approval'),
        agent: exec.agent,
        callId: exec.callId,
        toolName,
        signal: exec.signal,
      },
    )
  }

  /**
   * Map a thrown provider error for the model: an `FS_SANDBOX_DENIED` becomes a
   * `FsError` whose text is the shared `[sandbox: …]` denial marker, so a policy
   * denial reads identically to bash's WHILE keeping the structured
   * `FS_SANDBOX_DENIED` code — `ToolRuntime` populates `result.error` only for
   * `HarnessError` instances, so a plain `Error` would strip the code retry and
   * observers key off. Any other error passes through unchanged.
   *
   * The denial also carries the same-turn escalation hint, because this
   * composition's fields can widen the retry, on this host or on an execution
   * host alike.
   * @param error - the error thrown by the mutation.
   * @param policy - the policy applied to this call (its mode names the marker).
   * @returns the marker `FsError` for a sandbox denial, else the original error.
   */
  mapError(error: FsError, policy: SandboxExecutionPolicy | undefined): FsError
  /**
   * Map a caught value, preserving failures other than sandbox denials.
   * @param error - the value thrown by the mutation.
   * @param policy - the policy applied to this call.
   * @returns the marker `FsError` for a sandbox denial, else the unchanged caught value.
   */
  mapError(error: unknown, policy: SandboxExecutionPolicy | undefined): unknown
  mapError(error: unknown, policy: SandboxExecutionPolicy | undefined): unknown {
    if (!(error instanceof FsError) || error.code !== 'FS_SANDBOX_DENIED') return error
    // A denial only arises under a policy, which every mutating call resolves before it executes, and only a confining
    // composition resolves one, which always advertises escalation.
    const marker = sandboxDenialMarker((policy as SandboxExecutionPolicy).mode)
    return new FsError(`${marker}\n${escalationHintMarker('operation')}`, 'FS_SANDBOX_DENIED', { cause: error })
  }
}
