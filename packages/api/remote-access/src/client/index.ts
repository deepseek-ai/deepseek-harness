/**
 * Follows the calling Peer's access snapshot. Missing or failed streams deny access for non-owners. Client
 * decisions control presentation only and the Host checks each call.
 * @see [Client face](../../README.md#client-face)
 * @module @deepseek-ai/dsh-api-remote-access/client
 */

import type { Context } from '@deepseek-ai/cordis'
import remoteAccessRemote from '@deepseek-ai/dsh-api-remote-access/remote'
import { REMOTE_ACCESS_SNAPSHOT_KEY } from '../snapshot.ts'
import { mountAccess } from './mount.ts'
import { parseInjectedBaseline } from './state.ts'

export type {
  RemoteAccessAction, RemoteAccessEndpoint, RemoteAccessFrame, RemoteAccessGrant, RemoteAccessResource, TypertResourceKind,
} from '../types.ts'
export type { AccessEffect, ClientRemoteAccess, RemoteEndpoint } from './mount.ts'

/** Required Client services: the Remote mount face and the Slot registry. */
export const inject = ['remote', 'slots']

/**
 * Mount the generated `remoteAccess` namespace and publish the access Hooks.
 * @param ctx - Client root Context.
 * @returns disposer that withdraws the namespace after the stream stops.
 */
export function apply(ctx: Context): Promise<() => Promise<void>> {
  return mountAccess(ctx, remoteAccessRemote, parseInjectedBaseline(Reflect.get(globalThis, REMOTE_ACCESS_SNAPSHOT_KEY)))
}
