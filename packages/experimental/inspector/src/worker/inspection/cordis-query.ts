/** Inspector query execution independent of its source carrier. */

import type { CordisRuntimeTreeReader } from '../../shared/cordis/reader.ts'
import type { InspectorQuery, InspectorQueryResult } from '../../shared/bridge/messages/query/commands.ts'
import type { StallProfileSummary } from '../../shared/stalls.ts'

/**
 * Execute one closed Inspector query against the shared semantic reader.
 * @param reader - Latest committed Cordis tree reader.
 * @param query - Validated query command.
 * @param readStalls - Retained captures, oldest first.
 * @returns The result corresponding to the query operation, excluding CPU profile data.
 */
export async function executeInspectorQuery(
  reader: CordisRuntimeTreeReader,
  query: InspectorQuery,
  readStalls: () => readonly StallProfileSummary[],
): Promise<InspectorQueryResult> {
  switch (query.op) {
    case 'cordis-tree/get':
      return { op: query.op, tree: await reader.getTree() }
    case 'stall-profiles/list':
      return {
        op: query.op,
        profiles: readStalls().map(({ id, capturedAt, durationMs }) => ({ id, capturedAt, durationMs })),
      }
    default: {
      const unsupported: never = query
      throw /* plain-error: The query union is exhaustive. */ new Error(`Unsupported Inspector query: ${String(unsupported)}`)
    }
  }
}
