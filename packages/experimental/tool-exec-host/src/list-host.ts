/** Read-only discovery of the local and registered hosts. @module */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { ExecHostAliases } from './aliases.ts'

/**
 * Create `list_host`, which reads the current host names without connecting to them or changing the selection.
 * @param aliases - names of the local and registered hosts.
 * @returns the tool definition.
 */
export function listHostTool(aliases: ExecHostAliases): ToolDefinition {
  return defineTool({
    name: 'list_host',
    description: 'List the configured hosts and their display names.',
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
    execute: () => Promise.resolve(aliases.list().map(({ alias, displayName }) => ({ host: alias, displayName }))),
  })
}
