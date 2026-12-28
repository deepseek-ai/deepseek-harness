/**
 * Stage one of this package's registration: what the `text` tab type IS.
 *
 * The type claims every `dsh-resource://file/session/<sessionId>/<path>`
 * address at the `fallback` band: it
 * is the plain viewer that any more specific type for the same address should
 * beat, the position VS Code's text editor holds among its editors. `canOpen`
 * refuses an address `parseFileAddress` rejects or that has no Session at claim time, where an
 * unclaimed address is the documented wiring error.
 */
import type { SidebarRightTabDefinition } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { parseFileAddress } from '@deepseek-ai/dsh-util-workspace-path'

/** The tab kind this package owns. */
export const TEXTPREVIEW_KIND = 'text'

/** This implementation's identity in the tab system: the key its body registers under. */
export const TEXTPREVIEW_ID = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview'

/**
 * The full address identifies the tab. Only the decoded filename determines its title and icon.
 * @param address - File resource address or an unrecognized address for best-effort display.
 * @returns The final path segment, or the address itself when the segment is empty.
 */
export function basenameOf(address: string): string {
  const parsed = parseFileAddress(address)
  if (parsed !== undefined) {
    const path = parsed.path.replaceAll('\\', '/')
    return path.slice(path.lastIndexOf('/') + 1) || address
  }
  const name = address.slice(address.lastIndexOf('/') + 1)
  if (name === '') return address
  try {
    return decodeURIComponent(name)
  } catch {
    // A malformed percent sequence is still a name; showing it raw beats refusing the address.
    return name
  }
}

/**
 * The text type's registry definition.
 * @returns the definition to register.
 */
export function textDefinition(): SidebarRightTabDefinition {
  return {
    id: TEXTPREVIEW_ID,
    kind: TEXTPREVIEW_KIND,
    // A character-class repetition includes literal dot segments that globstar excludes.
    patterns: ['dsh-resource://file/[\\s\\S]+'],
    priority: 'fallback',
    canOpen: address => parseFileAddress(address)?.scope === 'session',
    title: basenameOf,
  }
}
