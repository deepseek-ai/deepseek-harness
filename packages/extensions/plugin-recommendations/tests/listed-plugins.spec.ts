import { describe, expect, it } from 'vitest'
import { DESKTOP_ONLY_BUNDLES, OFFICIAL_CONNECTOR_CATALOG } from '@deepseek-ai/dsh-official-bundles'
import type { BundleInfo } from '@deepseek-ai/dsh-plugin-manager/types'
import { ACTION, bundle, cardId, fixture } from './fixture.ts'

const connectors = new Set(OFFICIAL_CONNECTOR_CATALOG.map(entry => entry.packageName))
const unavailable = { status: 'refused', reason: 'unavailable' }

/** The catalog's shipped plugins and one plugin's card, on a Host whose profile is `profile` and whose listing holds only `listed`. */
async function offer(listed: BundleInfo, profile?: string) {
  const f = await fixture(profile)
  f.manager.listBundles.mockResolvedValue([listed])
  f.propose(undefined, { title: 'Search', brief: 'Search your conversation history.', details: { name: listed.name } })
  const skill = await f.ctx.skills.get('official-plugins')
  const entries = JSON.parse(skill!.content.split('## Official plugins\n\n')[1]!) as { name: string; enabled: boolean }[]
  return {
    ...f,
    catalog: entries.filter(entry => !connectors.has(entry.name)).map(({ name, enabled }) => ({ name, enabled })),
    describe: () => f.ctx.pluginRecommendations.describe(f.agent, cardId),
    enable: () => f.ctx.actionCards.act(f.agent, cardId, 'enable'),
  }
}

describe('a plugin that Plugins does not list by default', () => {
  const unlisted: BundleInfo = { ...bundle, listedByDefault: false }

  it('is in neither the catalog nor a card, which cannot enable it, while the profile lacks it', async () => {
    const f = await offer(unlisted)
    expect(f.catalog).toEqual([])
    expect(await f.describe()).toEqual(unavailable)
    expect(await f.enable()).toEqual(unavailable)
    expect(f.manager.setBundleEnabled).not.toHaveBeenCalled()
  })

  it('stays in the catalog once the profile selects it, so the model can still explain it', async () => {
    const f = await offer({ ...unlisted, enabled: true })
    expect(f.catalog).toEqual([{ name: bundle.name, enabled: true }])
    expect(await f.describe()).toMatchObject({ status: 'available', enabled: true })
    expect(await f.enable()).toEqual({ status: 'settled', decision: { cardId, action: ACTION, phase: 'already-enabled' } })
  })

  it('can be enabled again while the profile has it installed', async () => {
    const f = await offer({ ...unlisted, installed: true })
    expect(f.catalog).toEqual([{ name: bundle.name, enabled: false }])
    expect(await f.describe()).toMatchObject({ status: 'available', enabled: false })
    expect(await f.enable()).toEqual({ status: 'settled', decision: { cardId, action: ACTION, phase: 'enabled' } })
  })
})

describe.each([...DESKTOP_ONLY_BUNDLES])('%s, which Plugins lists only in the Desktop app', (name) => {
  it('is offered by a Host that runs in the Desktop app', async () => {
    const f = await offer({ ...bundle, name }, 'desktop')
    expect(f.catalog).toEqual([{ name, enabled: false }])
    expect(await f.describe()).toMatchObject({ status: 'available', enabled: false })
    expect(await f.enable()).toEqual({ status: 'settled', decision: { cardId, action: ACTION, phase: 'enabled' } })
  })

  it.each([false, true])('is not offered by another Host (enabled=%s)', async (enabled) => {
    const f = await offer({ ...bundle, name, enabled })
    expect(f.catalog).toEqual([])
    expect(await f.describe()).toEqual(unavailable)
    expect(await f.enable()).toEqual(unavailable)
    expect(f.manager.setBundleEnabled).not.toHaveBeenCalled()
  })
})
