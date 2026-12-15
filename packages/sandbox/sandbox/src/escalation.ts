/**
 * The escalation vocabulary and choreography shared by every sandbox-enforcing
 * tool family (`@deepseek-ai/dsh-tool-bash`, `@deepseek-ai/dsh-tool-fs`): the
 * widening ladder, the argument-pairing validation, the model-facing
 * denial/hint markers, and {@link approveEscalation} — the ordered fail-closed
 * sequence that resolves a `sandbox_permissions` request through a
 * user-approval channel BEFORE anything executes. One home keeps the two
 * families' approval ordering and verbatim error texts from drifting apart.
 *
 * The channel is a minimal STRUCTURAL function shape ({@link EscalationAsk}),
 * not the approval service type: the tool layer — which owns the agent, the
 * call id, and the tool name — closes over `ctx.approval.request(...)` and
 * hands the closure down, so this package never depends on the approval or
 * agent packages.
 *
 * @module dsh-sandbox/escalation
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { escalationDisplayReason } from './locales.ts'
import type { SandboxMode } from './index.ts'

/**
 * Every {@link SandboxEscalationError} code:
 * - `SANDBOX_ESCALATION_INVALID_ARGUMENT` — the escalation fields are unpaired, the justification is blank, or the
 *   target or the call's effective mode is not a sandbox mode; the model corrects the request.
 * - `SANDBOX_ESCALATION_UNAVAILABLE` — the composition cannot ask for approval: no approval service, no calling Agent,
 *   or no approval channel.
 * - `SANDBOX_ESCALATION_REJECTED` — the user declined the escalation; the operation stays denied.
 * - `SANDBOX_ESCALATION_CANCELLED` — the approval request ended without a decision while the call itself was not cancelled.
 */
export const SANDBOX_ESCALATION_ERROR_CODES = [
  'SANDBOX_ESCALATION_INVALID_ARGUMENT',
  'SANDBOX_ESCALATION_UNAVAILABLE',
  'SANDBOX_ESCALATION_REJECTED',
  'SANDBOX_ESCALATION_CANCELLED',
] as const

/** One code from {@link SANDBOX_ESCALATION_ERROR_CODES}. */
export type SandboxEscalationErrorCode = typeof SANDBOX_ESCALATION_ERROR_CODES[number]

/** A `sandbox_permissions` request that did not produce a grant; nothing executed. */
export class SandboxEscalationError extends HarnessError {
  override readonly code: SandboxEscalationErrorCode

  /**
   * @param message - the model-facing explanation and the safe next step.
   * @param code - the failure class consumers route on.
   */
  constructor(message: string, code: SandboxEscalationErrorCode) {
    super(message, code)
    this.name = 'SandboxEscalationError'
    this.code = code
  }
}

/**
 * The strictly-wider table: what a call whose effective mode is the key may
 * escalate TO. Checked at EXECUTION, never baked into a tool schema — the
 * schema's enum is {@link ESCALATION_TARGETS}, because schemas are
 * registry-global while the effective mode is per-call truth.
 */
export const WIDER_MODES: Record<string, readonly SandboxMode[]> = {
  'read-only': ['workspace-write', 'danger-full-access'],
  'workspace-write': ['danger-full-access'],
}

/**
 * The closed escalation-target vocabulary — every mode a call could ever
 * escalate TO (`read-only` is the floor; nothing escalates to it). Advertised
 * whenever the mounted capability confines: cutting the enum down to the modes
 * wider than the composition's DEFAULT would strand a session whose effective
 * mode sits below it (a `danger-full-access` default would advertise nothing
 * while a narrower-switched session stays confined with no lever).
 */
export const ESCALATION_TARGETS: readonly SandboxMode[] = ['workspace-write', 'danger-full-access']

