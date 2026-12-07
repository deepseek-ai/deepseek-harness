// @vitest-environment jsdom
/**
 * The Remote namespace and the Data management row leave with the plugin; imports check limits, upload or ask the
 * account route, then always refresh. The account source follows the Host's answer and the optional account UI.
 */
import assert from 'node:assert/strict'
import { Context, Service } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { RemoteError, type RemoteResult, type TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { DeepseekChatImportInjected } from '../src/client/ImportSessions.tsx'
import type { ImportToastInjected } from '../src/client/ImportToast.tsx'
import { inject, mountImport } from '../src/client/mount.ts'
import type { UploadAnswer } from '../src/client/upload.ts'
import type { DeepseekChatImportLimits, DeepseekChatImportResult } from '../src/types.ts'

const upload = vi.hoisted(() => ({ answer: { ok: false, transport: 'unset' } as UploadAnswer }))
vi.mock('../src/client/upload.ts', () => ({
  uploadArchive: vi.fn(() => Promise.resolve(upload.answer)),
  importFromAccount: vi.fn(() => Promise.resolve(upload.answer)),
}))
const { importFromAccount, uploadArchive } = await import('../src/client/upload.ts')

const contribution: TypertRemoteContribution = { package: '@deepseek-ai/dsh-deepseek-chat-import', descriptors: [] }
const W1 = 'w1' as WorkspaceId
const RESULT: DeepseekChatImportResult = {
  workspaceId: 'w1', workspacePath: '/home/a/project', sessionIds: ['s1'], conversationCount: 1, omittedByLimit: 0, skipped: [],
}

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  vi.mocked(uploadArchive).mockClear()
  vi.mocked(importFromAccount).mockClear()
  vi.doUnmock('@deepseek-ai/dsh-deepseek-chat-import/remote')
})

async function fixture(
  limits: RemoteResult<DeepseekChatImportLimits> | (() => Promise<RemoteResult<DeepseekChatImportLimits>>)
    = { ok: true, value: { maxUploadBytes: 8, maxSessions: 500, account: true } },
  refreshed: () => Promise<void> = () => Promise.resolve(),
) {
  const ctx = new Context()
  contexts.push(ctx)
  const unmount = vi.fn(() => Promise.resolve())
  class TestRemote extends Service {
    constructor() { super(ctx, 'remote') }
    $mount(value: TypertRemoteContribution) { expect(value).toBe(contribution); return Promise.resolve(unmount) }
  }
  new TestRemote()
  const refresh = vi.fn(refreshed)
  ctx.provide('remote.deepseekChatImport', {
    limits: vi.fn((_signal?: AbortSignal) => typeof limits === 'function' ? limits() : Promise.resolve(limits)),
  } as never)
  ctx.provide('sessions', { refresh } as never)
  ctx.provide('locale', new LocaleRuntime(ctx))
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({ name: 'root', children: {
    'settings.general.group.data.item': { kind: 'list', scope: 'root' },
    'shell.overlay': { kind: 'list', scope: 'root' },
  } } as never, () => null)
  return { ctx, unmount, refresh }
}

function importFace(value: Record<string, unknown>): asserts value is Record<string, unknown> & DeepseekChatImportInjected {
  assert(typeof value.importArchive === 'function')
}

function injected(ctx: Context): DeepseekChatImportInjected {
  const entry = ctx.slots.entries('settings.general.group.data.item')[0]
  assert(entry !== undefined && typeof entry.inject === 'function')
  const face = entry.inject()
  importFace(face)
  return face
}

const file = (bytes: number) => new File([new Uint8Array(bytes)], 'deepseek_data.zip')
const run = (ctx: Context, bytes = 4) => injected(ctx).importArchive(file(bytes), W1, () => {}, new AbortController().signal)
const answer = (value: UploadAnswer) => { upload.answer = value }

it('uploads within the limit, refreshes the Session list, and withdraws both contributions', async () => {
  const b = await fixture()
  const dispose = await mountImport(b.ctx, contribution)
  expect(b.ctx.slots.spec('settings.general.group.data.item')).toEqual({ kind: 'list', scope: 'root' })
  // Order 92 places the row after the Session-log upload row (90) of the Data management group.
  expect(b.ctx.slots.entries('settings.general.group.data.item').map(entry => [entry.options.id, entry.options.order, entry.locale]))
    .toEqual([['deepseek-chat-import', 92, 'deepseekChatImport']])
  answer({ ok: true, value: RESULT })
  expect(await run(b.ctx)).toEqual({ ok: true, result: RESULT })
  expect(uploadArchive).toHaveBeenCalledWith(expect.any(File), W1, expect.any(Function), expect.any(AbortSignal))
  expect(b.refresh).toHaveBeenCalledOnce()
  expect(b.ctx.locale.bind('deepseekChatImport')('settings.title')).toBe('Import DeepSeek chats')
  await dispose()
  expect(b.ctx.slots.entries('settings.general.group.data.item')).toEqual([])
  expect(b.unmount).toHaveBeenCalledOnce()
})

