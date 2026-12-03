/** Plugin removal releases every contribution and the `sidechat` Remote, and the `/side` command runs the control. */
import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { ResourceProvider } from '@deepseek-ai/dsh-client-resources/client'
import { RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import type { CommandContribution } from '@deepseek-ai/dsh-client-ui-commands/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { inject, mountSidechat } from '../src/client/mount.ts'
import { sidechatAddress } from '../src/client/resource.ts'
import type { SidechatNoticeInjected } from '../src/client/views.tsx'
import type { SidechatSectionInjected } from '../src/client/section.tsx'

const contribution: TypertRemoteContribution = { package: '@deepseek-ai/dsh-client-ui-sidechat', descriptors: [] }

/** The Remote double, accepting the generated `sidechat` contribution as the Client Remote service would. */
class MountingRemote extends TestRemote {
  readonly mounted = vi.fn()
  readonly unmounted = vi.fn(async () => {})

  override $mount(value?: TypertRemoteContribution): Promise<() => Promise<void>> {
    this.mounted(value)
    return Promise.resolve(this.unmounted)
  }
}

it('mounts the Remote, registers contributions through effects, and removes all of them at disposal', async () => {
  expect(inject).toEqual(expect.arrayContaining(['remote', 'commandUi']))
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const fork = vi.fn(() => Promise.resolve({ ok: false as const, error: new RemoteError('gateway/internal', 'offline', {}) }))
  const remote = new MountingRemote(ctx, { sidechat: { fork }, session: { rename: vi.fn() } })
  const records = new Map<string, { inject?: (id: SessionId) => object; label?: () => string }>()
  ctx.provide('slots', {
    inject: (_name: string, register: () => () => void) => ctx.effect(register),
    register: (options: { name: string; inject?: (id: SessionId) => object; label?: () => string }) => {
      records.set(options.name, options)
      return () => { records.delete(options.name) }
    },
  } as never)
  const unregisterLocale = vi.fn()
  ctx.provide('locale', { register: () => unregisterLocale, bind: () => (key: string) => key } as never)
  let provider: ResourceProvider<'sidechat'> | undefined
  const unregisterResource = vi.fn()
  ctx.provide('resources', { register: (value: ResourceProvider<'sidechat'>) => { provider = value; return unregisterResource } } as never)
  const release = vi.fn()
  // One Session held in the main view before the plugin loaded, one only listed, and one held but refusing the read.
  const byId = {
    held: { id: 'held', retainedBy: { mainView: 1 } },
    listed: { id: 'listed', retainedBy: {} },
    failing: { id: 'failing', retainedBy: { sidechat: 1 } },
  }
  const list = { getSnapshot: () => ({ ids: Object.keys(byId), byId }), subscribe: () => () => {} }
  const refreshProjections = vi.fn((id: string) => id === 'failing' ? Promise.reject(new Error('offline')) : Promise.resolve())
  const binding = { sessionId: 'child' as SessionId }
  ctx.provide('sessions', { retain: vi.fn(() => ({ release, binding })), list, refreshProjections } as never)
  const setInheritedHistoryFolded = vi.fn()
  const conversationOf = vi.fn(() => ({ setInheritedHistoryFolded }))
  ctx.provide('uiConversation', { binding: conversationOf } as never)
  let definition: { title: () => string; canOpen: (address: string) => boolean } | undefined
  const unregisterTabs = vi.fn()
  ctx.provide('sidebarRightTabs', { register: (value: typeof definition) => { definition = value; return unregisterTabs } } as never)
  const openResource = vi.fn()
  ctx.provide('sidebarRight', { mounted: { getSnapshot: () => 'main', subscribe: () => () => {} }, openResourceIn: vi.fn(), openResource } as never)
  ctx.provide('uiSession.sessionStatus', {} as never)
  let command: CommandContribution | undefined
  const unregisterCommand = vi.fn()
  ctx.provide('commandUi', { register: (value: CommandContribution) => { command = value; return unregisterCommand } } as never)
  vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const fiber = ctx.plugin({ inject: [...inject], apply: (child: Context) => mountSidechat(child, contribution) })
  await fiber.await()
  expect(remote.mounted).toHaveBeenCalledExactlyOnceWith(contribution)
  expect(refreshProjections.mock.calls.map(([id]) => id)).toEqual(['held', 'failing'])
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining('reading the projections of "failing" failed: Error: offline')) })

  expect(definition!.title()).toBe('title')
  expect(definition!.canOpen(sidechatAddress('child' as SessionId))).toBe(true)
  expect(definition!.canOpen('https://example.test')).toBe(false)
  // The command is always offered, so a typed `/side` is consumed instead of reaching the model as a message.
  expect(command!.name).toBe('side')
  expect(command!.label?.()).toBe('command')
  expect(command!.description?.()).toBe('command.description')
  expect(command!.available({ sessionId: 'main' as SessionId })).toBe(true)
  expect(command!.ui.kind).toBe('action')
  if (command!.ui.kind === 'action') command!.ui.run({ sessionId: 'main' as SessionId })
  await vi.waitFor(() => { expect(fork).toHaveBeenCalledOnce() })
  const notice = records.get('shell.overlay')!.inject!('main' as SessionId) as SidechatNoticeInjected
  await vi.waitFor(() => { expect(notice.hooks.notice.getSnapshot()).not.toBeNull() })
  notice.dismiss()
  expect(notice.hooks.notice.getSnapshot()).toBeNull()
  expect(records.get('conversation.session.panel.section')!.label!()).toBe('section.title')
  const section = records.get('conversation.session.panel.section')!.inject!('main' as SessionId) as SidechatSectionInjected
  section.open('child' as SessionId)
  expect(openResource).toHaveBeenCalledExactlyOnceWith(sidechatAddress('child' as SessionId), { kind: 'sidechat' })
  const abort = new AbortController()
  const iterator = provider!.open(sidechatAddress('child' as SessionId), { signal: abort.signal })[Symbol.asyncIterator]()
  expect((await iterator.next()).done).toBe(false)
  // Opening the child folds its inherited history through the Conversation service.
  expect(conversationOf).toHaveBeenCalledExactlyOnceWith(binding)
  expect(setInheritedHistoryFolded).toHaveBeenCalledExactlyOnceWith(true)
  const stopped = iterator.next()
  abort.abort()
  expect((await stopped).done).toBe(true)
  expect(setInheritedHistoryFolded).toHaveBeenLastCalledWith(false)
  expect(release).toHaveBeenCalledOnce()

  await fiber.dispose()
  expect(records.size).toBe(0)
  expect(unregisterTabs).toHaveBeenCalledOnce()
  expect(unregisterResource).toHaveBeenCalledOnce()
  expect(unregisterCommand).toHaveBeenCalledOnce()
  expect(unregisterLocale).toHaveBeenCalledOnce()
  expect(remote.unmounted).toHaveBeenCalledOnce()
})

