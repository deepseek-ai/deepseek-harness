/**
 * Request-header reconstruction utilities over full `request/header` session
 * events. Anyone holding a session log reconstructs the {@link EpochHeader}
 * any request was built under by taking the latest canonical snapshot; the
 * loop uses the same equality helper to avoid logging unchanged headers. The
 * route metadata of `request/context` events is reconstructed the same way.
 *
 * @module @deepseek-ai/dsh-session-store/request-header
 */

import { callConfigEquals } from '@deepseek-ai/dsh-llm'
import type { ToolSchema } from '@deepseek-ai/dsh-llm'
import type { EpochHeader, RequestContext, SessionEvent } from '@deepseek-ai/dsh-session'
import type { ReadonlySessionData, SessionStateDefinition } from '@deepseek-ai/dsh-session-data'

/**
 * Read the latest canonical request header without opening a live Session.
 * @param data - the Session data whose registered state holds the header.
 * @returns a borrowed read-only header, null before the first request, or undefined when the state is unavailable.
 * @throws The recorded failure if the header state could not be restored or updated.
 */
export function readRequestHeader(data: ReadonlySessionData): Readonly<EpochHeader> | null | undefined {
  const entry = data.getState(requestHeaderStateDefinition.key)
  if (entry?.meta.error) throw entry.error
  return entry?.value as EpochHeader | null | undefined
}

/**
 * Normalize a header to canonical form: an empty tool list becomes an absent
 * field, matching how requests are built. Logging, folding, and comparison use
 * this one representation.
 * @param header - the header to normalize (not mutated).
 * @returns the canonical header.
 */
export function canonicalHeader(header: EpochHeader): EpochHeader {
  const adapterDefaults = header.adapterDefaults
  return {
    config: header.config,
    ...adapterDefaults?.reasoningEffort === true || adapterDefaults?.maxTokens === true
      ? { adapterDefaults }
      : {},
    ...header.tools !== undefined && header.tools.length > 0 ? { tools: header.tools } : {},
  }
}

/** Canonical JSON equality for tool schemas assembled through the same path. */
function sameSchema(a: ToolSchema, b: ToolSchema): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * Field-wise equality over canonical headers. Tool schemas compare in order.
 * @param a - one canonical header.
 * @param b - the other.
 * @returns whether config, adapter defaults, and tools all match.
 */
export function headerEquals(a: EpochHeader, b: EpochHeader): boolean {
  if (
    !callConfigEquals(a.config, b.config)
    || a.adapterDefaults?.reasoningEffort !== b.adapterDefaults?.reasoningEffort
    || a.adapterDefaults?.maxTokens !== b.adapterDefaults?.maxTokens
  ) return false
  const at = a.tools ?? []
  const bt = b.tools ?? []
  return at.length === bt.length && at.every((tool, i) => sameSchema(tool, bt[i] as ToolSchema))
}

/** Request-header transition: a `request/header` event yields its canonical header; any other event returns `state` itself. */
function applyRequestHeader(state: EpochHeader | null, event: SessionEvent): EpochHeader | null {
  return event.type === 'request/header' ? canonicalHeader(event.data.header) : state
}

/** Request-context transition: a `request/context` event yields a copy of its route metadata; any other event returns `state` itself. */
function applyRequestContext(state: RequestContext | null, event: SessionEvent): RequestContext | null {
  return event.type === 'request/context' ? { ...event.data } : state
}

/**
 * State definition that `Session.requestHeader()` reads: the canonical
 * {@link EpochHeader} of the latest `request/header` event, or `null` before
 * the first one.
 */
export const requestHeaderStateDefinition = {
  key: 'requestHeader',
  init: () => null,
  apply: applyRequestHeader,
} satisfies SessionStateDefinition<'requestHeader', EpochHeader | null>

/**
 * State definition that `Session.requestContext()` reads: a copy of the latest
 * `request/context` event's route metadata, or `null` before the first one.
 */
export const requestContextStateDefinition = {
  key: 'requestContext',
  init: () => null,
  apply: applyRequestContext,
} satisfies SessionStateDefinition<'requestContext', RequestContext | null>
