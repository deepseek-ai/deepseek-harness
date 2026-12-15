/** The browser half registers every contribution on existing extension points and withdraws them with its fiber. */
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createPermissionModeRegistry } from '@deepseek-ai/dsh-client-ui-permission-presets/client'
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
  return { ctx, handlers, locale, modelCatalog, form, permissionModes }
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

    const enMode = f.permissionModes.resolve('auto')
    expect(enMode).toMatchObject({
      label: 'Auto',
      badge: 'EXP',
      confirmation: {
        title: 'Enable Auto permission (experimental)?',
        confirmLabel: 'Enable Auto',
      },
    })
    expect(enMode?.icons?.menu).toBeDefined()
    expect(enMode?.icons?.trigger).toBeDefined()
    f.locale.setLocale('zh')
    expect(f.permissionModes.resolve('auto')).toMatchObject({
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
    expect(f.permissionModes.resolve('auto')).toBeUndefined()
    for (const name of ['tool.call.annotation', 'plugins.bundle.config', 'permission.confirmation.content'] as const) {
      expect(f.ctx.slots.entries(name)).toHaveLength(0)
    }
  } finally { await f.ctx.fiber.dispose() }
})

it('shows the configured review model in the Auto confirmation and opens its settings while the Plugins page is reachable', async () => {
  const f = await fixture()
  try {
    await f.ctx.plugin({ inject: [...inject], apply })
    const entry = f.ctx.slots.entries('permission.confirmation.content')[0]!
    expect(entry.options.key).toBe('auto')
    const content = entry.inject!()
    assertFace<AutoConfirmationInjected>(content, ['hooks', 'openSettings'])

    expect(content.hooks.reviewModel.getSnapshot()).toBeUndefined()
    f.form.publish({ status: 'ready', value: { safeCalls: true } })
    expect(content.hooks.reviewModel.getSnapshot()).toBeNull()
    f.form.publish({ value: { safeCalls: true, model: { provider: 'p', model: 'flash' } } })
    expect(content.hooks.reviewModel.getSnapshot()).toBe('flash')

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
