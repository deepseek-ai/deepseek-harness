/** Experimental Developer tools tab that inspects the live Slot composition. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-experimental-inspector/client'
import { en, ja, es, fr, de, ru, pt, NS, zh } from './locales.ts'
import { createSlotTreeSource } from './sources.ts'
import { SlotInspectorView } from './SlotInspector.tsx'

/** Required Client services: the slot registry and localized copy. */
export const inject = ['slots', 'locale']

/**
 * Register the Slots tab body and its dictionary.
 * @param ctx - Client plugin context owning dictionaries and registrations.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, ja, es, fr, de, ru, pt, zh }), 'slot-inspector: dictionaries')
  const t = ctx.locale.bind(NS)
  const tree = createSlotTreeSource(ctx)
  ctx.slots.inject('devtools.bottom.tab', () => ctx.slots.register({
    name: 'devtools.bottom.tab',
    id: 'slots',
    label: () => t('tab.title'),
    locale: NS,
    inject: () => ({ hooks: { tree } }),
  }, SlotInspectorView))
}
