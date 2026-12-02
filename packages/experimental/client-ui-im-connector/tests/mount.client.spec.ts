/** The Remote contribution, dictionaries, the sidebar entry, its page, the notices and the bundle summary mount and leave together. */
import assert from 'node:assert/strict'
import { Context, Service } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { BotsPageInjected } from '../src/client/actions.ts'
import type { BundleSummaryInjected } from '../src/client/BundleSummary.tsx'
import { IM_BUNDLE, inject, mountImConnector, PANEL_ID } from '../src/client/mount.ts'
import { fakeRemote } from './fixtures.client.ts'

const contribution: TypertRemoteContribution = { package: '@deepseek-ai/dsh-client-ui-im-connector', descriptors: [] }

async function fixture(options: { failChoices?: boolean } = {}) {
  const ctx = new Context(), unmount = vi.fn(async () => {})
  const remote = fakeRemote()
  // Like the Gateway, mounting the contribution is what provides the namespace.
  const streams: { ended: (accepted: boolean) => Error }[] = []
  class TestRemote extends Service {
    constructor() { super(ctx, 'remote') }
    /** One generation over the opener, as the gateway's reconnecting stream yields it. */
    $stream<Item>(options: { open: (signal: AbortSignal) => AsyncIterable<Item>; ended: (accepted: boolean) => Error }) {
      streams.push(options)
      const lifetime = new AbortController()
      return {
        async* [Symbol.asyncIterator]() {
          for await (const value of options.open(lifetime.signal)) yield { value, accept: () => {} }
        },
        dispose: async () => { lifetime.abort() },
      }
    }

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
  ctx.provide('remote.models', {
    catalog: async () => options.failChoices === true ? failure : {
      ok: true, value: { default: { provider: 'p', model: 'm' }, routableProviders: ['p'], failures: [],
        groups: [{ id: 'p', name: 'Provider', models: [{ id: 'm', name: 'Model', description: 'x' }] }] },
    },
    initializeDefaultModel: async () => ({ ok: true, value: undefined }),
  } satisfies Context['remote']['models'])
  ctx.provide('locale', new LocaleRuntime(ctx))
  const selectPanel = vi.fn()
  ctx.provide('layout', { selectPanel } as never)
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({
    name: 'root', children: {
      'plugins.bundle.config': { kind: 'keyed', scope: 'root' }, 'main': { kind: 'keyed', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' }, 'shell.overlay': { kind: 'list', scope: 'root' },
    },
  } as never, () => null)
  return { ctx, unmount, remote, selectPanel, streams }
}

function pageFace(value: unknown): asserts value is BotsPageInjected {
  assert(typeof value === 'object' && value !== null && 'dispatchChoices' in value && 'hooks' in value)
}

function summaryFace(value: unknown): asserts value is BundleSummaryInjected {
  assert(typeof value === 'object' && value !== null && 'openPage' in value)
}

const SLOTS = ['plugins.bundle.config', 'main', 'sidebar.panellist', 'shell.overlay'] as const

it('registers the sidebar entry, its page, the notices and the bundle summary, follows the Host through one stream, and withdraws them before the Remote', async () => {
  const b = await fixture()
  try {
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountImConnector(ctx, contribution) })
    await fiber
    const [main] = b.ctx.slots.entries('main')
    expect(main?.options).toMatchObject({ key: PANEL_ID })
    expect(main?.locale).toBe('imConnector')
    const [panel] = b.ctx.slots.entries('sidebar.panellist')
    expect(panel?.options).toMatchObject({ id: PANEL_ID, order: 20 })
    const label = panel?.options.label
    expect(typeof label === 'function' ? label() : label).toBe('Bots')
    const [overlay] = b.ctx.slots.entries('shell.overlay')
    expect(overlay?.options).toMatchObject({ id: 'im-connector.toast' })
    const toast = overlay?.inject?.()
    assert(typeof toast === 'object' && toast !== null && 'dismiss' in toast && typeof toast.dismiss === 'function')
    const face = main!.inject!()
    pageFace(face)
    expect(await face.dispatchChoices()).toEqual({
      presets: [{ id: 'im', name: 'im' }, { id: 'named', name: 'Named' }],
      providers: [{ id: 'p', name: 'Provider', models: [{ id: 'm', name: 'Model' }] }],
    })
    const [config] = b.ctx.slots.entries('plugins.bundle.config')
    expect(config?.options).toMatchObject({ key: IM_BUNDLE })
    const summary = config!.inject!()
    summaryFace(summary)
    expect(summary.hooks.imBots).toBe(face.hooks.imBots)
    summary.openPage()
    expect(b.selectPanel).toHaveBeenCalledWith(PANEL_ID)
    // The page follows the Host through one `$stream` while it watches.
    const stop = face.watch()
    await vi.waitFor(() => { expect(b.remote.watch).toHaveBeenCalledOnce() })
    // A stream the Host ends is terminal: the page offers to follow again.
    expect(b.streams[0]?.ended(true).message).toBe('IM bots stream ended')
    stop()
    await fiber.dispose()
    for (const slot of SLOTS) expect(b.ctx.slots.entries(slot)).toHaveLength(0)
    expect(b.unmount).toHaveBeenCalledOnce()
  } finally { await b.ctx.fiber.dispose() }
})

it('leaves dispatcher choices as typed text when the Host cannot list them', async () => {
  const b = await fixture({ failChoices: true })
  try {
    const dispose = await mountImConnector(b.ctx, contribution)
    const face = b.ctx.slots.entries('main')[0]!.inject!()
    pageFace(face)
    expect(await face.dispatchChoices()).toEqual({ presets: undefined, providers: undefined })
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
  vi.doMock('@deepseek-ai/dsh-client-ui-im-connector/remote', () => ({ default: contribution }))
  try {
    const browser = await import('../src/client/index.ts')
    expect(browser.inject).toEqual(inject)
    const fiber = b.ctx.plugin({ inject: [...browser.inject], apply: browser.apply })
    await fiber
    for (const slot of SLOTS) expect(b.ctx.slots.entries(slot)).toHaveLength(1)
    await fiber.dispose()
    expect(b.unmount).toHaveBeenCalledOnce()
  } finally {
    await b.ctx.fiber.dispose()
    vi.doUnmock('@deepseek-ai/dsh-client-ui-im-connector/remote')
  }
})
