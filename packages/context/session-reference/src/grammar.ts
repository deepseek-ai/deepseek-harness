/**
 * Browser-safe `dsh-session:` URI and `@[label](uri)` mention encoding shared by the Host resolver and web clients.
 *
 * @module @deepseek-ai/dsh-session-reference/grammar
 */

import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { bytesToBase64 } from '@deepseek-ai/dsh-util-crypto'
import type { SessionReferenceInput } from './types.ts'

/** URI scheme reserved for DeepSeek Harness session snapshots. */
export const SESSION_REFERENCE_SCHEME = 'dsh-session:'

/**
 * Encode any JavaScript session-id string as a canonical lossless URI.
 * @param sessionId - opaque session id to serialize.
 * @returns canonical `dsh-session:` URI.
 */
export function encodeSessionReferenceUri(sessionId: SessionId): string {
  const payload = bytesToBase64(new TextEncoder().encode(JSON.stringify(sessionId)))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')
  return `${SESSION_REFERENCE_SCHEME}${payload}`
}

/**
 * Render a host-neutral Markdown mention carrying the canonical URI.
 * @param reference - structured id and optional display label.
 * @returns escaped `@[label](uri)` mention.
 */
export function formatSessionReferenceMention(reference: SessionReferenceInput): string {
  const label = (reference.label ?? reference.sessionId).replace(/[\\\]]/gu, match => `\\${match}`)
  return `@[${label}](${encodeSessionReferenceUri(reference.sessionId)})`
}
