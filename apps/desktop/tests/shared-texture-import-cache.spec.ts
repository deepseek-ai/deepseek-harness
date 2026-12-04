/**
 * Main imports each Host texture once and lends that import to every frame of it; an import goes once its frames
 * settled and it stayed idle, when the cache is full, or at a cleanup, where an import with unsettled frames waits for
 * them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IMPORT_CACHE_ENTRIES, IMPORT_IDLE_MS, SharedTextureImportCache } from '../src/shared-texture/import-cache.ts'

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
function setPlatform(value: NodeJS.Platform): void { Object.defineProperty(process, 'platform', { value, configurable: true }) }

/** Handles name textures by their first byte, as the ingress addon compares real handles. */
function handle(texture: number, copy = 0): Buffer {
  return Buffer.from([texture, copy, 0, 0, 0, 0, 0, 0])
}
const sameTexture = vi.fn((first: Buffer, second: Buffer) => first[0] === second[0])
const release = vi.fn<(handle: Buffer) => void>()
interface Imported {
  release: ReturnType<typeof vi.fn>
  setReleaseSyncToken: ReturnType<typeof vi.fn>
  startTransferSharedTexture: ReturnType<typeof vi.fn>
}
const imports: Imported[] = []
const importTexture = vi.fn((_info: Electron.SharedTextureImportTextureInfo) => {
  const imported: Imported = { release: vi.fn(), setReleaseSyncToken: vi.fn(), startTransferSharedTexture: vi.fn() }
  imports.push(imported)
  return imported as Partial<Electron.SharedTextureImportedSubtle> as Electron.SharedTextureImportedSubtle
})
const texture = { width: 4, height: 2, pixelFormat: 'bgra' as const }
let cache: SharedTextureImportCache

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  setPlatform('darwin')
  imports.length = 0
  cache = new SharedTextureImportCache({ sameTexture, release }, importTexture)
})
afterEach(() => {
  cache.clear()
  expect(vi.getTimerCount()).toBe(0)
  vi.useRealTimers()
  Object.defineProperty(process, 'platform', platform)
})

describe('acquire', () => {
  it.each([
    ['darwin', { ioSurface: handle(1) }],
    ['win32', { ntHandle: handle(1) }],
  ] as const)('imports a new texture once with its %s handle and lends the import to each frame of it', (value, expected) => {
    setPlatform(value)
    const first = cache.acquire(handle(1), texture)
    expect(importTexture).toHaveBeenCalledExactlyOnceWith({
      handle: expected, pixelFormat: 'bgra', codedSize: { width: 4, height: 2 },
      colorSpace: { primaries: 'bt709', transfer: 'srgb', matrix: 'rgb', range: 'full' },
    })
    const second = cache.acquire(handle(1, 1), texture)
    expect(importTexture).toHaveBeenCalledOnce()
    expect(second.imported).toBe(first.imported)
    // The second handle names a texture already imported, so it goes back at once; the first stays with the import.
    expect(release.mock.calls).toEqual([[handle(1, 1)]])
    expect(cache.size).toBe(1)
  })
  it('imports another texture, and a known texture presented with another description, separately', () => {
    cache.acquire(handle(1), texture)
    cache.acquire(handle(2), texture)
    cache.acquire(handle(1, 1), { ...texture, width: 8 })
    cache.acquire(handle(1, 2), { ...texture, pixelFormat: 'rgba' })
    expect(importTexture).toHaveBeenCalledTimes(4)
    expect(release).not.toHaveBeenCalled()
    expect(cache.size).toBe(4)
  })
  it('releases the handle before reporting an import Electron refuses', () => {
    importTexture.mockImplementationOnce(() => { throw new Error('Invalid ioSurface value') })
    expect(() => cache.acquire(handle(1), texture)).toThrow('Invalid ioSurface value')
    expect(release).toHaveBeenCalledExactlyOnceWith(handle(1))
    expect(cache.size).toBe(0)
    cache.acquire(handle(1, 1), texture)
    expect(importTexture).toHaveBeenCalledTimes(2)
  })
})

