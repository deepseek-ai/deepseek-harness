/**
 * Main's Electron imports of Host textures, kept across frames. A Host presents a few textures in rotation, so Main
 * imports each texture once and transfers that import for every later frame of it; Chromium's GPU process then keeps
 * one shared image per texture instead of creating and destroying one per frame.
 */
import type { SharedTextureIngressBindings } from './ingress.ts'

/** Main-local texture handle in Electron's platform form. */
type SharedTextureNativeHandle = { ioSurface: Buffer } | { ntHandle: Buffer }

/** Pixel description a frame declares for its texture. */
export interface CachedTextureInfo {
  width: number
  height: number
  pixelFormat: 'bgra' | 'rgba'
}

/** One cached import lent to one frame. */
export interface SharedTextureImportLease {
  /** Main's import, transferable to the renderer for as long as the lease lasts. */
  readonly imported: Electron.SharedTextureImportedSubtle
  /**
   * Record the renderer's creation sync token for its import of this transfer; Main's own reference is released no
   * earlier than that token is fulfilled, so the GPU process never destroys the image under a renderer import.
   * @param token - The renderer's report for the frame this lease serves.
   */
  delivered(token: Electron.SharedTextureSyncToken): void
  /** The frame settled: Main's import may be released once nothing else uses it. Repeated calls do nothing. */
  release(): void
}

/** How long an import stays after its last frame settled, so a stream that pauses briefly keeps its imports. */
export const IMPORT_IDLE_MS = 3000
/** Imports kept at once; beyond them the least recently used idle import goes first. */
export const IMPORT_CACHE_ENTRIES = 32

interface Entry {
  /** Main-local handle of the texture, kept to identify later frames of it. */
  readonly handle: Buffer
  readonly texture: CachedTextureInfo
  readonly imported: Electron.SharedTextureImportedSubtle
  /** Frames of this texture not yet settled. */
  leased: number
  lastUsed: number
  /** Newest renderer creation sync token for a transfer of this import. */
  token: Electron.SharedTextureSyncToken | undefined
  /** Left the cache at {@link SharedTextureImportCache.clear} with frames unsettled; dropped once the last settles. */
  retired: boolean
}

/** Electron's handle form for a delivered Main-local handle. */
function nativeHandle(handle: Buffer): SharedTextureNativeHandle {
  return process.platform === 'win32' ? { ntHandle: handle } : { ioSurface: handle }
}

function sameTexture(entry: Entry, texture: CachedTextureInfo): boolean {
  return entry.texture.width === texture.width && entry.texture.height === texture.height
    && entry.texture.pixelFormat === texture.pixelFormat
}

/**
 * Imports of one ingress, identified by the textures their handles name. Every delivered handle passed to
 * {@link acquire} belongs to the cache from then on: a handle of a texture already imported is released at once, a
 * handle of a new texture stays with its entry until that entry is dropped, and a handle whose import fails is released
 * before the failure propagates. An entry is dropped once no frame of it is unsettled and {@link IMPORT_IDLE_MS} passed
 * since its last frame settled, when the least recently used idle entry makes room beyond
 * {@link IMPORT_CACHE_ENTRIES}, and at {@link clear}, where an entry with unsettled frames waits for their settlement.
 */
export class SharedTextureImportCache {
  private readonly entries: Entry[] = []
  private sweep: ReturnType<typeof setTimeout> | undefined

  /**
   * @param bindings - The ingress addon that compares and releases Main-local handles.
   * @param importTexture - Electron's import, which throws for a handle it cannot import.
   */
  constructor(
    private readonly bindings: Pick<SharedTextureIngressBindings, 'sameTexture' | 'release'>,
    private readonly importTexture: (info: Electron.SharedTextureImportTextureInfo) => Electron.SharedTextureImportedSubtle,
  ) {}

  /** Imports frames may reuse now, idle or in use. */
  get size(): number { return this.entries.length }

