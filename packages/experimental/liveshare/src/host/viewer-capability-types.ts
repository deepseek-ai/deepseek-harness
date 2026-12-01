/**
 * The shareable endpoint catalog and the owner's per-plugin policies.
 *
 * The wire types live in `share-api-types`; this module gives the Host its names for them.
 * @module @deepseek-ai/dsh-experimental-liveshare/src/host/viewer-capability-types
 */

import type { ShareCapabilityGroup } from '../share-api-types.ts'

export type { ShareCapabilityGroup as ShareablePluginCatalog, ViewerPluginPolicy } from '../share-api-types.ts'

/** One plugin's offered endpoints without the dialog's display fields: what a decision and a selection check read. */
export type ShareableEndpointOffer = Pick<ShareCapabilityGroup, 'plugin' | 'endpoints'>
