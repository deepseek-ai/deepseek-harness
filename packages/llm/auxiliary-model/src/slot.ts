/**
 * Live preferences for one task. The Loader row id is auxiliary-model-<task>.
 * @module @deepseek-ai/dsh-auxiliary-model/slot
 */
import type { Context, Volatile } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-settings'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import z from '@deepseek-ai/schemastery'
import type {} from './index.ts'
import type { AuxiliaryTaskPreference } from './types.ts'
import { exact, reasoningEffort, SLOT_PREFIX } from './preference.ts'

export const name = 'auxiliary-model-slot'
export const inject = ['auxiliaryModel']

/** Omitted fields follow the declaring task's model and reasoning policy. */
export interface Config {
  /** Follow the shared or conversation model, or pin a provider and model. */
  model: Volatile<AuxiliaryTaskPreference['model']>
  /** Override the effort for this task only. */
  reasoningEffort: Volatile<string | undefined>
}

export const Config = z.object({
  model: z.union(['auxiliary', 'conversation', exact]).volatile(),
  reasoningEffort: reasoningEffort.volatile(),
})

/** Register this row's live preference for the lifetime of its Loader entry. */
export function apply(ctx: Context, config: Config): void {
  const id = ctx.fiber.entry?.options.id
  if (!id?.startsWith(SLOT_PREFIX) || id === SLOT_PREFIX) {
    throw new HarnessError('Use auxiliary-model-<task> as the model preference row id.', 'AUXILIARY_SLOT_ID_INVALID')
  }
  ctx.effect(() => ctx.auxiliaryModel.registerPreference(id.slice(SLOT_PREFIX.length), () => ({
    model: config.model.get(), reasoningEffort: config.reasoningEffort.get(),
  })))
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
}
