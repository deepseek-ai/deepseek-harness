/** Authorized Host PDFs remain binary through Client reuse and disposal. */
import type { OfficeKitGeneration } from '@deepseek-ai/dsh-office-kit/types'
import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ClientRemote } from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-office-kit/remote'
import { makeTranslate, RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import { DocumentPreviewRegistry } from '../src/client/document/registry.ts'
import { apply } from '../src/client/office/index.ts'
import { officeFace } from '../src/client/office/face.ts'
import { apply as registerExcel } from '../src/client/excel/index.ts'
import { EXCEL_DEFAULTS, OFFICE_DEFAULTS } from '../src/defaults.ts'
import type { OfficeLimits } from '../src/types.ts'
import { OfficeBody, type OfficeBodyInjected } from '../src/client/office/OfficeBody.tsx'
import type { OfficeStore } from '../src/client/office/store.ts'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import { en, ja, zh, es, fr, de, ru, pt } from '../src/client/office/locales.ts'
import { en as documentEn } from '../src/client/locales.ts'

vi.mock('../src/client/office/face.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client/office/face.ts')>()
  return { ...actual, officeFace: vi.fn(actual.officeFace) }
})

const file = { sessionId: 's1' as SessionId, path: 'report.DOCX' }
const generation = ('renderer' as OfficeKitGeneration)
const pdf = new Blob([Uint8Array.of(37, 80, 68, 70)])
const source = { absolutePath: '/report.docx', version: 'v1', offset: 0, eof: true, bytes: 4, data: pdf }
const converted = { ok: true as const, value: { ...source, generation, missingFonts: ['Missing Serif'] } }

it('retains Office view state across remounts and releases it on tab close or plugin disposal', async () => {
  const h = await harness()
  const first = 'first' as TabId
  const second = 'second' as TabId
  const closed = new AbortController()
  const retained = new AbortController()
  try {
    h.instance.actions.loading(first, 1)
    h.instance.actions.nativeUnavailable(first, 1)
    h.injected.retainTab(first, closed.signal)
    h.injected.retainTab(first, closed.signal)
    expect(h.instance.getSnapshot().byTab[first]).toBeDefined()
    closed.abort()
    expect(h.instance.getSnapshot().byTab[first]).toBeUndefined()
    expect(h.instance.getSnapshot().nativeUnavailable[first]).toBeUndefined()
    h.instance.actions.loading(first, 2)
    h.injected.retainTab(first, closed.signal)
    expect(h.instance.getSnapshot().byTab[first]).toBeUndefined()
    h.instance.actions.loading(second, 1)
    h.instance.actions.nativeUnavailable(second, 1)
    h.injected.retainTab(second, retained.signal)
    const message = documentEn['error.unavailable'].replace('{message}', 'conversion stopped')
    expect(h.describeFailure(new RemoteError('gateway/internal', 'conversion stopped', {}))).toBe(message)
    expect(h.describeFailure({ message: 'conversion stopped' })).toBe(message)
    await h.close()
    expect(h.instance.getSnapshot().byTab[second]).toBeUndefined()
    expect(h.instance.getSnapshot().nativeUnavailable).toEqual({})
  } finally { closed.abort(); retained.abort(); await h.close() }
})

