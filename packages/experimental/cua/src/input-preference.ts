/** Profile preference for the native system-input option on the Computer Use detail page. */
import type { Context, Volatile } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import Schema from '@deepseek-ai/schemastery'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Applied ui-cua preference for the active native provider. */
    cuaInputPreference: { blocked: boolean; entry: Context['fiber']['entry'] }
  }
}

/** Settings owned by the ui-cua profile entry. */
export interface Config { blockSystemInput: Volatile<boolean> }
/** Expose the switch through the standard profile configuration form. */
export const Config = Schema.object({ blockSystemInput: Schema.boolean().default(true).volatile() })

/**
 * Reload dependent native tool registrations when the form changes the input policy.
 * @param ctx The ui-cua entry context.
 * @param config Validated profile settings.
 */
export function apply(ctx: Context, config: Config): void {
  const policy = ctx.plugin((scope: Context, blocked: boolean) => {
    scope.provide('cuaInputPreference', { blocked, entry: ctx.fiber.entry })
  }, config.blockSystemInput.get())
  ctx.on('loader/volatile-update', () => policy.update(config.blockSystemInput.get(), true))
}
