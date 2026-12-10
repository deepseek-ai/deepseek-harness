/** Shared Host directory and authenticated Gateway presence for device plugin tests. */
import { Context } from '@deepseek-ai/cordis'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import type { PeerScope, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { onTestFinished } from 'vitest'
import DeviceHub from '../src/index.ts'
import { newDeviceId } from '../src/identity.ts'

/** Mount an isolated directory and release it when the test finishes. */
export async function fixture(maxDevices = 5, browserProfileRecognition = true) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(Connection).await()
  const fiber = ctx.plugin(DeviceHub, { maxDevices, browserProfileRecognition, pollIntervalMs: 500 })
  await fiber.await()
  const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const device = { id: newDeviceId(), kind: 'desktop', secure: true } as const
  return { ctx, hub: ctx.deviceHub, fiber, peer, device }
}

/** Directory receiver bound to an authenticated invocation. */
export function caller(ctx: Context, peer: PeerScope, method: string, signal = peer.signal): DeviceHub {
  const invocation: RemoteInvocation = {
    service: 'deviceHub', request: { namespace: 'deviceHub', method, args: {} }, peer, signal,
    uplink() { throw new Error('Device Hub has no uplink') },
  }
  return ctx.extend({ invocation }).deviceHub
}

/** Open gateway presence through its authenticated invocation. */
export function gateway(ctx: Context, peer: PeerScope, signal = peer.signal) {
  return caller(ctx, peer, 'presence', signal).presence(signal)[Symbol.asyncIterator]()
}

/** Report the default browser recognizer's evidence separately from presence. */
export function reportProfile(ctx: Context, peer: PeerScope, key: string): Promise<void> {
  return caller(ctx, peer, 'reportRecognition', peer.signal).reportRecognition('browser-profile', key, peer.signal)
}
