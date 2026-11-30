/** Profile-owned system input preference shared by the bundled native providers. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import Schema from '@deepseek-ai/schemastery'
import { CuaConfigFields } from './config.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Effective profile preference and the Loader entry that persists it. */
    cuaInputPreference: { blocked: boolean; entry: Context['fiber']['entry'] }
  }
}

/** Plugin name shared by the platform-specific preference entries. */
export const name = 'cua-input-preference'

/** The preference has no service dependencies. */
export const inject = []

/** System input requests are off until the user enables them. */
export interface Config { blockSystemInput: boolean }
/** Validate the profile's explicit system input policy. */
export const Config = Schema.object({ blockSystemInput: CuaConfigFields.blockSystemInput })

/**
 * Provide the preference independently of the platform helper configuration.
 * @param ctx Preference plugin context.
 * @param config Applied profile preference.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.provide('cuaInputPreference', { blocked: config.blockSystemInput, entry: ctx.fiber.entry })
}
