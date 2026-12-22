/** Host-only: find the plugin that registered a Connection RPC channel from Cordis effect metadata. */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ConnectionAuthentication, HostConnectionService } from '@deepseek-ai/dsh-client-connection'
import { channelPluginLookup, pluginNameOfChannel } from '../src/host/rpc-channel-plugin.ts'

const roots: Context[] = []
afterEach(async () => { for (const ctx of roots.splice(0)) await ctx.fiber.dispose() })

function hostContext(): Context {
  const ctx = new Context()
  roots.push(ctx)
  new ConnectionAuthentication(ctx)
  new HostConnectionService(ctx, [])
  ctx.provide('webServer', { register() { return () => {} } } as never)
  return ctx
}

describe('RPC channel plugin attribution', () => {
  it('reads the plugin name from a real Connection channel registration effect', async () => {
    const ctx = hostContext()
    let remove!: () => Promise<void>
    const owner = ctx.plugin({
      name: 'timeline',
      inject: ['connection', 'webServer'],
      apply(scope: Context) {
        remove = scope.connection.rpc.handle('/timeline', async () => ({ ok: true, value: null }))
      },
    })
    await owner.await()
    const lookup = channelPluginLookup(ctx)
    expect(lookup('/timeline')).toBe('timeline')
    expect(pluginNameOfChannel(ctx, '/missing')).toBeUndefined()
    await ctx.plugin({
      apply(scope: Context) {
        scope.effect(() => () => {}, 'client-connection: /root-channel rpc channel')
      },
    }).await()
    expect(pluginNameOfChannel(ctx, '/root-channel')).toBeUndefined()
    await remove()
    expect(pluginNameOfChannel(ctx, '/timeline')).toBeUndefined()
  })

  it('finds a channel effect nested under an outer plugin effect', async () => {
    const ctx = hostContext()
    const owner = ctx.plugin({
      name: 'nested-owner',
      apply(scope: Context) {
        scope.effect(() => scope.effect(() => () => {}, 'client-connection: /nested rpc channel'), 'outer effect')
      },
    })
    await owner.await()
    expect(pluginNameOfChannel(ctx, '/nested')).toBe('nested-owner')
  })

  it('leaves an ambiguous channel owner unnamed', async () => {
    const ctx = hostContext()
    for (const name of ['first', 'second']) {
      await ctx.plugin({
        name,
        apply(scope: Context) {
          scope.effect(() => () => {}, 'client-connection: /shared rpc channel')
        },
      }).await()
    }
    expect(pluginNameOfChannel(ctx, '/shared')).toBeUndefined()
  })
})
