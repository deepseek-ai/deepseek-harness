/** Read-only discovery of the hosts the calling Session may use. @module */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { ExecHostAliases } from './aliases.ts'
import type { AllowedOf } from './style.ts'

/** Name of the tool that lists the hosts of the calling Session. */
export const LIST_HOST_NAME = 'list_host'

/**
 * Create `list_host`, which reads the names of the hosts the calling Session may use, without connecting to them
 * or changing the selection.
 * @param aliases - names of the local and registered hosts.
 * @param allowed - the machines a call may run on.
 * @returns the tool definition.
 */
export function listHostTool(aliases: ExecHostAliases, allowed: AllowedOf): ToolDefinition {
  return defineTool({
    name: LIST_HOST_NAME,
    description: 'List the hosts your tool calls can run on and their display names.',
    host: 'independent',
    isConcurrencySafe: () => true,
    parameters: {},
    output: {
      schema: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            host: { type: 'string', required: true },
            displayName: { type: 'string', required: true },
          },
        },
      },
      render: (_args, hosts) => [{
        type: 'text',
        text: ['Available hosts:', ...hosts.map(({ host, displayName }) => `${JSON.stringify(host)} (${JSON.stringify(displayName)})`)].join('\n'),
      }],
    },
    execute: (_args, exec) => Promise.resolve(aliases.list(allowed(exec)).map(({ alias, displayName }) => ({ host: alias, displayName }))),
  })
}