async function harness(config: Partial<OfficeLimits> = {}, missing?: 'remote' | 'render' | 'files') {
  const ctx = new Context()
  const registry = new DocumentPreviewRegistry()
  const removeLocale = vi.fn()
  const locale = { register: vi.fn(() => removeLocale), bind: (name: string) => name === 'sidebarDocumentPreview' ? makeTranslate(documentEn) : makeTranslate(en) }
  const render = vi.fn<ClientRemote['officeKit']['render']>().mockResolvedValue(converted)
  const rendererGeneration = vi.fn<ClientRemote['officeKit']['generation']>().mockResolvedValue({ ok: true, value: generation })
  const stat = vi.fn<ClientRemote['workspaceFiles']['stat']>().mockResolvedValue({ ok: true, value: source })
  const readBytes = vi.fn<ClientRemote['workspaceFiles']['readBytes']>().mockResolvedValue({ ok: true, value: { ...source, data: pdf.slice(0, 1), eof: false } })
  const removeNotice = vi.fn()
  const recorded: { options: { name: string; store: OfficeStore; inject: (id: SessionId, actions: ReturnType<OfficeStore['create']>['actions']) => OfficeBodyInjected }; component: unknown }[] = []
  const register = vi.fn((options: typeof recorded[number]['options'], component: unknown) => { recorded.push({ options, component }); return removeNotice })
  ctx.provide('documentPreviews', registry)
  ctx.provide('slots', { inject: (_name: string, effect: () => () => void) => effect(), register } as never)
  ctx.provide('locale', locale as never)
  if (missing !== 'remote') {
    ctx.provide('remote', { workspaceFiles: { stat, readBytes }, officeKit: { render, generation: rendererGeneration } } as never)
    if (missing !== 'files') ctx.provide('remote:workspaceFiles', { stat, readBytes } as never)
    if (missing !== 'render') ctx.provide('remote:officeKit', { render, generation: rendererGeneration } as never)
  }
  const fiber = ctx.use({ apply: (scope: Context) => {
    apply(scope, { ...OFFICE_DEFAULTS, ...config })
  } })
  await fiber.await()
  const entry = recorded.find(entry => entry.component === OfficeBody)!.options
  const instance = entry.store.create()
  const injected = entry.inject(file.sessionId, instance.actions)
  const [read, describeFailure] = vi.mocked(officeFace).mock.calls.at(-1)!
  return { ctx, registry, instance, injected, describeFailure, recorded, locale, removeLocale, render, rendererGeneration,
    stat, readBytes, register, removeNotice,
    read: (signal = new AbortController().signal, path = file.path, hostId?: string) =>
      read({ ...file, path, ...(hostId === undefined ? {} : { hostId }) }, signal),
    close: () => fiber.dispose(),
  }
}

it.each(['remote', 'render', 'files'] as const)('keeps Word and PowerPoint registration and guidance when %s is absent', async (missing) => {
  const h = await harness(undefined, missing)
  try {
    expect(h.locale.register).toHaveBeenCalledWith('sidebarOffice', { zh, en, ja, es, fr, de, ru, pt })
    for (const path of ['a.DOC', 'b.DOCX', 'c.PPT', 'd.pptx']) {
      expect(h.registry.candidates(path)[0]!.binaryExtensions).toEqual(['doc', 'docx', 'ppt', 'pptx', 'xlsx', 'xls'])
      expect(h.registry.candidates(path)[0]!.title()).toBe(en.title)
      expect(h.registry.candidates(path)[0]!.loading).toBe('renderer')
      expect(h.registry.candidates(path)[0]).not.toHaveProperty('read')
      await expect(h.read(undefined, path)).rejects.toThrow(en.unavailable)
    }
    for (const path of ['sheet.XLS', 'sheet.xlsx']) expect(h.registry.candidates(path)).toHaveLength(1)
    expect(h.render).not.toHaveBeenCalled()
  } finally { await h.close() }
  expect(h.registry.getSnapshot()).toEqual([])
  expect(h.removeLocale).toHaveBeenCalledOnce()
  expect(h.register).toHaveBeenCalledWith(expect.objectContaining({
    name: 'sidebar.right.tab.document', key: '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office', locale: 'sidebarOffice',
  }), OfficeBody)
  expect(h.removeNotice).toHaveBeenCalledTimes(4)
})

it('requests a Host PDF with source identity and borrows the same binary cache result', async () => {
  const h = await harness({ maxCachedBytes: pdf.size })
  try {
    const result = await h.read()
    expect(h.render).toHaveBeenCalledExactlyOnceWith(file.sessionId, { path: file.path }, 'foreground', expect.any(AbortSignal))
    expect(result).toEqual({ ok: true, value: { ...source, data: pdf, generation, missingFonts: ['Missing Serif'] } })
    expect(await h.read()).toBe(result)
    expect(h.stat).not.toHaveBeenCalled()
    expect(h.readBytes).toHaveBeenCalledTimes(2)
    expect(h.readBytes).toHaveBeenCalledWith(
      file.sessionId,
      { path: file.path },
      { range: { offset: 0, length: 1 } },
      expect.any(AbortSignal),
    )
    expect(h.render).toHaveBeenCalledOnce()
  } finally { await h.close() }
})

