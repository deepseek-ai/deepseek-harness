/**
 * Auto mode browser plugin tests: verifies that `@deepseek-ai/dsh-experimental-auto-review/client`
 * registers its dictionaries and `auto` presentation into `ctx.permissionModes` and withdraws
 * them cleanly on fiber disposal.
 */
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished } from 'vitest'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createPermissionModeRegistry } from '@deepseek-ai/dsh-client-ui-permission-presets/client'
import { apply, inject } from '../src/client/index.ts'

describe('auto-review client plugin', () => {
  it('registers localized Auto mode presentation into permissionModes and cleans up on dispose', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const locale = new LocaleRuntime(ctx)
    locale.setLocale('en')
    ctx.provide('locale', locale)
    const registry = createPermissionModeRegistry()
    ctx.provide('permissionModes', registry)

    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()

    const enMode = registry.resolve('auto')
    expect(enMode).toMatchObject({
      label: 'Auto review',
      badge: 'EXP',
      confirmation: {
        title: 'Enable Auto review (experimental)?',
        confirmLabel: 'Enable Auto review',
      },
    })
    expect(enMode?.icons?.menu).toBeDefined()
    expect(enMode?.icons?.trigger).toBeDefined()

    locale.setLocale('zh')
    expect(registry.resolve('auto')).toMatchObject({
      label: '自动审查',
      badge: 'EXP',
      confirmation: {
        title: '确认启用自动审查（实验）？',
        confirmLabel: '启用自动审查',
      },
    })

    await fiber.dispose()
    expect(registry.resolve('auto')).toBeUndefined()
  })
})