it('owns repeatable failure toasts independently of the dialog and withdraws the overlay on disposal', async () => {
  const b = await fixture()
  const dispose = await mountImport(b.ctx, contribution)
  const entry = b.ctx.slots.entries('shell.overlay')[0]
  assert(entry !== undefined && typeof entry.inject === 'function')
  const face = entry.inject()
  function toastFace(value: Record<string, unknown>): asserts value is Record<string, unknown> & ImportToastInjected {
    assert(typeof value.dismiss === 'function' && typeof value.hooks === 'object' && value.hooks !== null)
  }
  toastFace(face)
  const toast = face
  expect(toast.hooks.importFailure.getSnapshot()).toBeNull()
  injected(b.ctx).reportError('invalid ZIP')
  expect(toast.hooks.importFailure.getSnapshot()).toEqual({ text: 'invalid ZIP', sequence: 1 })
  injected(b.ctx).reportError('invalid ZIP')
  expect(toast.hooks.importFailure.getSnapshot()).toEqual({ text: 'invalid ZIP', sequence: 2 })
  toast.dismiss()
  expect(toast.hooks.importFailure.getSnapshot()).toBeNull()
  await dispose()
  expect(b.ctx.slots.entries('shell.overlay')).toEqual([])
})

it('reduces limit, size, transport, and import failures and refreshes the Session list after each', async () => {
  const b = await fixture()
  await mountImport(b.ctx, contribution)
  expect(await run(b.ctx, 9)).toEqual({ ok: false, reason: 'too-large', message: 'the file exceeds 8 bytes', limit: 8 })
  expect(uploadArchive).not.toHaveBeenCalled()
  answer({ ok: false, transport: 'the upload connection failed' })
  expect(await run(b.ctx)).toEqual({ ok: false, reason: 'upload-failed', message: 'the upload connection failed' })
  answer({ ok: false, error: { reason: 'missing-manifest', message: 'the archive has no manifest.json' } })
  // Only the browser's own pre-check knows a trustworthy byte limit.
  expect(await run(b.ctx)).toEqual({ ok: false, reason: 'missing-manifest', message: 'the archive has no manifest.json' })
  const entryLimit = 'manifest.json declares 268435456 uncompressed bytes, more than the 268435456-byte entry limit'
  answer({ ok: false, error: { reason: 'too-large', message: entryLimit } })
  expect(await run(b.ctx)).toEqual({ ok: false, reason: 'too-large', message: entryLimit })
  expect(b.refresh).toHaveBeenCalledTimes(4)
  const failing = await fixture({ ok: false, error: new RemoteError('gateway/internal', 'transport lost', {}) })
  await mountImport(failing.ctx, contribution)
  expect(await run(failing.ctx)).toEqual({ ok: false, reason: 'unknown', message: 'transport lost' })
  expect(failing.refresh).toHaveBeenCalledOnce()
})

it('keeps the outcome when the list refresh fails and refreshes after a thrown upload', async () => {
  const b = await fixture(undefined, () => Promise.reject(new Error('list offline')))
  await mountImport(b.ctx, contribution)
  const warn = vi.spyOn(b.ctx.logger, 'warn').mockImplementation(() => {})
  answer({ ok: true, value: RESULT })
  expect(await run(b.ctx)).toEqual({ ok: true, result: RESULT })
  expect(warn).toHaveBeenCalledWith('deepseek-chat-import: session list refresh failed', new Error('list offline'))
  vi.mocked(uploadArchive).mockRejectedValueOnce(new Error('xhr unavailable'))
  await expect(run(b.ctx)).rejects.toThrow('xhr unavailable')
  expect(b.refresh).toHaveBeenCalledTimes(2)
})

it('loads the browser entry through its generated Remote contribution', async () => {
  const b = await fixture()
  vi.doMock('@deepseek-ai/dsh-deepseek-chat-import/remote', () => ({ default: contribution }))
  const browser = await import('../src/client/index.ts')
  expect(browser.inject).toEqual(inject)
  const fiber = b.ctx.plugin({ inject: [...browser.inject], apply: browser.apply })
  await fiber
  expect(b.ctx.slots.entries('settings.general.group.data.item')).toHaveLength(1)
  await fiber.dispose()
  expect(b.ctx.slots.entries('settings.general.group.data.item')).toEqual([])
  expect(b.unmount).toHaveBeenCalledOnce()
})

const CLIENT = { version: '1.2.3', locale: 'en', timezoneOffsetSeconds: 0 }

