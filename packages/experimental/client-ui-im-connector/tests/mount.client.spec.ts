/** The Remote contribution, dictionaries and the bundle page mount and leave together, and the page reads dispatcher choices. */
import assert from 'node:assert/strict'
import { Context, Service } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { BotsPageInjected } from '../src/client/BotsPage.tsx'
import { IM_BUNDLE, inject, mountImConnector } from '../src/client/mount.ts'
import { fakeRemote } from './fixtures.client.ts'

const contribution: TypertRemoteContribution = { package: '@deepseek-ai/dsh-experimental-client-ui-im-connector', descriptors: [] }

async function fixture(options: { failChoices?: boolean } = {}) {
  const ctx = new Context(), unmount = vi.fn(async () => {})
  const remote = fakeRemote()
  // Like the Gateway, mounting the contribution is what provides the namespace.
  class TestRemote extends Service {
    constructor() { super(ctx, 'remote') }
    async $mount(value: TypertRemoteContribution) {
      expect(value).toBe(contribution)
      const withdraw = ctx.provide('remote.imConnector', remote.face as never)
      return async () => { withdraw(); await unmount() }
    }
  }
  new TestRemote()
  const failure = { ok: false as const, error: new RemoteError('imConnector/unavailable', 'absent', {}) }
  ctx.provide('remote.agentPresets', {
    list: async () => options.failChoices === true ? failure : {
      ok: true, value: { presets: [{ id: 'im', isDefault: false }, { id: 'named', isDefault: true, name: 'Named' }, { id: 'bad', isDefault: false, broken: 'x' }] },
    },
  } as never)
  ctx.provide('remote.session', {
    modelCatalog: async () => options.failChoices === true ? failure : {
      ok: true, value: { default: { provider: 'p', model: 'm' }, routableProviders: ['p'], failures: [],
        groups: [{ id: 'p', name: 'Provider', models: [{ id: 'm', name: 'Model', description: 'x' }] }] },
    },
  } as never)
  ctx.provide('locale', new LocaleRuntime(ctx))
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({ name: 'root', children: { 'plugins.bundle.config': { kind: 'keyed', scope: 'root' } } } as never, () => null)
  return { ctx, unmount, remote }
}

function pageFace(value: unknown): asserts value is BotsPageInjected {
  assert(typeof value === 'object' && value !== null && 'model' in value && 'hooks' in value)
}

it('registers the bot page under the IM bundle, refreshes on reconnect, and withdraws the page before the Remote', async () => {
  const b = await fixture()
  try {
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountImConnector(ctx, contribution) })
    await fiber
    const [entry] = b.ctx.slots.entries('plugins.bundle.config')
    expect(entry?.options).toMatchObject({ key: IM_BUNDLE })
    expect(entry?.locale).toBe('imConnector')
    const face = entry!.inject!()
    pageFace(face)
    expect(face.hooks.imBots).toBe(face.model.store)
    expect(await face.model.dispatchChoices()).toEqual({
      presets: [{ id: 'im', name: 'im' }, { id: 'named', name: 'Named' }],
      providers: [{ id: 'p', name: 'Provider', models: [{ id: 'm', name: 'Model' }] }],
    })
    b.ctx.emit('connection/reset')
    await vi.waitFor(() => { expect(b.remote.snapshot).toHaveBeenCalledOnce() })
    await fiber.dispose()
    expect(b.ctx.slots.entries('plugins.bundle.config')).toHaveLength(0)
    expect(b.unmount).toHaveBeenCalledOnce()
  } finally { await b.ctx.fiber.dispose() }
})

it('leaves dispatcher choices as typed text when the Host cannot list them', async () => {
  const b = await fixture({ failChoices: true })
  try {
    const dispose = await mountImConnector(b.ctx, contribution)
    const face = b.ctx.slots.entries('plugins.bundle.config')[0]!.inject!()
    pageFace(face)
    expect(await face.model.dispatchChoices()).toEqual({ presets: undefined, providers: undefined })
    await dispose()
    expect(b.unmount).toHaveBeenCalledOnce()
  } finally { await b.ctx.fiber.dispose() }
})

it('rolls back the Remote when the page cannot register', async () => {
  const b = await fixture()
  vi.spyOn(b.ctx.slots, 'inject').mockImplementationOnce(() => { throw new Error('registration failed') })
  try {
    await expect(mountImConnector(b.ctx, contribution)).rejects.toThrow()
    expect(b.unmount).toHaveBeenCalledOnce()
  } finally { await b.ctx.fiber.dispose() }
})

it('loads the browser entry through its generated Remote contribution', async () => {
  const b = await fixture()
  vi.doMock('@deepseek-ai/dsh-experimental-client-ui-im-connector/remote', () => ({ default: contribution }))
  try {
    const browser = await import('../src/client/index.ts')
    expect(browser.inject).toEqual(inject)
    const fiber = b.ctx.plugin({ inject: [...browser.inject], apply: browser.apply })
    await fiber
    expect(b.ctx.slots.entries('plugins.bundle.config')).toHaveLength(1)
    await fiber.dispose()
    expect(b.unmount).toHaveBeenCalledOnce()
  } finally {
    await b.ctx.fiber.dispose()
    vi.doUnmock('@deepseek-ai/dsh-experimental-client-ui-im-connector/remote')
  }
})
