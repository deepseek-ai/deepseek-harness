/** Registration of the `cua` action row and its dictionaries. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { CuaActionRow, type CuaActionRowFace, type CuaHostView } from './ActionRow.tsx'
import type { CuaKeyPlatform } from './key-notation.ts'
import { de, en, es, fr, ja, NS, pt, ru, zh, type CuaActionLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Action labels of `cua` calls in the conversation. */
    cuaActions: CuaActionLocaleKey
  }
}

/** Operating system each native provider package controls. */
const PROVIDER_PLATFORMS: ReadonlyMap<string, CuaKeyPlatform> = new Map([
  ['@deepseek-ai/dsh-cua-macos', 'macos'],
  ['@deepseek-ai/dsh-cua-windows', 'windows'],
])

/**
 * Show every `cua` call, issued directly or by a `cua_run_code` program, as a
 * localized action row. The row writes keys in the notation of the enabled
 * native provider's operating system, read from the plugin inventory when that
 * Remote is available and again after a reconnection. Rows use plain key names
 * until a read answers; a failed read keeps the last answer. Every registration
 * leaves with the caller's plugin fiber.
 * @param ctx Browser plugin context providing `slots` and `locale`.
 */
export function registerCuaActionRows(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh, ja, es, fr, de, ru, pt }), 'cua-actions.dictionaries')
  const host = createSnapshotStore<CuaHostView>({ platform: null })
  ctx.inject(['remote.pluginInventory'], (scope) => {
    let current = true
    scope.effect(() => () => { current = false })
    const read = async (): Promise<void> => {
      const result = await scope.remote.pluginInventory.list()
      if (!current || !result.ok) return
      let platform: CuaKeyPlatform | null = null
      for (const entry of result.value.entries) {
        if (entry.enabled) platform = PROVIDER_PLATFORMS.get(entry.moduleName) ?? platform
      }
      host.update((state) => { state.platform = platform })
    }
    // An unanswered read keeps the last observation; rows then use it or plain key names.
    const refresh = (): void => { read().catch((_unanswered: unknown) => undefined) }
    scope.on('connection/reset', refresh)
    refresh()
  })
  const face: CuaActionRowFace = { hooks: { cuaHost: host } }
  ctx.slots.inject('tool.call.toolview', () => ctx.slots.register(
    { name: 'tool.call.toolview', key: 'cua', locale: NS, inject: () => face }, CuaActionRow,
  ))
}