it.each([
  ['rendererGeneration', 'gateway/invocation-unavailable'], ['rendererGeneration', 'gateway/service-unavailable'],
  ['render', 'gateway/invocation-unavailable'], ['render', 'gateway/service-unavailable'],
] as const)('shows configuration guidance when %s returns %s', async (method, code) => {
  const h = await harness()
  try {
    const endpoint = method === 'render' ? 'officeKit/render' : 'officeKit/generation'
    const failure = new RemoteError(code, 'Office provider is unavailable.', { endpoint })
    h[method].mockResolvedValueOnce({ ok: false, error: failure })
    await expect(h.read()).rejects.toMatchObject({ message: en.unavailable, cause: failure })
    expect((await h.read()).ok).toBe(true)
  } finally { await h.close() }
})

it('shows configuration guidance when the Host exposes no Office HTTP endpoint', async () => {
  const h = await harness()
  try {
    const failure = new RemoteError('gateway/internal', 'transport failure for /api/officeKit/generation: HTTP 404', {})
    h.rendererGeneration.mockResolvedValueOnce({ ok: false, error: failure })
    await expect(h.read()).rejects.toMatchObject({ message: en.unavailable, cause: failure })
    expect(h.readBytes).not.toHaveBeenCalled()
    expect(h.render).not.toHaveBeenCalled()
  } finally { await h.close() }
})

it('refuses Client cached bytes when metadata still succeeds but the read probe fails', async () => {
  const h = await harness()
  try {
    await h.read()
    const failure = new Error('read denied')
    h.readBytes.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', failure.message, {}) })
    expect(await h.read()).toMatchObject({ ok: false, error: { code: 'gateway/internal', message: failure.message } })
    expect(h.render).toHaveBeenCalledOnce()
    expect(h.stat).not.toHaveBeenCalled()
  } finally { await h.close() }
})

it('returns a declared authorization failure without consulting metadata or cached bytes', async () => {
  const h = await harness()
  try {
    await h.read()
    const denied = { ok: false as const, error: new RemoteError('workspace-file/not-found', 'File missing', { path: file.path }) }
    h.readBytes.mockResolvedValueOnce(denied)
    expect(await h.read()).toMatchObject(denied)
    expect(h.stat).not.toHaveBeenCalled()
    expect(h.render).toHaveBeenCalledOnce()
  } finally { await h.close() }
})

it('localizes Client capacity rejection while another reader waits for source metadata', async () => {
  const h = await harness({ maxReaders: 1 })
  const entered = Promise.withResolvers<undefined>()
  const completed = Promise.withResolvers<Awaited<ReturnType<typeof h.readBytes>>>()
  h.readBytes.mockImplementationOnce(() => { entered.resolve(undefined); return completed.promise })
  const first = h.read()
  try {
    await entered.promise
    await expect(h.read()).rejects.toThrow(en.busy)
    expect(h.readBytes).toHaveBeenCalledOnce()
    expect(h.stat).not.toHaveBeenCalled()
    expect(h.render).not.toHaveBeenCalled()
    completed.resolve({ ok: true, value: { ...source, data: pdf.slice(0, 1), eof: false } })
    expect((await first).ok).toBe(true)
  } finally {
    completed.resolve({ ok: true, value: { ...source, data: pdf.slice(0, 1), eof: false } })
    await first
    await h.close()
  }
})

it('passes source authorization failures through and rechecks permission before reuse', async () => {
  const h = await harness()
  try {
    const missing = { ok: false as const, error: new RemoteError('workspace-file/not-found', 'File missing', { path: file.path }) }
    h.render.mockResolvedValueOnce(missing)
    expect(await h.read()).toBe(missing)
    await h.read()
    h.readBytes.mockResolvedValueOnce(missing)
    expect(await h.read()).toBe(missing)
    expect(h.stat).not.toHaveBeenCalled()
    expect(h.render).toHaveBeenCalledTimes(2)
  } finally { await h.close() }
})