describe('idle imports', () => {
  it('drops an import once its frames settled and the idle time passed, releasing Main\'s reference after the renderer\'s newest token', () => {
    const first = cache.acquire(handle(1), texture)
    const second = cache.acquire(handle(1, 1), texture)
    first.delivered({ syncToken: 'first' })
    first.release()
    first.release()
    vi.advanceTimersByTime(IMPORT_IDLE_MS)
    // One frame of the texture is still unsettled.
    expect(imports[0]!.release).not.toHaveBeenCalled()
    second.delivered({ syncToken: 'second' })
    second.release()
    vi.advanceTimersByTime(IMPORT_IDLE_MS - 1)
    expect(imports[0]!.release).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(imports[0]!.setReleaseSyncToken).toHaveBeenCalledExactlyOnceWith({ syncToken: 'second' })
    expect(imports[0]!.release).toHaveBeenCalledOnce()
    expect(release).toHaveBeenLastCalledWith(handle(1))
    expect(cache.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('keeps an import whose texture is presented again before the idle time passes', () => {
    cache.acquire(handle(1), texture).release()
    vi.advanceTimersByTime(IMPORT_IDLE_MS / 2)
    const again = cache.acquire(handle(1, 1), texture)
    vi.advanceTimersByTime(IMPORT_IDLE_MS)
    expect(imports[0]!.release).not.toHaveBeenCalled()
    again.release()
    vi.advanceTimersByTime(IMPORT_IDLE_MS)
    expect(imports[0]!.release).toHaveBeenCalledOnce()
    expect(importTexture).toHaveBeenCalledOnce()
  })
  it('sweeps each idle import at its own expiry', () => {
    cache.acquire(handle(1), texture).release()
    vi.advanceTimersByTime(1000)
    cache.acquire(handle(2), texture).release()
    vi.advanceTimersByTime(IMPORT_IDLE_MS - 1000)
    expect(imports[0]!.release).toHaveBeenCalledOnce()
    expect(imports[1]!.release).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    expect(imports[1]!.release).toHaveBeenCalledOnce()
    expect(release.mock.calls).toEqual([[handle(1)], [handle(2)]])
  })
  it('releases without a token when the renderer never imported, and still releases when the token is refused', () => {
    cache.acquire(handle(1), texture).release()
    const lease = cache.acquire(handle(2), texture)
    lease.delivered({ syncToken: 'stale' })
    lease.release()
    imports[1]!.setReleaseSyncToken.mockImplementationOnce(() => { throw new Error('GPU lost') })
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.advanceTimersByTime(IMPORT_IDLE_MS)
    expect(imports[0]!.setReleaseSyncToken).not.toHaveBeenCalled()
    expect(imports[0]!.release).toHaveBeenCalledOnce()
    expect(imports[1]!.release).toHaveBeenCalledOnce()
    expect(error).toHaveBeenCalledOnce()
    error.mockRestore()
  })
})

describe('bounds', () => {
  it('drops the least recently used idle import to stay within the entry limit, never one in use', () => {
    const inUse = cache.acquire(handle(1), texture)
    for (let index = 2; index <= IMPORT_CACHE_ENTRIES; index++) cache.acquire(handle(index), texture).release()
    expect(cache.size).toBe(IMPORT_CACHE_ENTRIES)
    cache.acquire(handle(IMPORT_CACHE_ENTRIES + 1), texture)
    expect(cache.size).toBe(IMPORT_CACHE_ENTRIES)
    expect(imports[0]!.release).not.toHaveBeenCalled()
    expect(imports[1]!.release).toHaveBeenCalledOnce()
    expect(release).toHaveBeenCalledExactlyOnceWith(handle(2))
    inUse.release()
  })
  it('exceeds the entry limit while every import is in use', () => {
    const leases = Array.from({ length: IMPORT_CACHE_ENTRIES + 1 }, (_, index) => cache.acquire(handle(index + 1), texture))
    expect(cache.size).toBe(IMPORT_CACHE_ENTRIES + 1)
    expect(release).not.toHaveBeenCalled()
    for (const lease of leases) lease.release()
  })
})

describe('clear', () => {
  it('drops idle imports at once, cancels the sweep, and drops an import in use once its last frame settles', () => {
    const first = cache.acquire(handle(1), texture)
    const second = cache.acquire(handle(1, 1), texture)
    first.delivered({ syncToken: 'first' })
    cache.acquire(handle(2), texture).release()
    cache.clear()
    expect(imports[1]!.release).toHaveBeenCalledOnce()
    expect(imports[0]!.release).not.toHaveBeenCalled()
    expect(release.mock.calls).toEqual([[handle(1, 1)], [handle(2)]])
    expect(cache.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    // The retired import serves no later frame of its texture.
    const again = cache.acquire(handle(1, 2), texture)
    expect(again.imported).not.toBe(first.imported)
    first.release()
    expect(imports[0]!.release).not.toHaveBeenCalled()
    second.delivered({ syncToken: 'second' })
    second.release()
    expect(imports[0]!.setReleaseSyncToken).toHaveBeenCalledExactlyOnceWith({ syncToken: 'second' })
    expect(imports[0]!.release).toHaveBeenCalledOnce()
    expect(release).toHaveBeenLastCalledWith(handle(1))
    expect(vi.getTimerCount()).toBe(0)
    again.release()
  })
})
