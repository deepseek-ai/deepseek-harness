/** Browser-local profile initialization across tabs and unavailable browser storage. */
import { afterEach, expect, it, vi } from 'vitest'
import { browserProfileKey } from '../src/client/browser-profile.ts'

const existing = '4e468c37-eb27-48ae-a318-8797fbcbc39e'
const signal = (): AbortSignal => new AbortController().signal

function setup(value?: string) {
  const read = { result: value, onsuccess: undefined as (() => void) | undefined }
  const store = { get: vi.fn(() => read), put: vi.fn<(key: string, id: string) => void>() }
  const tx = {
    objectStore: () => store, onabort: undefined as (() => void) | undefined,
    oncomplete: undefined as (() => void) | undefined,
  }
  const db = { createObjectStore: vi.fn(), transaction: vi.fn(() => tx), close: vi.fn() }
  const opening = {
    result: db, onupgradeneeded: undefined as (() => void) | undefined,
    onsuccess: undefined as (() => void) | undefined, onerror: undefined as (() => void) | undefined,
    onblocked: undefined as (() => void) | undefined,
  }
  const open = vi.fn(() => opening)
  vi.stubGlobal('indexedDB', { open })
  return { open, db, opening, tx, store, read }
}

afterEach(() => { vi.unstubAllGlobals() })

it('returns the stored key without rewriting it', async () => {
  const { opening, tx, store, read } = setup(existing)
  const key = browserProfileKey(signal())
  opening.onsuccess!()
  read.onsuccess!()
  tx.oncomplete!()
  expect(await key).toBe(existing)
  expect(store.put).not.toHaveBeenCalled()
})

it.each([undefined, 'invalid'])('initializes a %s key and waits for its readwrite transaction to commit', async (value) => {
  const { db, opening, read, store, tx } = setup(value)
  const key = browserProfileKey(signal())
  opening.onupgradeneeded!()
  opening.onsuccess!()
  read.onsuccess!()
  expect(db.createObjectStore).toHaveBeenCalledWith('profile')
  expect(db.transaction).toHaveBeenCalledWith('profile', 'readwrite')
  expect(store.put).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u), 'key')
  expect(await Promise.race([key, Promise.resolve('pending')])).toBe('pending')
  tx.oncomplete!()
  expect(await key).toBe(store.put.mock.calls[0]![0])
})

it.each(['onerror', 'onblocked'] as const)('uses the login identity when IndexedDB reports %s', async (event) => {
  const { opening, db, store } = setup()
  const key = browserProfileKey(signal())
  opening[event]!()
  expect(await key).toBeNull()
  opening.onsuccess!()
  expect(db.close).toHaveBeenCalledOnce()
  expect(store.put).not.toHaveBeenCalled()
})

it('cancels a pending read when the presence stream closes', async () => {
  const { opening, store, read } = setup()
  const stop = new AbortController()
  const key = browserProfileKey(stop.signal)
  opening.onsuccess!()
  stop.abort()
  read.onsuccess!()
  expect(await key).toBeNull()
  expect(store.put).not.toHaveBeenCalled()
  expect(await browserProfileKey(stop.signal)).toBeNull()
})

it('falls back to login identity on storage, write and commit failures', async () => {
  const { open, opening, db, tx, store, read } = setup()
  open.mockImplementationOnce(() => { throw new Error('Access denied') })
  expect(await browserProfileKey(signal())).toBeNull()
  const failed = browserProfileKey(signal())
  db.transaction.mockImplementationOnce(() => { throw new Error('Database closed') })
  opening.onsuccess!()
  expect(await failed).toBeNull()
  const aborted = browserProfileKey(signal())
  opening.onsuccess!()
  read.onsuccess!()
  tx.onabort!()
  expect(await aborted).toBeNull()
  const full = browserProfileKey(signal())
  store.put.mockImplementationOnce(() => { throw new Error('Quota exceeded') })
  opening.onsuccess!()
  read.onsuccess!()
  expect(await full).toBeNull()
})
