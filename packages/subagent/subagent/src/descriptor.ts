/**
 * Records versioned child identity before publication. Persist explicit fields only. Cold resume requires
 * the live tree root and honors the header depth and historical composition. Current model choice comes
 * from selection events. On resume, the route supplies its default output budget.
 * @see [Subagent](../../../../docs/subsystems/subagent.md)
 * @module @deepseek-ai/dsh-subagent/descriptor
 */

import { z } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { ToolRestriction } from '@deepseek-ai/dsh-tools'
import { SubagentError } from './error.ts'

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * Durable identity and lifecycle mode of a session-backed subagent child,
     * appended once when the child is established, before its first
     * request. Historical continuable records may also carry their initial
     * composition. Log-only: it carries no `surfaceOp`, never enters
     * model history, and survives compaction.
     */
    'subagent/descriptor': SubagentDescriptorData
  }
}

/**
 * The current descriptor format version, stamped into every appended
 * `subagent/descriptor` event and required verbatim by {@link foldSubagentDescriptor}.
 * Supporting another composition input is a deliberate version change, never
 * an implicit extra field.
 */
export const SUBAGENT_DESCRIPTOR_VERSION = 3

/** Fields shared by every supported `subagent/descriptor` payload. */
interface SubagentDescriptorBase {
  /** Descriptor format version ({@link SUBAGENT_DESCRIPTOR_VERSION}). */
  readonly version: number
  /** Whether the child is a terminal one-shot run or a resumable conversation. */
  readonly mode: 'one-shot' | 'continuable'
  /** The `ctx.subagents` provider name that established the child. */
  readonly provider: string
}

/** A session-backed subagent that cannot be cold-resumed after its run. */
export interface OneShotSubagentDescriptorData extends SubagentDescriptorBase {
  readonly mode: 'one-shot'
  /**
   * The initial delegation's short `description`, kept as the child's durable
   * creation label so enumeration can identify the conversation without
   * replaying parent tool results or exposing the child prompt.
   */
  readonly label?: string
}

/**
 * A session-backed subagent that supports cold resume. Current writers record
 * only the identity fields; the optional composition fields come from
 * historical records and are reapplied on resume.
 */
export interface ContinuableSubagentDescriptorData extends SubagentDescriptorBase {
  readonly mode: 'continuable'
  /** The initial delegation's short `description`, used for durable enumeration. */
  readonly label: string
  /** Resolved child `agentOptions.provider`, when one was declared. */
  readonly agentProvider?: string
  /** Resolved child `agentOptions.model`, when one was declared. */
  readonly agentModel?: string
  /** Resolved child `agentOptions.reasoningEffort`, when one was declared. */
  readonly agentReasoningEffort?: ReasoningEffortId
  /** Per-child persona that shadows the deployment persona on resume. */
  readonly persona?: string
  /** Child tool scoping reapplied on resume. */
  readonly toolFilter?: ToolRestriction
}

/** The supported durable subagent identity and optional continuation composition. */
export type SubagentDescriptorData =
  | OneShotSubagentDescriptorData
  | ContinuableSubagentDescriptorData

/** Continuable identity fields before the writer stamps their format version. */
export type ContinuableSubagentDescriptorInput = Pick<ContinuableSubagentDescriptorData, 'mode' | 'provider' | 'label'>

const toolFilterSchema = z.strictObject({
  allow: z.array(z.string()).exactOptional(),
  deny: z.array(z.string()).exactOptional(),
}).refine(filter => filter.allow !== undefined || filter.deny !== undefined)

const descriptorSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    version: z.literal(SUBAGENT_DESCRIPTOR_VERSION),
    mode: z.literal('one-shot'),
    provider: z.string(),
    label: z.string().exactOptional(),
  }),
  z.strictObject({
    version: z.literal(SUBAGENT_DESCRIPTOR_VERSION),
    mode: z.literal('continuable'),
    provider: z.string(),
    label: z.string(),
    agentProvider: z.string().exactOptional(),
    agentModel: z.string().exactOptional(),
    agentReasoningEffort: z.string().transform(brandString<ReasoningEffortId>).exactOptional(),
    persona: z.string().exactOptional(),
    toolFilter: toolFilterSchema.exactOptional(),
  }),
])

/** Unknown fields take priority over malformed values within the same object. */
function descriptorProblem(issues: readonly z.core.$ZodIssue[]): string {
  const first = issues.reduce((earlier, issue) => {
    if (issue.code === 'unrecognized_keys' && (!issue.path.length || earlier.path[0] === 'toolFilter')) return issue
    return earlier
  })
  const [field, key] = first.path
  if (first.code === 'unrecognized_keys') return `${String(field ?? 'payload')} has unknown field "${first.keys[0]}"`
  if (field === 'mode') return 'mode must be "one-shot" or "continuable"'
  if (field !== 'toolFilter') return `${String(field)} must be a string`
  if (key !== undefined) return `toolFilter.${String(key)} must be an array of strings`
  return first.code === 'custom' ? 'toolFilter must declare allow and/or deny' : 'toolFilter must be an object'
}

/** Unsupported versions may have a different schema and must remain unclassified. */
function parseSubagentDescriptor(value: unknown): SubagentDescriptorData | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SubagentError('persisted subagent descriptor payload must be an object', 'NOT_RESUMABLE')
  }
  if (!('version' in value) || typeof value.version !== 'number') {
    throw new SubagentError('persisted subagent descriptor version must be a number', 'NOT_RESUMABLE')
  }
  if (value.version !== SUBAGENT_DESCRIPTOR_VERSION) return undefined
  const result = descriptorSchema.safeParse(value)
  if (!result.success) {
    throw new SubagentError(`persisted subagent descriptor ${descriptorProblem(result.error.issues)}`, 'NOT_RESUMABLE')
  }
  return result.data
}

/**
 * Build the current continuable child identity record.
 * @param input - the caller-collected continuable identity fields.
 * @returns the versioned continuable descriptor payload.
 */
export function snapshotSubagentDescriptor(
  input: ContinuableSubagentDescriptorInput,
): ContinuableSubagentDescriptorData {
  return {
    version: SUBAGENT_DESCRIPTOR_VERSION,
    mode: input.mode,
    provider: input.provider,
    label: input.label,
  }
}

/**
 * Fold a persisted child log to its supported descriptor. The first
 * `subagent/descriptor` event is authoritative — the establishing provider
 * appends exactly one, so a later same-type event cannot rewrite the declared
 * composition.
 * @param events - the loaded child session events.
 * @returns the descriptor, or `undefined` when the log has none or its
 *   version is not {@link SUBAGENT_DESCRIPTOR_VERSION} (the child cannot be
 *   classified by this runtime).
 * @throws {SubagentError} NOT_RESUMABLE for a missing or invalid version field
 *   or a malformed current-version payload.
 */
export function foldSubagentDescriptor(events: readonly SessionEvent[]): SubagentDescriptorData | undefined {
  const event = events.find(
    (candidate): candidate is SessionEvent<'subagent/descriptor'> => candidate.type === 'subagent/descriptor',
  )
  if (event === undefined) return undefined
  return parseSubagentDescriptor(event.data)
}
