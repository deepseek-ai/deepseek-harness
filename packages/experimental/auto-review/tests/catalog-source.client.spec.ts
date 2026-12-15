import { describe, expect, it, vi } from 'vitest'
import type { ModelCatalog } from '@deepseek-ai/dsh-api-settings-controller/types'
import { createCatalogSource, type CatalogResponse } from '../src/client/catalog-source.ts'

const CATALOG: ModelCatalog = { default: { provider: 'p', model: 'm' }, routableProviders: ['p'], groups: [], failures: [] }

function deferred() {
  return Promise.withResolvers<CatalogResponse>()
}

describe('model catalog source', () => {
  it('loads on first observation, keeps the last catalog through reloads, and reports failures', async () => {
    const answers = [deferred(), deferred(), deferred()]
    const read = vi.fn(() => answers[read.mock.calls.length - 1]!.promise)
    const source = createCatalogSource(read)
    source.reload()
    expect(read).not.toHaveBeenCalled()
    const listener = vi.fn()
    const off = source.subscribe(listener)
    expect(source.getSnapshot().status).toBe('loading')
    answers[0]!.resolve({ ok: true, value: CATALOG })
    await vi.waitFor(() => { expect(source.getSnapshot()).toEqual({ status: 'ready', value: CATALOG, error: null }) })
    const second = source.subscribe(() => {})
    expect(read).toHaveBeenCalledTimes(1)
    second()
    source.reload()
    answers[1]!.resolve({ ok: false, error: { code: 'UNAVAILABLE', message: 'offline' } })
    await vi.waitFor(() => { expect(source.getSnapshot()).toEqual({ status: 'error', value: CATALOG, error: 'UNAVAILABLE: offline' }) })
    source.reload()
    answers[2]!.reject(new Error('transport closed'))
    await vi.waitFor(() => { expect(source.getSnapshot().error).toBe('transport closed') })
    expect(listener).toHaveBeenCalled()
    off()
  })

  it('stringifies a non-Error rejection and drops answers of a superseded load', async () => {
    const answers = [deferred(), deferred()]
    const read = vi.fn(() => answers[read.mock.calls.length - 1]!.promise)
    const source = createCatalogSource(read)
    const off = source.subscribe(() => {})
    source.reset()
    expect(read).toHaveBeenCalledTimes(2)
    answers[0]!.resolve({ ok: true, value: CATALOG })
    answers[0]!.promise.then(() => {}, () => {})
    await Promise.resolve()
    expect(source.getSnapshot().status).toBe('loading')
    answers[1]!.reject('boom')
    await vi.waitFor(() => { expect(source.getSnapshot()).toEqual({ status: 'error', value: null, error: 'boom' }) })
    off()
    source.reset()
    expect(read).toHaveBeenCalledTimes(2)
    expect(source.getSnapshot().status).toBe('idle')
  })

  it('reloads only while a surface shows the catalog, and ignores repeated unsubscribes', async () => {
    const answers = [deferred(), deferred(), deferred()]
    const read = vi.fn(() => answers[read.mock.calls.length - 1]!.promise)
    const source = createCatalogSource(read)
    const first = source.subscribe(() => {})
    const second = source.subscribe(() => {})
    answers[0]!.resolve({ ok: true, value: CATALOG })
    await vi.waitFor(() => { expect(source.getSnapshot().status).toBe('ready') })
    first()
    first()
    source.reload()
    expect(read).toHaveBeenCalledTimes(2)
    answers[1]!.resolve({ ok: true, value: CATALOG })
    await vi.waitFor(() => { expect(source.getSnapshot().status).toBe('ready') })
    second()
    source.reload()
    expect(read).toHaveBeenCalledTimes(2)
    // The change that arrived unobserved loads when the catalog is shown again, once.
    const third = source.subscribe(() => {})
    expect(read).toHaveBeenCalledTimes(3)
    answers[2]!.resolve({ ok: true, value: CATALOG })
    await vi.waitFor(() => { expect(source.getSnapshot().status).toBe('ready') })
    third()
    source.subscribe(() => {})()
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('ignores superseded failures', async () => {
    const answers = [deferred(), deferred()]
    const read = vi.fn(() => answers[read.mock.calls.length - 1]!.promise)
    const source = createCatalogSource(read)
    const off = source.subscribe(() => {})
    source.reload()
    answers[0]!.resolve({ ok: false, error: { code: 'X', message: 'old' } })
    await Promise.resolve()
    answers[0]!.promise.then(() => {}, () => {})
    expect(source.getSnapshot().status).toBe('loading')
    off()
  })

  it('ignores a superseded rejection', async () => {
    const answers = [deferred(), deferred()]
    const read = vi.fn(() => answers[read.mock.calls.length - 1]!.promise)
    const source = createCatalogSource(read)
    const off = source.subscribe(() => {})
    source.reload()
    answers[0]!.reject(new Error('old'))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(source.getSnapshot().status).toBe('loading')
    off()
  })
})
