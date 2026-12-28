/** Classification of npm CLI failures shared by the scripts that write to the registry. */

/**
 * Codes for a request that did not settle, rather than one npm rejected. The
 * same request may succeed later, or may already have taken effect.
 *
 * `E409 Failed to save packument` answers publishes that outrun the registry's
 * own processing.
 */
const TRANSIENT_CODES = [
  'E408', 'E409', 'E429', 'E500', 'E502', 'E503', 'E504',
  'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN',
  'ECONNECTIONTIMEOUT', 'EIDLETIMEOUT', 'ERESPONSETIMEOUT', 'ETRANSFERTIMEOUT',
]

/**
 * Whether a failed npm write is worth another attempt.
 * @param output - combined npm output.
 * @returns True when the failure does not reject what was sent.
 */
export function isTransientFailure(output: string): boolean {
  const code = /\bcode (E[A-Z0-9_]+)/u.exec(output)?.[1]
  return code !== undefined && TRANSIENT_CODES.includes(code)
}