/** Provide the account UI the account settings plugin supplies, with a sign-in state the test changes. */
function accountUi(ctx: Context, status: 'signed-out' | 'credential-stored' | undefined) {
  let current = status
  const clientMetadata = vi.fn((_locale: string) => CLIENT)
  const withdraw = ctx.provide('accountUi', {
    getSnapshot: () => ({ view: current === undefined ? undefined : { status: current, attempt: null, links: { usageUrl: '', topUpUrl: '' } }, failed: false }),
    clientMetadata,
  })
  return {
    clientMetadata, withdraw,
    change: (next: 'signed-out' | 'credential-stored') => {
      current = next
      ctx.emit('account-ui/change', { view: undefined, failed: false }, false)
    },
    /** Announce what the account UI reports when credentials, availability, or the connection lifetime changed. */
    reset: () => { ctx.emit('account-ui/change', { view: undefined, failed: false }, true) },
  }
}

const source = (ctx: Context) => injected(ctx).hooks.accountSource.getSnapshot()
/** A nested optional injection activates a microtask after its service appears. */
const settled = () => new Promise<void>((resolve) => { setTimeout(resolve, 0) })

it('offers the account import once the Host has the account service and the page has the account UI', async () => {
  const b = await fixture()
  await mountImport(b.ctx, contribution)
  expect(source(b.ctx)).toEqual({ offered: false, signedIn: false, canSignIn: false, revision: 0 })
  // The answer also carries the Host's session limit for the dialog.
  expect(await injected(b.ctx).readHostLimits()).toBe(500)
  // The Host can export, but this page has no account UI to supply the sign-in.
  expect(source(b.ctx)).toEqual({ offered: false, signedIn: false, canSignIn: false, revision: 0 })
  const ui = accountUi(b.ctx, undefined)
  await settled()
  expect(source(b.ctx)).toEqual({ offered: true, signedIn: false, canSignIn: false, revision: 0 })
  ui.change('credential-stored')
  expect(source(b.ctx)).toEqual({ offered: true, signedIn: true, canSignIn: false, revision: 0 })
  const open = vi.fn()
  const withdrawSignIn = b.ctx.provide('accountSignIn', { open })
  await settled()
  expect(source(b.ctx).canSignIn).toBe(true)
  injected(b.ctx).signIn()
  expect(open).toHaveBeenCalledOnce()
  withdrawSignIn()
  await settled()
  expect(source(b.ctx).canSignIn).toBe(false)
  // Without the service the action does nothing.
  injected(b.ctx).signIn()
  expect(open).toHaveBeenCalledOnce()
  ui.change('signed-out')
  expect(source(b.ctx).signedIn).toBe(false)
  ui.withdraw()
  await settled()
  expect(source(b.ctx)).toEqual({ offered: false, signedIn: false, canSignIn: false, revision: 0 })
})

it('counts the resets the account UI announces, and no other account change', async () => {
  const b = await fixture()
  await mountImport(b.ctx, contribution)
  await injected(b.ctx).readHostLimits()
  const ui = accountUi(b.ctx, 'credential-stored')
  await settled()
  expect(source(b.ctx)).toEqual({ offered: true, signedIn: true, canSignIn: false, revision: 0 })
  // The stored account is replaced: the status stays signed in, and only the revision tells the dialog.
  ui.reset()
  expect(source(b.ctx)).toEqual({ offered: true, signedIn: true, canSignIn: false, revision: 1 })
  ui.change('credential-stored')
  expect(source(b.ctx).revision).toBe(1)
  ui.reset()
  expect(source(b.ctx).revision).toBe(2)
})

it('does not offer the account import when the Host has no account service or the limits cannot be read', async () => {
  const absent = await fixture({ ok: true, value: { maxUploadBytes: 8, maxSessions: 500, account: false } })
  await mountImport(absent.ctx, contribution)
  accountUi(absent.ctx, 'credential-stored')
  await injected(absent.ctx).readHostLimits()
  expect(source(absent.ctx)).toEqual({ offered: false, signedIn: true, canSignIn: false, revision: 0 })
  const refused = await fixture({ ok: false, error: new RemoteError('deepseekChatImport/owner-only', 'only the owner may import', {}) })
  await mountImport(refused.ctx, contribution)
  accountUi(refused.ctx, 'credential-stored')
  expect(await injected(refused.ctx).readHostLimits()).toBeNull()
  expect(source(refused.ctx).offered).toBe(false)
  const broken = await fixture(() => Promise.reject(new Error('gateway closed')))
  await mountImport(broken.ctx, contribution)
  const warn = vi.spyOn(broken.ctx.logger, 'warn').mockImplementation(() => {})
  expect(await injected(broken.ctx).readHostLimits()).toBeNull()
  expect(warn).toHaveBeenCalledWith('deepseek-chat-import: reading the import limits failed', new Error('gateway closed'))
  // A read that fails because the plugin left is not reported.
  const pending = Promise.withResolvers<RemoteResult<DeepseekChatImportLimits>>()
  const leaving = await fixture(() => pending.promise)
  const dispose = await mountImport(leaving.ctx, contribution)
  const silent = vi.spyOn(leaving.ctx.logger, 'warn').mockImplementation(() => {})
  const asked = injected(leaving.ctx).readHostLimits()
  await dispose()
  pending.reject(new Error('aborted'))
  await asked
  expect(silent).not.toHaveBeenCalled()
})