it.each([
  ['input-too-large', 'tooLarge'], ['output-too-large', 'tooLarge'], ['invalid-document', 'invalid'],
  ['unsupported-format', 'invalid'], ['invalid-output', 'failed'], ['timeout', 'timeout'],
  ['unavailable', 'unavailable'], ['failed', 'failed'], ['busy', 'busy'], ['source-changed', 'changed'],
] as const)('localizes %s Host conversion failures and allows retry', async (code, key) => {
  const h = await harness()
  try {
    const failure = new RemoteError('document-render/failed', 'Office conversion failed.', { reason: code })
    h.render.mockResolvedValueOnce({ ok: false, error: failure })
    await expect(h.read()).rejects.toMatchObject({ message: en[key], cause: failure })
    expect((await h.read()).ok).toBe(true)
  } finally { await h.close() }
})

it('cancels the Host request on disposal and waits for its completion', async () => {
  const h = await harness()
  const completed = Promise.withResolvers<typeof converted>()
  const started = Promise.withResolvers<AbortSignal>()
  h.render.mockImplementation((_session, _path, _priority, signal) => { started.resolve(signal!); return completed.promise })
  const pending = h.read()
  const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  const signal = await started.promise
  let disposed = false
  const closing = h.close().then(() => { disposed = true })
  try {
    await rejected
    expect(signal.aborted).toBe(true)
    expect(disposed).toBe(false)
  } finally { completed.resolve(converted); await closing }
})

it('replaces cached PDFs on connection reset', async () => {
  const h = await harness()
  try {
    await h.read()
    await h.ctx.parallel('connection/reset')
    await h.read()
    expect(h.render).toHaveBeenCalledTimes(2)
  } finally { await h.close() }
})

it('joins a retired request during reset without retaining its late PDF in the new cache', async () => {
  const h = await harness()
  const completed = Promise.withResolvers<typeof converted>()
  const started = Promise.withResolvers<AbortSignal>()
  h.render.mockImplementationOnce((_session, _path, _priority, signal) => { started.resolve(signal!); return completed.promise })
  const pending = h.read()
  const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  const signal = await started.promise
  const resetting = h.ctx.parallel('connection/reset')
  try {
    await rejected
    expect(signal.aborted).toBe(true)
    await h.read()
    expect(h.render).toHaveBeenCalledTimes(2)
    let disposed = false
    const closing = h.close().then(() => { disposed = true })
    expect(disposed).toBe(false)
    completed.resolve(converted)
    await resetting
    await closing
  } finally { completed.resolve(converted); await resetting; await h.close() }
})


it.each([undefined, 'render'] as const)('routes workbooks through Office without native preview (missing service: %s)', async (missing) => {
  const h = await harness({}, missing)
  const excel = h.ctx.use({ apply: (scope: Context) => { registerExcel(scope, EXCEL_DEFAULTS) } })
  try {
    await excel.await()
    for (const path of ['book.xlsx', 'legacy.xls'])
      expect(h.registry.candidates(path).map(candidate => candidate.id)).toEqual(['@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office'])
    expect(h.registry.candidates('table.csv').map(candidate => candidate.id)[0]).toBe('@deepseek-ai/dsh-client-ui-sidebar-documentpreview/excel')
    expect(h.readBytes).not.toHaveBeenCalled()
    h.readBytes.mockResolvedValueOnce({ ok: true, value: source })
    expect(await h.read(undefined, 'book.xlsx')).toEqual({ ok: true, value: source })
    expect(h.readBytes).toHaveBeenCalledExactlyOnceWith(file.sessionId, { path: 'book.xlsx' }, {}, expect.any(AbortSignal))
    expect(h.render).not.toHaveBeenCalled()
    expect(h.rendererGeneration).not.toHaveBeenCalled()
    h.readBytes.mockResolvedValueOnce({ ok: true, value: source })
    expect(await h.read(undefined, 'legacy.xls')).toEqual({ ok: true, value: source })
    expect(h.render).not.toHaveBeenCalled()
    const tooLarge = { ok: false as const, error: new RemoteError('workspace-file/too-large', 'Too large', { path: 'book.xlsx', limit: 1024 }) }
    h.readBytes.mockResolvedValueOnce(tooLarge)
    expect(await h.read(undefined, 'book.xlsx')).toEqual(tooLarge)
  } finally { await excel.dispose(); await h.close() }
})

