/** Computer use tools for the mounting Agent preset. @module */
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-cua'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-system-prompt'

/** Cordis plugin name. */
export const name = 'tool-cua'
/** The native provider can start or stop independently of the preset. */
export const inject = ['tools', 'systemPrompt']

/** Tool exposed by this preset when native Computer use is available. */
export interface Config {
  /** Whether this preset accepts Computer use when the Host enables it. Defaults to true. */
  enabled: boolean
  /** Use `program` for cua_run_code or `raw` for cua, including tools.cua in PTC. */
  mode: 'program' | 'raw'
}

/** Use the standalone program unless the preset requests the raw tool. */
export const Config: Schema<Partial<Config>, Config> = Schema.object({
  enabled: Schema.boolean().default(true),
  mode: Schema.union(['program', 'raw']).default('program'),
})

/**
 * Mount the tool, guidance and optional skill together for this preset revision.
 * @param ctx - Preset scope owning the contributions.
 * @param config - Preset switch and requested form. A raw-only provider always supplies cua when enabled.
 */
export function apply(ctx: Context, config: Config): void {
  if (!config.enabled) return
  ctx.inject(['cuaTools'], (scope) => {
    scope.effect(() => scope.cuaTools.mount(scope, config.mode), 'tool-cua.mount')
  })
}