it('reads the signed-in account for its card, and reports an unreadable profile as absent', async () => {
  const b = await fixture()
  await mountImport(b.ctx, contribution)
  const face = injected(b.ctx)
  // No account UI: nothing to read with.
  expect(await face.loadAccount()).toBeNull()
  const profile = { status: 'ready', value: { id: 'u1', name: 'Ada', contact: '138****0000', avatarUrl: null } }
  const getProfile = vi.fn<(client: unknown) => Promise<unknown>>(() => Promise.resolve({ ok: true, value: profile }))
  b.ctx.provide('remote.account', { getProfile } as never)
  const ui = accountUi(b.ctx, 'credential-stored')
  await settled()
  expect(await face.loadAccount()).toEqual({ name: 'Ada', contact: '138****0000', avatarUrl: null })
  profile.value.avatarUrl = 'https://cdn.example.invalid/ada.png' as never
  expect(await face.loadAccount()).toEqual({ name: 'Ada', contact: '138****0000', avatarUrl: 'https://cdn.example.invalid/ada.png' })
  expect(ui.clientMetadata).toHaveBeenCalledWith(b.ctx.locale.getSnapshot().active)
  expect(getProfile).toHaveBeenCalledWith(CLIENT)
  for (const answer of [
    { ok: true, value: { status: 'failed' } }, { ok: true, value: null },
    { ok: false, error: new RemoteError('gateway/internal', 'transport lost', {}) },
  ]) {
    getProfile.mockResolvedValueOnce(answer)
    expect(await face.loadAccount()).toBeNull()
  }
  const warn = vi.spyOn(b.ctx.logger, 'warn').mockImplementation(() => {})
  getProfile.mockRejectedValueOnce(new Error('stream closed'))
  expect(await face.loadAccount()).toBeNull()
  expect(warn).toHaveBeenCalledWith('deepseek-chat-import: reading the account profile failed', new Error('stream closed'))
})

it('formats an export time as a date and a time of day in the active language', async () => {
  const b = await fixture()
  await mountImport(b.ctx, contribution)
  const time = Date.UTC(2026, 10, 28, 6, 2)
  const expected = new Intl.DateTimeFormat(b.ctx.locale.getSnapshot().active, { dateStyle: 'medium', timeStyle: 'short' }).format(time)
  expect(injected(b.ctx).formatTime(time)).toBe(expected)
  expect(expected).toContain('2026')
})

it('asks the Host to import the account, reduces its answers, and refreshes the Session list after each', async () => {
  const b = await fixture()
  await mountImport(b.ctx, contribution)
  const face = injected(b.ctx)
  const signal = new AbortController().signal
  const importAccount = () => face.importAccount(W1, () => {}, signal)
  // Without the account UI there is no identity to send, so no request leaves.
  expect(await importAccount()).toEqual({ ok: false, reason: 'signed-out', message: 'the account UI is not mounted' })
  expect(importFromAccount).not.toHaveBeenCalled()
  accountUi(b.ctx, 'credential-stored')
  await settled()
  answer({ ok: true, value: RESULT })
  expect(await importAccount()).toEqual({ ok: true, result: RESULT })
  expect(importFromAccount).toHaveBeenCalledWith(W1, CLIENT, expect.any(Function), signal)
  answer({ ok: true, value: RESULT, reusedExportAt: 1_700_000_000_000 })
  expect(await importAccount()).toEqual({ ok: true, result: RESULT, reusedExportAt: 1_700_000_000_000 })
  answer({ ok: false, transport: 'HTTP 502: bad gateway' })
  expect(await importAccount()).toEqual({ ok: false, reason: 'request-failed', message: 'HTTP 502: bad gateway' })
  answer({ ok: false, error: { reason: 'export-timeout', message: 'the server did not finish the export within 1800000 ms' } })
  expect(await importAccount())
    .toEqual({ ok: false, reason: 'export-timeout', message: 'the server did not finish the export within 1800000 ms' })
  expect(b.refresh).toHaveBeenCalledTimes(4)
  vi.mocked(importFromAccount).mockRejectedValueOnce(new Error('fetch unavailable'))
  await expect(importAccount()).rejects.toThrow('fetch unavailable')
  expect(b.refresh).toHaveBeenCalledTimes(5)
})