it('loads the browser entry through its generated Remote contribution', async () => {
  vi.doMock('@deepseek-ai/dsh-client-ui-sidechat/remote', () => ({ default: contribution }))
  onTestFinished(() => { vi.doUnmock('@deepseek-ai/dsh-client-ui-sidechat/remote') })
  const browser = await import('../src/client/index.ts')
  expect(browser.inject).toEqual(inject)
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const remote = new MountingRemote(ctx, { sidechat: {}, session: {} })
  ctx.provide('slots', { inject: (_name: string, register: () => () => void) => ctx.effect(register), register: () => () => {} } as never)
  ctx.provide('locale', { register: () => () => {}, bind: () => (key: string) => key } as never)
  ctx.provide('sessions', { list: { getSnapshot: () => ({ ids: [], byId: {} }), subscribe: () => () => {} } } as never)
  for (const name of ['resources', 'sidebarRightTabs', 'commandUi']) ctx.provide(name, { register: () => () => {} } as never)
  ctx.provide('sidebarRight', {} as never)
  ctx.provide('uiConversation', {} as never)
  const fiber = ctx.plugin({ inject: [...browser.inject], apply: browser.apply })
  await fiber.await()
  expect(remote.mounted).toHaveBeenCalledExactlyOnceWith(contribution)
  await fiber.dispose()
  expect(remote.unmounted).toHaveBeenCalledOnce()
})

it('withdraws the Remote when the UI fails to register', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const remote = new MountingRemote(ctx, { sidechat: {}, session: {} })
  ctx.provide('locale', { register: () => { throw new Error('no dictionaries') }, bind: () => (key: string) => key } as never)
  for (const name of ['slots', 'sessions', 'resources', 'sidebarRight', 'sidebarRightTabs', 'commandUi', 'uiConversation']) ctx.provide(name, {} as never)
  const fiber = ctx.plugin({ inject: [...inject], apply: (child: Context) => mountSidechat(child, contribution) })
  await expect(fiber.await()).rejects.toThrow('no dictionaries')
  expect(remote.unmounted).toHaveBeenCalledOnce()
})
