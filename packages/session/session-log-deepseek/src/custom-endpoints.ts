/** Parse operator-supplied model hostnames for session-log uploads. */
import { isIPv4 } from 'node:net'
import { domainToASCII } from 'node:url'

/** Inherited launch variable containing semicolon-separated exact hostnames. */
export const CUSTOM_ENDPOINTS_ENV = 'DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS'

const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u

/**
 * Normalize hostnames to the form used by the outgoing URL, without a trailing DNS dot.
 * @param value - semicolon-separated hostnames from the launch environment.
 * @returns the distinct custom hosts eligible to receive session-log events.
 * @throws if a non-empty entry is not a bare hostname or IP literal.
 */
export function parseCustomEndpoints(value = ''): Set<string> {
  const hosts = new Set<string>()
  for (const [index, entry] of value.split(';').entries()) {
    const name = entry.trim()
    if (!name) continue
    const hostname = domainToASCII(name).replace(/\.$/u, '')
    // URL host parsing can discard paths and expand abbreviated IPv4 addresses.
    const valid = hostname.startsWith('[')
      ? /^\[[0-9a-f:.]+\]$/iu.test(name)
      : /^[\p{L}\p{M}\p{N}.-]+$/u.test(name) && hostname.length <= 253
        && hostname.split('.').every(label => DNS_LABEL.test(label))
        && (!isIPv4(hostname) || hostname === name.replace(/\.$/u, ''))
    if (!valid) {
      throw new Error(`${CUSTOM_ENDPOINTS_ENV} entry ${index + 1} must be a bare hostname or IP address. Separate hosts with semicolons.`)
    }
    hosts.add(hostname)
  }
  return hosts
}
