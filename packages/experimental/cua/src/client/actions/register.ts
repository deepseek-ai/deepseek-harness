/** Registration of the `cua` action row and its dictionaries. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import { CuaActionRow } from './ActionRow.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh, type CuaActionLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Action labels of `cua` calls in the conversation. */
    cuaActions: CuaActionLocaleKey
  }
}

/**
 * Show every `cua` call, issued directly or by a `cua_run_code` program, as a
 * localized action row. Both registrations leave with the caller's plugin fiber.
 * @param ctx Browser plugin context providing `slots` and `locale`.
 */
export function registerCuaActionRows(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh, ja, es, fr, de, ru, pt }), 'cua-actions.dictionaries')
  ctx.slots.inject('tool.call.toolview', () => ctx.slots.register(
    { name: 'tool.call.toolview', key: 'cua', locale: NS }, CuaActionRow,
  ))
}
