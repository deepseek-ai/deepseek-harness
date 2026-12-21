/**
 * Registers one route without replacing the adapter's providers dictionary. The last declaration in
 * composition order wins, counting the dictionary at the adapter row.
 * @see [Add a route from another composition layer](../README.md#add-a-route-from-another-composition-layer)
 * @module @deepseek-ai/dsh-llm-pi-ai/provider
 */
import type { Context } from '@deepseek-ai/cordis'

import type {} from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-settings'
import { ProviderConfig, resolveProfiles, rowProfile } from './config.ts'
import type { ProviderRowConfig } from './config.ts'
import type {} from './registry.ts'

export const name = 'llm-pi-ai-provider'
export const inject = ['piAiProviders']
export const Config = ProviderConfig

/** Register this row's provider route and keep it current with the row's config. */
export function apply(ctx: Context, config: ProviderRowConfig): void {
  // Outermost, so the candidate arrives parsed. A config that is written must be serviceable: the row starts
  // with catalog diagnostics that a stored file carries from an upgrade, and refuses them in an added or edited one.
  ctx.on('internal/config', (fiber, next) => {
    const candidate = next() as ProviderRowConfig
    if (fiber === ctx.fiber) resolveProfiles({ [candidate.provider]: structuredClone(rowProfile(candidate)) })
    return candidate
  }, { prepend: true })
  const registration = ctx.piAiProviders.register(config.provider, rowProfile(config))
  ctx.on('loader/volatile-update', () => { registration.replace(rowProfile(config)) })
  // The Models page shows this row's route, so settings generates no page of its own for the row.
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
}