/**
 * Validate the escalation argument pairing a tool schema cannot express:
 * `sandbox_permissions` and `justification` travel together — an approval
 * prompt without a reason, or a reason driving nothing, is a malformed ask —
 * and the justification must be a non-empty sentence.
 * A violation throws {@link SandboxEscalationError} `SANDBOX_ESCALATION_INVALID_ARGUMENT`.
 * @param sandboxPermissions - the raw `sandbox_permissions` argument, if given.
 * @param justification - the raw `justification` argument, if given.
 */
export function validateEscalationArgs(sandboxPermissions: string | undefined, justification: string | undefined): void {
  if (sandboxPermissions !== undefined && justification === undefined) {
    throw new SandboxEscalationError('invalid escalation: sandbox_permissions requires a justification', 'SANDBOX_ESCALATION_INVALID_ARGUMENT')
  }
  if (justification !== undefined && sandboxPermissions === undefined) {
    throw new SandboxEscalationError('invalid escalation: justification is only valid together with sandbox_permissions', 'SANDBOX_ESCALATION_INVALID_ARGUMENT')
  }
  if (justification !== undefined && justification.trim().length === 0) {
    throw new SandboxEscalationError('invalid justification: expected a non-empty sentence', 'SANDBOX_ESCALATION_INVALID_ARGUMENT')
  }
}

/**
 * The model-facing denial marker — the one vocabulary both enforcing families
 * teach and report, so the model recognizes a policy denial identically
 * whether the kernel refused a bash file effect or the filesystem provider's
 * fence refused a mutation.
 * @param mode - the mode the denied call ran under.
 * @returns the marker line, exactly as the model sees it.
 */
export function sandboxDenialMarker(mode: SandboxMode): string {
  return `[sandbox: file access denied under ${mode} mode]`
}

/**
 * The same-turn escalation hint that rides a denial when the composition
 * advertises the escalation fields — the nudge lives at the decision point so
 * the sanctioned retry does not depend on the model recalling the tool
 * description.
 * @param subject - the family's noun for the denied action (`command` for
 *   bash, `operation` for a filesystem mutation).
 * @returns the hint line, exactly as the model sees it.
 */
export function escalationHintMarker(subject: string): string {
  return `[sandbox: escalation available — retry this exact ${subject} once with sandbox_permissions (the narrowest wider mode that suffices) + justification; the approval prompt asks the user]`
}

/**
 * The model-facing `sandbox_permissions` parameter description, which carries
 * the escalation rules for every enforcing family.
 * @param subject - the family's noun for the denied action (`command` for
 *   bash, `operation` for a filesystem mutation).
 * @returns the parameter description, exactly as the model sees it.
 */
export function sandboxPermissionsDescription(subject: string): string {
  return `The narrowest wider sandbox mode for a one-shot retry of the exact ${subject} the sandbox just denied; the retry asks the user for approval.`
}

/** Subject kind for a tool's sandbox escalation parameter pair. */
export type EscalationSchemaSubject = 'command' | 'operation' | 'program'

/** Parameter schema fields for the `sandbox_permissions` / `justification` pair. */
export interface EscalationSchemaFields {
  readonly sandbox_permissions: {
    readonly type: 'string'
    readonly enum: SandboxMode[]
    readonly description: string
  }
  readonly justification: {
    readonly type: 'string'
    readonly description: string
  }
}

/**
 * Canonical escalation parameter schemas by tool family, shared by tools that
 * advertise escalation and by PTC registries that omit inherited escalation fields.
 */
