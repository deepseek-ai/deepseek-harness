/** The browser half registers every contribution on existing extension points and withdraws them with its fiber. */
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { expect, it } from 'vitest'
import { apply, inject } from '../src/client/index.ts'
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
  ctx.provide('locale', new LocaleRuntime(ctx))
  await ctx.use(SlotRegistry)
  ctx.slots.register({ name: 'root', children: {
    'tool.call.annotation': { kind: 'list', scope: 'session', inline: true },
    'plugins.bundle.config': { kind: 'keyed', scope: 'root' },
  } } as never, () => null)
  return { ctx, form }
}

it('registers the tool mark and settings, then withdraws them', async () => {
  const f = await fixture()
  try {
    const fiber = f.ctx.use({ inject: [...inject], apply })
    await fiber
    const badgeEntry = f.ctx.slots.entries('tool.call.annotation')[0]!
    const badge = badgeEntry.inject!()
    assertFace<ReviewBadgeInjected>(badge, ['reviewedCall'])
    expect(badge.reviewedCall(undefined, 'c1')).toBeUndefined()

    const settingsEntry = f.ctx.slots.entries('plugins.bundle.config')[0]!
    expect(settingsEntry.options.key).toBe(PACKAGE)
    const settings = settingsEntry.inject!()
    assertFace<ReviewSettingsInjected>(settings, ['save', 'hooks'])
    expect(await settings.save(false)).toBe(true)
    expect(f.form.set).toHaveBeenCalledWith('safeCalls', false)
    f.form.set.mockRejectedValueOnce(new Error('transport closed'))
    expect(await settings.save(true)).toBe(false)

    await fiber.dispose()
    for (const name of ['tool.call.annotation', 'plugins.bundle.config'] as const) {
      expect(f.ctx.slots.entries(name)).toHaveLength(0)
    }
  } finally { await f.ctx.fiber.dispose() }
})
