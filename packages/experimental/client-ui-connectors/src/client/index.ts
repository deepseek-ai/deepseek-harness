/**
 * Connectors, browser half: the Plugins page Installed workspace section that lists the official connectors and custom
 * MCP servers, previews and installs missing official connectors through the page's install dialog, edits custom MCP
 * servers, and imports the MCP servers of other coding tools through the Host's `connectors` Remote.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import remote from '@deepseek-ai/dsh-client-ui-connectors/remote'
import type { CustomServersOwnerProps } from './CustomServersSection.tsx'
import type { ConnectorsLocaleKey } from './locales.ts'
import { mountConnectors } from './mount.ts'

export { inject } from './mount.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Connectors section copy. */
    connectors: ConnectorsLocaleKey
  }
  interface SlotMap {
    /**
     * Detail renderer for custom MCP servers inside the Connectors section detail pane; this plugin registers the
     * custom MCP server editor there once the manager's Remote exists.
     */
    'connectors.custom': { kind: 'single'; scope: 'root'; owner: CustomServersOwnerProps }
  }
}

/**
 * Contribute the Connectors workspace section, its detail renderer, and its custom MCP servers and import support.
 * @param ctx - the browser plugin context.
 * @returns the disposer that withdraws the custom servers registrations before the generated Remote.
 */
export async function apply(ctx: ClientContext): Promise<() => Promise<void>> {
  return await mountConnectors(ctx, remote)
}
