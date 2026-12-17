/** The browser half registers every contribution on existing extension points and withdraws them with its fiber. */
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createPermissionModeRegistry, resolveModePresentation } from '@deepseek-ai/dsh-client-ui-permission-presets/src/client/registry.ts'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { expect, it } from 'vitest'
import { apply, inject } from '../src/client/index.ts'
import type { AutoConfirmationInjected } from '../src/client/AutoConfirmation.tsx'
import type { AutoReviewSettings, ReviewSettingsInjected } from '../src/client/ReviewSettings.tsx'
import type { ReviewBadgeInjected } from '../src/client/ReviewBadge.tsx'

const PACKAGE = '@deepseek-ai/dsh-experimental-auto-review'

/** Narrow an injected face after checking the members the test calls. */
function assertFace<T extends object>(value: object, members: readonly (keyof T & string)[]): asserts value is T {
  for (const member of members) expect(member in value).toBe(true)
}

async function fixture() {
  const ctx = new Context()
  const form = stubConfigForm<AutoReviewSettings>()
  let release: (() => void) | undefined
  ctx.provide('configForms', {
    get: (entry: string) => {
      expect(entry).toBe('auto-review')
      return form.scope
    },
    whileServed: (namespaces: readonly string[], register: () => () => void) => {
      expect(namespaces).toEqual(['auto-review'])
      release = register()
      return () => { release?.() }
    },
  } as never)
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('en')
  ctx.provide('locale', locale)
  const permissionModes = createPermissionModeRegistry()
  ctx.provide('permissionModes', permissionModes)
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({ name: 'root', children: {
    'tool.call.annotation': { kind: 'list', scope: 'session', inline: true },
    'plugins.bundle.config': { kind: 'keyed', scope: 'root' },
    'permission.confirmation.content': { kind: 'keyed', scope: 'root' },
  } } as never, () => null)
  /** Auto as the pickers present it over the Host catalog option. */
  const autoMode = () => resolveModePresentation(
    permissionModes.store.getSnapshot(),
    { value: 'auto', name: 'auto', requiresConfirmation: true },
  )
  return { ctx, handlers, locale, modelCatalog, form, permissionModes, autoMode }
}

it('registers the tool mark, mode presentation, confirmation content, and settings, then withdraws them', async () => {
  const f = await fixture()
  try {
    const fiber = f.ctx.use({ inject: [...inject], apply })
    await fiber
    const badgeEntry = f.ctx.slots.entries('tool.call.annotation')[0]!
    const badge = badgeEntry.inject!()
    assertFace<ReviewBadgeInjected>(badge, ['reviewedCall'])
    expect(badge.reviewedCall(undefined, 'c1')).toBeUndefined()

    const enMode = f.autoMode()
    expect(enMode).toMatchObject({
      label: 'Auto',
      badge: 'EXP',
      confirmation: {
        title: 'Enable Auto permission (experimental)?',
        confirmLabel: 'Enable Auto',
      },
    })
    expect(enMode.icons?.menu).toBeDefined()
    expect(enMode.icons?.trigger).toBeDefined()
    f.locale.setLocale('zh')
    expect(f.autoMode()).toMatchObject({
      label: '自动',
      badge: 'EXP',
      confirmation: {
        title: '确认启用自动权限（实验）？',
        confirmLabel: '启用自动模式',
      },
    })

    const settingsEntry = f.ctx.slots.entries('plugins.bundle.config')[0]!
    expect(settingsEntry.options.key).toBe(PACKAGE)
    const settings = settingsEntry.inject!()
    assertFace<ReviewSettingsInjected>(settings, ['save', 'hooks'])
    expect(await settings.save(false)).toBe(true)
    expect(f.form.set).toHaveBeenCalledWith('safeCalls', false)
    f.form.set.mockRejectedValueOnce(new Error('transport closed'))
    expect(await settings.save(true)).toBe(false)

    await fiber.dispose()
    expect(f.permissionModes.store.getSnapshot().has('auto')).toBe(false)
    for (const name of ['tool.call.annotation', 'plugins.bundle.config', 'permission.confirmation.content'] as const) {
      expect(f.ctx.slots.entries(name)).toHaveLength(0)
    }
  } finally { await f.ctx.fiber.dispose() }
})

it('gives the Auto confirmation the row settings and catalog, and opens its settings while the Plugins page is reachable', async () => {
  const f = await fixture()
  try {
    await f.ctx.plugin({ inject: [...inject], apply })
    const entry = f.ctx.slots.entries('permission.confirmation.content')[0]!
    expect(entry.options.key).toBe('auto')
    const content = entry.inject!()
    assertFace<AutoConfirmationInjected>(content, ['hooks', 'openSettings'])

    f.form.publish({ status: 'ready', value: { safeCalls: true, model: { provider: 'p', model: 'flash' } } })
    expect(content.hooks.settings.getSnapshot().value?.model).toEqual({ provider: 'p', model: 'flash' })
    // The catalog loads only once something observes it.
    expect(f.modelCatalog).not.toHaveBeenCalled()
    const off = content.hooks.catalog.subscribe(() => {})
    await vi.waitFor(() => { expect(content.hooks.catalog.getSnapshot().value).toEqual(CATALOG) })
    off()

    expect(content.hooks.settingsNavigation.getSnapshot()).toBe(false)
    expect(() => { content.openSettings() }).not.toThrow()
    const openBundle = vi.fn()
    const navigation = f.ctx.plugin({ apply: (ctx: Context) => { ctx.provide('pluginNavigation', { openBundle } as never) } })
    await navigation
    await vi.waitFor(() => { expect(content.hooks.settingsNavigation.getSnapshot()).toBe(true) })
    content.openSettings()
    expect(openBundle).toHaveBeenCalledWith(PACKAGE)
    await navigation.dispose()
    expect(content.hooks.settingsNavigation.getSnapshot()).toBe(false)
  } finally { await f.ctx.fiber.dispose() }
})
