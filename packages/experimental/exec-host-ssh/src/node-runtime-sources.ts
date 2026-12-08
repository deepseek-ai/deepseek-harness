/** Order and validation of HTTPS bases for Node distributions. */

/** Default sources, with the canonical distribution first for alternate release checksums. */
export const NODE_RUNTIME_SOURCES: [string, ...string[]] = ['https://nodejs.org/dist', 'https://npmmirror.com/mirrors/node']

/**
 * Test an unadorned HTTPS distribution base URL, without credentials, query, or fragment.
 * @param value - field supplied by the operator.
 * @returns whether the field can serve as a distribution base URL.
 */
export function isRuntimeSource(value: string): boolean {
  const url = URL.parse(value)
  return url !== null && value.startsWith('https://') && !url.username && !url.password && !/[?#]/.test(value)
}
