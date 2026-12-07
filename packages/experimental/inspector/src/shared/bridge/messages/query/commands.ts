/** Closed non-CDP Inspector query and result model. */

import type { CordisRuntimeTree } from '../../../cordis/model.ts'
import type { StallProfileSummary } from '../../../stalls.ts'

/** Read the latest committed Cordis runtime tree. */
export interface CordisTreeGetQuery {
  readonly op: 'cordis-tree/get'
}

/** List metadata for retained Host stall captures. */
export interface StallProfilesListQuery {
  readonly op: 'stall-profiles/list'
}

/** Query operations accepted by the Inspector Worker. */
export type InspectorQuery = CordisTreeGetQuery | StallProfilesListQuery

/** Result of reading the latest committed Cordis runtime tree. */
export interface CordisTreeGetResult {
  readonly op: 'cordis-tree/get'
  readonly tree: CordisRuntimeTree
}

/** Metadata-only result for retained Host stalls. */
export interface StallProfilesListResult {
  readonly op: 'stall-profiles/list'
  readonly profiles: readonly StallProfileSummary[]
}

/** Results correlated to {@link InspectorQuery} by `op`. */
export type InspectorQueryResult = CordisTreeGetResult | StallProfilesListResult

/** Result member corresponding to one query member. */
export type InspectorQueryResultFor<Query extends InspectorQuery> = Extract<InspectorQueryResult, { op: Query['op'] }>

/** Stable Worker-side query failure. */
export interface InspectorQueryError {
  readonly code: 'invalid-request' | 'stale-source' | 'result-too-large' | 'internal-error'
  readonly message: string
}

/** Host/Client interface implemented by the shared correlated-query owner. */
export interface InspectorQueryRequester {
  /**
   * Execute one query against the current connected source generation.
   * @param query - Closed typed query command.
   * @returns The result with the same operation discriminant.
   * @throws When transport or Worker processing cannot settle the request successfully.
   */
  request<Query extends InspectorQuery>(query: Query): Promise<InspectorQueryResultFor<Query>>
}
