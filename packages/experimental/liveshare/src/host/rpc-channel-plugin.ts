/**
 * Plugin attribution for an owner-only Connection RPC channel.
 *
 * Connection labels each custom channel registration as a Cordis effect on the registering
 * plugin's fiber. Reading that diagnostic effect tree finds the owner without widening the
 * Connection API or granting any sharing authority.
 * @module @deepseek-ai/dsh-experimental-liveshare/src/host/rpc-channel-plugin
 */

import { Context, type EffectMeta } from '@deepseek-ai/cordis'

/**
 * Whether one effect tree contains a channel-registration label.
 * @param effects - Metadata of the effects registered on one fiber.
 * @param label - Exact Connection channel effect label.
 * @returns True when the label appears at any nesting depth.
 */
function hasChannelEffect(effects: readonly EffectMeta[], label: string): boolean {
  return effects.some(effect => effect.label === label || hasChannelEffect(effect.children, label))
}

/**
 * Read the plugin that registered one Connection RPC channel.
 * @param ctx - Host context whose registry holds every live plugin fiber.
 * @param channel - Absolute logical RPC channel such as `/timeline`.
 * @returns The single registering plugin's Cordis display name, or undefined when none is known.
 */
export function pluginNameOfChannel(ctx: Context, channel: string): string | undefined {
  const label = `client-connection: ${channel} rpc channel`
  const owners = new Set<string>()
  for (const runtime of ctx[Context.components].values()) {
    for (const fiber of runtime.fibers) {
      if (fiber.name !== 'root' && hasChannelEffect(fiber.getEffects(), label)) owners.add(fiber.name)
    }
  }
  if (owners.size !== 1) return undefined
  return [...owners][0]
}

/**
 * Bind one host context into a channel-to-plugin lookup callback.
 * @param ctx - Host context whose registry holds every live plugin fiber.
 * @returns Callback mapping an absolute RPC channel to its registering plugin name.
 */
export function channelPluginLookup(ctx: Context): (channel: string) => string | undefined {
  return channel => pluginNameOfChannel(ctx, channel)
}
