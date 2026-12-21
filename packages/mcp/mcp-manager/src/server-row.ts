/**
 * Registers one MCP server for this Loader row's lifetime. Disable the row to withdraw its tools. A name
 * collision leaves the original server running and fails only the conflicting row.
 * @see [Declaring a server as its own row](../README.md#declaring-a-server-as-its-own-row)
 * @module @deepseek-ai/dsh-mcp-manager/server
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { ServerEntrySchema } from './entry.ts'
import type { McpManagedServerEntry, McpServerRegistration } from './entry.ts'
// Side-effect type import: declares `ctx.mcpManager`.
import type {} from './index.ts'

export const name = 'mcp-manager-server'

export const inject = ['mcpManager']

/** One managed server and the name it registers under; the row's own `disabled` field replaces an entry's `enabled`. */
export interface Config extends Omit<McpManagedServerEntry, 'enabled'> {
  /** Server name and tool namespace, unique among the manager's servers. */
  serverName: string
}

/**
 * The fields of a row: `serverName` beside the fields of one `servers` entry. `enabled` accepts no value: a
 * registration is enabled while it exists, so an `enabled: false` copied from a `servers` entry would start the server.
 */
const rowFields: Record<string, z> = {
  serverName: z.string().required(),
  ...ServerEntrySchema.dict,
  enabled: z.never().description('Not accepted on a server row. Switch the server off with the row\'s "disabled" field.'),
}

/** Schema for {@link Config}. */
export const Config = z.object(rowFields) as z<McpServerRegistration & Pick<Config, 'serverName'>, Config>

/**
 * Register this row's server with the manager for the row's lifetime.
 * @param ctx - the row's plugin context; its disposal removes the server.
 * @param config - the row's resolved config.
 * @throws when the manager refuses the registration.
 */
export function apply(ctx: Context, config: Config): void {
  const { serverName, ...entry } = config
  ctx.mcpManager.register(serverName, entry)
}