export const ESCALATION_SCHEMA_FIELDS: Readonly<Record<EscalationSchemaSubject, EscalationSchemaFields>> = {
  command: {
    sandbox_permissions: {
      type: 'string',
      enum: [...ESCALATION_TARGETS],
      description: sandboxPermissionsDescription('command'),
    },
    justification: {
      type: 'string',
      description: 'Required with sandbox_permissions: one sentence for the user explaining why this exact command needs the wider access. '
        + 'Use the language of the user’s current request.',
    },
  },
  operation: {
    sandbox_permissions: {
      type: 'string',
      enum: [...ESCALATION_TARGETS],
      description: sandboxPermissionsDescription('operation'),
    },
    justification: {
      type: 'string',
      description: 'Required with sandbox_permissions: one sentence for the user explaining '
        + 'why this exact file operation needs the wider access. Use the language of the user’s current request.',
    },
  },
  program: {
    sandbox_permissions: {
      type: 'string',
      enum: [...ESCALATION_TARGETS],
      description: 'Wider sandbox mode for this complete program execution; requires justification and approval.',
    },
    justification: {
      type: 'string',
      description: 'Reason this complete program needs wider access, shown to the user for approval. Use the language of the user’s current request.',
    },
  },
}

/**
 * Build the escalation parameter fields for a confining tool, optionally
 * narrowing the advertised target enum to `modes`.
 * @param subject - tool family noun (`command`, `operation`, or `program`).
 * @param modes - advertised target modes (defaults to {@link ESCALATION_TARGETS}).
 * @returns parameter specs for `sandbox_permissions` and `justification`.
 */
export function escalationSchemaFields(
  subject: EscalationSchemaSubject,
  modes: readonly SandboxMode[] = ESCALATION_TARGETS,
): EscalationSchemaFields {
  const base = ESCALATION_SCHEMA_FIELDS[subject]
  return {
    sandbox_permissions: { ...base.sandbox_permissions, enum: [...modes] },
    justification: { ...base.justification },
  }
}

/**
 * The closed outcome vocabulary of one escalation ask — structurally identical
 * to the approval seam's `ApprovalOutcome` so an `ApprovalService.request`
 * return is assignable without this package importing it.
 */
export type EscalationOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

/**
 * The minimal approval-request shape {@link approveEscalation} needs —
 * structurally the approval seam's `ApprovalService`, generic over the agent
 * type `A` and call-id type `C` so this package resolves escalations through
 * `ctx.approval` without importing the approval or agent packages (the tool
 * layer infers `A`/`C` as its own `Agent`/`ToolCallId`).
 */
export interface EscalationApprover<A = object, C = string> {
  /**
   * Ask the human to approve one action, resolving to a closed outcome.
   * @param req - the audit request with optional localized displayReason and presentation lifetime signal.
   * @returns the human's decision as a closed {@link EscalationOutcome}.
   */
  request(req: {
    agent: A
    toolName: string
    callId: C
    reason: string
    displayReason?: { readonly en: string; readonly [locale: string]: string }
    signal?: AbortSignal
  }): Promise<EscalationOutcome>
}

/**
 * The approval ingredients an escalating tool hands {@link approveEscalation}:
 * the approval requester (`ctx.approval`, or `undefined` when none is
 * composed), the calling agent (or `undefined` for an agent-less execution),
 * and the call's identity. The tool layer holds all of these; this package
 * only judges them.
 */
export interface EscalationApproval<A = object, C = string> {
  /** The approval requester (`ctx.approval`), or `undefined` when none is composed. */
  approver: EscalationApprover<A, C> | undefined
  /** The calling agent, or `undefined` for an agent-less execution (fails closed). */
  agent: A | undefined
  /** The tool-call id the approval prompt attaches to. */
  callId: C
  /** The tool name recorded on the approval request. */
  toolName: string
  /** The tool-execution abort signal the approval request rides, when present. */
  signal?: AbortSignal
}

/** The execution host an escalated call runs on, as the approval prompt names it. */
export interface EscalationHost {
  /** The host's display name. */
  readonly name: string
  /** The absolute directory on that machine the call runs in. */
  readonly directory: string
}

/** One escalation request, as {@link approveEscalation} judges it. */
export interface EscalationRequest {
  /** The requested target mode (schema-pinned to {@link ESCALATION_TARGETS} when advertised). */
  requestedMode: string
  /** The model's one-sentence reason, shown verbatim to the user inside the audit reason. */
  justification: string
  /** The call's effective mode (session override ?? composition default); requesting it or a weaker mode needs no approval. */
  effectiveMode: SandboxMode
  /** The family's noun for the escalated action in user-facing texts (`command` for bash, `operation` for fs). */
  subject: string
  /**
   * The execution host the call runs on, which the prompt and the audit reason name; absent for a call on this
   * host. The approval is asked on this host either way, before the call reaches that machine.
   */
  host?: EscalationHost
}