  /**
   * Lend the import of the texture `handle` names, importing it first when it is unknown.
   * @param handle - Delivered Main-local handle, which the cache owns from now on.
   * @param texture - The frame's pixel description; a known texture presented with another description is imported again.
   * @returns The lease; throws Electron's import error after releasing `handle`.
   */
  acquire(handle: Buffer, texture: CachedTextureInfo): SharedTextureImportLease {
    let entry = this.entries.find(candidate => sameTexture(candidate, texture) && this.bindings.sameTexture(candidate.handle, handle))
    if (entry !== undefined) {
      this.bindings.release(handle)
    } else {
      let imported: Electron.SharedTextureImportedSubtle
      try {
        imported = this.importTexture({
          handle: nativeHandle(handle),
          pixelFormat: texture.pixelFormat,
          codedSize: { width: texture.width, height: texture.height },
          colorSpace: { primaries: 'bt709', transfer: 'srgb', matrix: 'rgb', range: 'full' },
        })
      } catch (error) {
        this.bindings.release(handle)
        throw error
      }
      this.evictBeyondLimit()
      entry = { handle, texture, imported, leased: 0, lastUsed: 0, token: undefined, retired: false }
      this.entries.push(entry)
    }
    const held = entry
    held.leased++
    held.lastUsed = Date.now()
    let released = false
    return {
      imported: held.imported,
      delivered(token) { held.token = token },
      release: () => {
        if (released) return
        released = true
        held.leased--
        held.lastUsed = Date.now()
        if (held.leased !== 0) return
        if (held.retired) this.drop(held)
        else this.scheduleSweep(IMPORT_IDLE_MS)
      },
    }
  }

  /**
   * Drop every idle import at once and retire the rest: a retired import serves no later frame and is dropped once its
   * last frame settles, so a renderer still importing a transfer of it never finds the texture destroyed. A caller whose
   * renderer references are unobservable settles their frames first, so their imports drop here.
   */
  clear(): void {
    if (this.sweep !== undefined) {
      clearTimeout(this.sweep)
      this.sweep = undefined
    }
    for (const entry of this.entries.splice(0)) {
      if (entry.leased === 0) this.drop(entry)
      else entry.retired = true
    }
  }

  /** Make room for one more entry by dropping the least recently used idle one; entries in use all stay. */
  private evictBeyondLimit(): void {
    if (this.entries.length < IMPORT_CACHE_ENTRIES) return
    let victim: Entry | undefined
    for (const entry of this.entries) {
      if (entry.leased === 0 && (victim === undefined || entry.lastUsed < victim.lastUsed)) victim = entry
    }
    if (victim === undefined) return
    this.entries.splice(this.entries.indexOf(victim), 1)
    this.drop(victim)
  }

  private scheduleSweep(delayMs: number): void {
    if (this.sweep !== undefined) return
    this.sweep = setTimeout(() => {
      this.sweep = undefined
      this.sweepIdle()
    }, delayMs)
    this.sweep.unref()
  }

  /** Drop entries idle for {@link IMPORT_IDLE_MS}; an entry idle for less keeps a sweep scheduled for its expiry. */
  private sweepIdle(): void {
    const now = Date.now()
    let soonest: number | undefined
    for (const entry of [...this.entries]) {
      if (entry.leased !== 0) continue
      const remaining = entry.lastUsed + IMPORT_IDLE_MS - now
      if (remaining <= 0) {
        this.entries.splice(this.entries.indexOf(entry), 1)
        this.drop(entry)
      } else if (soonest === undefined || remaining < soonest) {
        soonest = remaining
      }
    }
    if (soonest !== undefined) this.scheduleSweep(soonest)
  }

  /** Release Main's reference after the renderer's newest import of it is fulfilled, then the handle. */
  private drop(entry: Entry): void {
    try {
      if (entry.token !== undefined) entry.imported.setReleaseSyncToken(entry.token)
    } catch (error) {
      // The GPU process that issued the token is gone; releasing without it is then safe.
      console.error('Shared-texture release sync token was refused', error)
    }
    entry.imported.release()
    this.bindings.release(entry.handle)
  }
}