it('forwards hostId to workspaceFiles and officeKit and isolates local vs remote cache entries', async () => {
  const h = await harness()
  const sharedPath = '/shared/report.docx'
  const localBytes = new Blob([pdf, Uint8Array.of(1)])
  const remoteBytes = new Blob([pdf, Uint8Array.of(2)])
  const sharedStat = { absolutePath: sharedPath, version: 'v1', bytes: 5 }
  h.stat.mockResolvedValue({ ok: true, value: sharedStat })
  h.readBytes.mockResolvedValue({ ok: true, value: { ...sharedStat, offset: 0, eof: false, data: pdf.slice(0, 1) } })
  h.render.mockImplementation(async (_sessionId, location) => ({
    ok: true,
    value: {
      ...sharedStat,
      offset: 0,
      eof: true,
      data: location.hostId === 'dev-01' ? remoteBytes : localBytes,
      generation,
      missingFonts: [],
    },
  }))
  try {
    const localResult = await h.read(undefined, sharedPath)
    const remoteResult = await h.read(undefined, sharedPath, 'dev-01')
    expect(localResult.ok && localResult.value.data).toBe(localBytes)
    expect(remoteResult.ok && remoteResult.value.data).toBe(remoteBytes)
    expect(h.render).toHaveBeenCalledTimes(2)
    expect(h.render).toHaveBeenNthCalledWith(1, file.sessionId, { path: sharedPath }, 'foreground', expect.any(AbortSignal))
    expect(h.render).toHaveBeenNthCalledWith(2, file.sessionId, { hostId: 'dev-01', path: sharedPath }, 'foreground', expect.any(AbortSignal))
    expect(h.stat).not.toHaveBeenCalled()
    expect(h.readBytes).toHaveBeenCalledWith(
      file.sessionId,
      { hostId: 'dev-01', path: sharedPath },
      { range: { offset: 0, length: 1 } },
      expect.any(AbortSignal),
    )
    expect(await h.read(undefined, sharedPath)).toBe(localResult)
    expect(await h.read(undefined, sharedPath, 'dev-01')).toBe(remoteResult)
    expect(h.render).toHaveBeenCalledTimes(2)
  } finally { await h.close() }
})

it('reports a timeout when a remote host stops answering readBytes, then allows retry', async () => {
  const h = await harness({ remoteReadTimeoutMs: 1234 })
  const deadline = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal)
  const started = Promise.withResolvers<undefined>()
  h.readBytes.mockImplementationOnce((_session, _location, _options, signal) => new Promise<never>((_resolve, reject) => {
    signal!.addEventListener('abort', () => { reject(signal!.reason as Error) }, { once: true })
    started.resolve(undefined)
  }))
  try {
    const pending = expect(h.read(undefined, file.path, 'dev-01')).rejects.toThrow(en.timeout)
    await started.promise
    expect(timeout).toHaveBeenCalledExactlyOnceWith(1234)
    deadline.abort(new DOMException('timed out', 'TimeoutError'))
    await pending
    expect(h.render).not.toHaveBeenCalled()
    expect(h.stat).not.toHaveBeenCalled()
    const networkError = new Error('remote transport reset')
    h.readBytes.mockRejectedValueOnce(networkError)
    await expect(h.read(undefined, file.path, 'dev-01')).rejects.toBe(networkError)
    expect((await h.read(undefined, file.path, 'dev-01')).ok).toBe(true)
    timeout.mockClear()
    expect((await h.read()).ok).toBe(true)
    expect(timeout).not.toHaveBeenCalled()
  } finally { timeout.mockRestore(); await h.close() }
})