/**
 * Resolve a sandbox permission request before execution. The sandbox never
 * narrows a call: a target that is the call's effective mode or weaker is a
 * no-op that returns the effective mode without approval. A strictly wider
 * mode requires approval and applies only to this call. Unknown modes,
 * missing approval services or agents for widening, and non-grant outcomes
 * throw {@link SandboxEscalationError} before execution; a `cancelled`
 * outcome while `approval.signal` is aborted rethrows the signal's reason.
 * @param request - the escalation to judge (see {@link EscalationRequest}).
 * @param approval - the approval ingredients the tool holds (see {@link EscalationApproval}).
 * @returns the granted mode, consumed by the one call that asked.
 */
export async function approveEscalation<A, C>(request: EscalationRequest, approval: EscalationApproval<A, C>): Promise<SandboxMode> {
  const { requestedMode: mode, effectiveMode, justification, subject, host } = request
  if (mode === effectiveMode || (WIDER_MODES[mode] ?? []).includes(effectiveMode)) return effectiveMode
  // Widening is an EXECUTION check against the call's effective mode —
  // deliberately not a schema constraint (the enum is the closed target
  // vocabulary; the effective mode is per-call truth).
  if (!(WIDER_MODES[effectiveMode] ?? []).includes(mode as SandboxMode)) {
    throw new SandboxEscalationError(
      `unsupported sandbox escalation from "${effectiveMode}" to "${mode}"`,
      'SANDBOX_ESCALATION_INVALID_ARGUMENT',
    )
  }
  if (approval.approver === undefined) {
    throw new SandboxEscalationError(
      `sandbox escalation to "${mode}" requires approval, but no approval service is composed`,
      'SANDBOX_ESCALATION_UNAVAILABLE',
    )
  }
  if (approval.agent === undefined) {
    throw new SandboxEscalationError(
      `sandbox escalation to "${mode}" requires approval, but the call has no agent to route it through`,
      'SANDBOX_ESCALATION_UNAVAILABLE',
    )
  }
  // Self-contained for the audit trail: approval/asked stores this reason,
  // and the target mode is part of the grant's identity.
  const outcome = await approval.approver.request({
    agent: approval.agent,
    toolName: approval.toolName,
    callId: approval.callId,
    reason: host === undefined
      ? `escalate sandbox to ${mode}: ${justification}`
      : `escalate sandbox to ${mode} on ${host.name} in ${host.directory}: ${justification}`,
    displayReason: escalationDisplayReason(mode, justification, host),
    ...approval.signal ? { signal: approval.signal } : {},
  })
  switch (outcome) {
    // The schema enum already pinned `mode` to the closed target vocabulary;
    // the check above proved it is strictly wider.
    case 'allowed-once': return mode as SandboxMode
    case 'rejected':
      throw new SandboxEscalationError(
        `the user rejected escalating this ${subject} to "${mode}"; it stays denied, so stop and explain instead of working around it`,
        'SANDBOX_ESCALATION_REJECTED',
      )
    case 'cancelled':
      // A cancelled call keeps its own cancellation so the registry records it as aborted.
      approval.signal?.throwIfAborted()
      throw new SandboxEscalationError(`approval for escalating to "${mode}" was cancelled`, 'SANDBOX_ESCALATION_CANCELLED')
    case 'unavailable':
      throw new SandboxEscalationError(
        `sandbox escalation to "${mode}" requires approval, but no approval channel is available`,
        'SANDBOX_ESCALATION_UNAVAILABLE',
      )
    default: return assertNever(outcome, 'EscalationOutcome')
  }
}
