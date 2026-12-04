/** The version of this package, which the handshake's refusal messages name. */

import { readFileSync } from 'node:fs'

/**
 * Read this package's version from its own manifest.
 * @returns the version the manifest states, or `unknown` when the running copy cannot read its manifest or names none.
 */
export function packageVersion(): string {
  try {
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { readonly version?: unknown }
    return typeof manifest.version === 'string' && manifest.version !== '' ? manifest.version : 'unknown'
  } catch {
    // A copy bundled without a manifest still negotiates; its refusals then name no version.
    return 'unknown'
  }
}
