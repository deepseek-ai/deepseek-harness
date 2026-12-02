/**
 * Which platform pages the IM bots page may show and open: the same rule the connector account surfaces apply to
 * authorization pages, so a scan page or a fix link never sends the user to a plain-HTTP or non-web address.
 */

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

/**
 * Whether a page a platform names may reach the browser.
 * @param url - the address the platform reported.
 * @returns true for an HTTPS address, or an HTTP address on a loopback host such as a local authorization server.
 */
export function isOpenablePage(url: string): boolean {
  if (!URL.canParse(url)) return false
  const parsed = new URL(url)
  return parsed.protocol === 'https:' || (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname))
}
