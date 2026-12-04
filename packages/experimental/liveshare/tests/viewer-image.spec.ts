/**
 * Owner-side image read for a share reader: which local images a viewer page may load, and the
 * Connection result the viewer dispatch answers with.
 */

import { resolve as native } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { FsError } from '@deepseek-ai/dsh-fs'
import type { ShareRpcActor } from '@deepseek-ai/dsh-experimental-liveshare-protocol'
import {
  createViewerImageReader,
  markdownImageDestinations,
  referencedImagePath,
  sniffImageType,
  type ViewerImageReader,
} from '../src/host/viewer-image.ts'
import { createViewerDispatch } from '../src/host/viewer-dispatch.ts'

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')

describe('image references in Markdown', () => {
  it('reads inline image destinations, with or without angle brackets and titles', () => {
    expect(markdownImageDestinations([
      'see ![chart](/tmp/chart.png) and ![a \\] b](<./my plot.png> "title")',
      '',
      '[a link](/tmp/link.png) is not an image; ![](relative/x.png "t")',
      '',
      '![empty](<>) names nothing',
    ].join('\n'))).toEqual(['/tmp/chart.png', './my plot.png', 'relative/x.png'])
  })

  it('grants nothing for image syntax the page shows as text', () => {
    expect(markdownImageDestinations([
      'inline `![x](/private/a.png)` code and an escaped \\![x](/private/b.png)',
      '',
      '```',
      '![x](/private/c.png)',
      '```',
      '',
      '    ![x](/private/d.png)',
      '',
      'math $![x](/private/e.png)$ stays math',
    ].join('\n'))).toEqual([])
  })

  it('keeps balanced parentheses in a destination', () => {
    expect(markdownImageDestinations('![x](/tmp/chart(1).png)')).toEqual(['/tmp/chart(1).png'])
  })

  it('resolves a reference image through its definition, and not an undefined one', () => {
    expect(markdownImageDestinations([
      '![chart][c] and ![missing][m] and ![empty][e]',
      '',
      '[c]: /tmp/ref.png',
      '[e]: <>',
      '[C]: /tmp/second-definition-is-ignored.png',
    ].join('\n'))).toEqual(['/tmp/ref.png'])
  })

  it('reads a standalone local image whose path has bare spaces, as the page does', () => {
    expect(markdownImageDestinations('![shot](/Users/me/Screen Shot 1.png)')).toEqual(['/Users/me/Screen Shot 1.png'])
    expect(markdownImageDestinations('![shot](./plots/my plot.webp)')).toEqual(['./plots/my plot.webp'])
    // Not alone in its paragraph, not an image extension, escaped, or without a space: the page shows text.
    expect(markdownImageDestinations('see ![shot](/Users/me/Screen Shot 1.png)')).toEqual([])
    expect(markdownImageDestinations('![doc](/Users/me/my notes.txt)')).toEqual([])
    expect(markdownImageDestinations('\\![shot](/Users/me/Screen Shot.png)')).toEqual([])
    // A character reference is ordinary CommonMark destination syntax, so that one is an image.
    expect(markdownImageDestinations('![shot](/Users/me/Screen&#32;Shot.png)')).toEqual(['/Users/me/Screen Shot.png'])
    expect(markdownImageDestinations('![shot](https://cdn.example/a b.png)')).toEqual([])
  })

  it('resolves a destination the way the page decodes it', () => {
    expect(referencedImagePath('/tmp/a%20b.png?x=1#frag', undefined)).toBe(native('/tmp/a b.png'))
    expect(referencedImagePath('/tmp/../tmp/c.png', undefined)).toBe(native('/tmp/c.png'))
    expect(referencedImagePath('plots/d.png', '/work')).toBe(native('/work/plots/d.png'))
    expect(referencedImagePath('plots/d.png', undefined)).toBeUndefined()
    expect(referencedImagePath('https://example.com/e.png', '/work')).toBeUndefined()
    expect(referencedImagePath('//server/share/f.png', '/work')).toBeUndefined()
    expect(referencedImagePath('/tmp/bad%escape.png', undefined)).toBeUndefined()
    expect(referencedImagePath('?only-query', '/work')).toBeUndefined()
  })

  it('recognizes raster images by their leading bytes and nothing else', () => {
    const ascii = (text: string, tail: number[] = []): Uint8Array => Uint8Array.from(Array.from(text, c => c.charCodeAt(0)).concat(tail))
    expect(sniffImageType(PNG)).toBe('image/png')
    expect(sniffImageType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(sniffImageType(ascii('GIF89a'))).toBe('image/gif')
    expect(sniffImageType(ascii('GIF87a'))).toBe('image/gif')
    expect(sniffImageType(ascii('RIFF\u0000\u0000\u0000\u0000WEBP'))).toBe('image/webp')
    expect(sniffImageType(ascii('\u0000\u0000\u0000\u0000ftypavif'))).toBe('image/avif')
    expect(sniffImageType(SVG)).toBeUndefined()
    expect(sniffImageType(ascii('RIFF\u0000\u0000\u0000\u0000WAVE'))).toBeUndefined()
    expect(sniffImageType(new Uint8Array())).toBeUndefined()
  })
})

interface Fixture {
  readonly read: ViewerImageReader
  readonly fs: { resolve: ReturnType<typeof vi.fn>; stat: ReturnType<typeof vi.fn>; readBytes: ReturnType<typeof vi.fn> }
  readonly disposed: string[]
  readonly observed: string[]
}

/** One assistant message event whose content is the given blocks. */
function assistant(...content: unknown[]): { type: string; data: unknown } {
  return { type: 'assistant/message', data: { message: { role: 'assistant', content } } }
}

function fixture(
  sessions: Record<string, { readonly cwd?: string; readonly workingDirectory?: string | null; readonly events: readonly unknown[] }>,
  options: { readonly omit?: 'sessionQuery' | 'fs' | 'attachments'; readonly bytes?: Uint8Array; readonly maxImageBytes?: number } = {},
): Fixture {
  const disposed: string[] = []
  const observed: string[] = []
  const fs = {
    resolve: vi.fn(async (path: string) => ({ path })),
    stat: vi.fn(async () => ({ type: 'file', size: (options.bytes ?? PNG).byteLength, version: 'v1' })),
    readBytes: vi.fn(async () => options.bytes ?? PNG),
  }
  const services = new Map<string, unknown>(Object.entries({
    sessionQuery: {
      observeSession: vi.fn(async (sessionId: string) => {
        observed.push(sessionId)
        const session = sessions[sessionId]
        if (session === undefined) throw new Error(`unknown session ${sessionId}`)
        return {
          header: session.cwd === undefined ? {} : { cwd: session.cwd },
          events: session.events,
          ...session.workingDirectory === undefined ? {} : { projections: { values: { workingDirectory: session.workingDirectory } } },
          [Symbol.dispose]: () => { disposed.push(sessionId) },
        }
      }),
    },
    fs,
    attachments: { imageLimits: { maxImageBytes: options.maxImageBytes ?? 1024 } },
  }).filter(([name]) => name !== options.omit))
  const ctx: Pick<Context, 'get'> = { get: ((name: string) => services.get(name)) as Context['get'] }
  return { read: createViewerImageReader(ctx as never), fs, disposed, observed }
}

const SHOWN = { 'source': { cwd: '/work', events: [assistant({ type: 'text', text: 'Here: ![chart](/tmp/chart.png) and ![rel](plots/r.png)' })] } }

describe('reading one shared image', () => {
  it('resolves a relative image from the Session\u2019s current working directory, as the page does', async () => {
    const moved = fixture({ source: { cwd: '/old', workingDirectory: '/new', events: [assistant({ type: 'text', text: '![x](chart.png)' })] } })
    await expect(moved.read(['source'], native('/new/chart.png'))).resolves.toMatchObject({ ok: true })
    await expect(moved.read(['source'], native('/old/chart.png'))).resolves.toMatchObject({ ok: false, code: 'liveshare/image-not-referenced' })
    // Without a projected directory the page uses the header's directory, and so does this read.
    const unprojected = fixture({ source: { cwd: '/old', workingDirectory: null, events: [assistant({ type: 'text', text: '![x](chart.png)' })] } })
    await expect(unprojected.read(['source'], native('/old/chart.png'))).resolves.toMatchObject({ ok: true })
  })


  it('serves an image an assistant message of a visible Session shows', async () => {
    const f = fixture(SHOWN)
    await expect(f.read(['source'], '/tmp/chart.png')).resolves.toEqual({
      ok: true, value: { contentType: 'image/png', base64: Buffer.from(PNG).toString('base64') },
    })
    await expect(f.read(['source'], '/work/plots/r.png')).resolves.toMatchObject({ ok: true })
    expect(f.fs.readBytes).toHaveBeenLastCalledWith({ path: native('/work/plots/r.png') }, undefined, 1024)
    expect(f.disposed).toEqual(['source', 'source'])
  })

  it('stops at the first Session that shows the image and reads later ones only when needed', async () => {
    const f = fixture({ ...SHOWN, other: { events: [] } })
    await f.read(['source', 'other'], '/tmp/chart.png')
    expect(f.observed).toEqual(['source'])
    await f.read(['other', 'source'], '/tmp/chart.png')
    expect(f.observed).toEqual(['source', 'other', 'source'])
  })

  it('refuses a path no assistant image shows, including one only a user, link, or tool mentions', async () => {
    const f = fixture({
      source: {
        events: [
          { type: 'user/message', data: { message: { content: [{ type: 'text', text: '![x](/etc/secret.png)' }] } } },
          assistant({ type: 'text', text: '[link](/etc/secret.png)' }, { type: 'reasoning', text: '![x](/etc/secret.png)' }),
          { type: 'assistant/message', data: { message: { content: 'not blocks' } } },
          { type: 'assistant/message' },
        ],
      },
    })
    await expect(f.read(['source'], '/etc/secret.png')).resolves.toMatchObject({ ok: false, code: 'liveshare/image-not-referenced' })
    await expect(f.read([], '/etc/secret.png')).resolves.toMatchObject({ ok: false, code: 'liveshare/image-not-referenced' })
    expect(f.fs.resolve).not.toHaveBeenCalled()
  })

  it('refuses a request that names no absolute path before reading any Session', async () => {
    const f = fixture(SHOWN)
    for (const path of ['', 'tmp/chart.png', '/tmp/a\0.png']) {
      await expect(f.read(['source'], path)).resolves.toMatchObject({ ok: false, code: 'liveshare/image-invalid' })
    }
    expect(f.observed).toEqual([])
  })

  it('refuses every read on an owner that composes no Session query, filesystem, or image limit', async () => {
    for (const omit of ['sessionQuery', 'fs', 'attachments'] as const) {
      await expect(fixture(SHOWN, { omit }).read(['source'], '/tmp/chart.png'))
        .resolves.toMatchObject({ ok: false, code: 'liveshare/image-unavailable' })
    }
  })

  it('serves only raster image bytes, whatever the extension says', async () => {
    const f = fixture(SHOWN, { bytes: SVG })
    await expect(f.read(['source'], '/tmp/chart.png')).resolves.toMatchObject({ ok: false, code: 'liveshare/image-unsupported' })
  })

  it('refuses a missing file, a directory, and a file over the owner image limit', async () => {
    const f = fixture(SHOWN)
    f.fs.stat.mockResolvedValueOnce(undefined)
    await expect(f.read(['source'], '/tmp/chart.png')).resolves.toMatchObject({ ok: false, code: 'liveshare/image-not-found' })
    f.fs.stat.mockResolvedValueOnce({ type: 'directory', version: 'v' })
    await expect(f.read(['source'], '/tmp/chart.png')).resolves.toMatchObject({ ok: false, code: 'liveshare/image-not-found' })
    f.fs.stat.mockResolvedValueOnce({ type: 'file', size: 1025, version: 'v' })
    await expect(f.read(['source'], '/tmp/chart.png')).resolves.toMatchObject({ ok: false, code: 'liveshare/image-too-large' })
    f.fs.stat.mockResolvedValueOnce({ type: 'file', size: 1024, version: 'v' })
    await expect(f.read(['source'], '/tmp/chart.png')).resolves.toMatchObject({ ok: true })
    f.fs.stat.mockResolvedValueOnce({ type: 'file', version: 'v' })
    f.fs.readBytes.mockRejectedValueOnce(new FsError('grew', 'FS_TOO_LARGE'))
    await expect(f.read(['source'], '/tmp/chart.png')).resolves.toMatchObject({ ok: false, code: 'liveshare/image-too-large' })
    f.fs.resolve.mockRejectedValueOnce(new FsError('gone', 'FS_NOT_FOUND'))
    await expect(f.read(['source'], '/tmp/chart.png')).resolves.toMatchObject({ ok: false, code: 'liveshare/image-not-found' })
  })

  it('lets a cancellation and an unexpected failure reach the caller', async () => {
    const f = fixture(SHOWN)
    const aborted = new FsError('aborted', 'FS_ABORTED')
    f.fs.readBytes.mockRejectedValueOnce(aborted)
    await expect(f.read(['source'], '/tmp/chart.png')).rejects.toBe(aborted)
    const broken = new Error('disk')
    f.fs.stat.mockRejectedValueOnce(broken)
    await expect(f.read(['source'], '/tmp/chart.png')).rejects.toBe(broken)
  })

  it('passes the caller signal to every read it makes', async () => {
    const f = fixture(SHOWN)
    const signal = new AbortController().signal
    await f.read(['source'], '/tmp/chart.png', signal)
    expect(f.fs.resolve).toHaveBeenCalledWith(native('/tmp/chart.png'), { signal })
    expect(f.fs.stat).toHaveBeenCalledWith({ path: native('/tmp/chart.png') }, signal)
    expect(f.fs.readBytes).toHaveBeenCalledWith({ path: native('/tmp/chart.png') }, signal, 1024)
  })
})

const viewer: ShareRpcActor = { providerId: 'mock', tenantId: 'tenant', subjectId: 'alice' }
const other: ShareRpcActor = { providerId: 'mock', tenantId: 'tenant', subjectId: 'bob' }

function dispatchWith(readImage: ViewerImageReader | undefined, refusal?: unknown, withForks = true) {
  const handler = { fetch: vi.fn() }
  const forks = {
    listForShare: vi.fn(() => [
      { childSessionId: 'mine', creator: viewer },
      { childSessionId: 'theirs', creator: other },
    ]),
  }
  const deps = {
    connection: { createSharedFetchHandler: vi.fn(() => handler) },
    sharedSessionIds: vi.fn(() => ['source']),
    ...(withForks ? { forks } : {}),
    ...(readImage === undefined ? {} : { readImage }),
  }
  const lifecycle = {
    shareRefusal: vi.fn(() => refusal),
    refreshAdmission: vi.fn(async () => {}),
    beginCall: vi.fn(() => ({ call: true })),
    endCall: vi.fn(),
    streamOf: vi.fn(() => undefined),
    openingOf: vi.fn(() => undefined),
  }
  const dispatch = createViewerDispatch({ deps, lifecycle, fork: () => ({}) } as never)
  return { dispatch, handler }
}

const imageCall = (payload: unknown) => ({
  op: 'call' as const,
  path: '/api/liveshareViewer/image',
  body: { type: 'client-request', rpcId: 'rpc-7', method: 'liveshareViewer/image', payload },
})

describe('the viewer image call', () => {
  beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}) })
  afterEach(() => { vi.restoreAllMocks() })

  it('answers from the shared sources and the reader\u2019s own forks, never the owner gateway', async () => {
    const readImage = vi.fn<ViewerImageReader>(async () => ({ ok: true, value: { contentType: 'image/png', base64: 'AA==' } }))
    const { dispatch, handler } = dispatchWith(readImage)
    const signal = new AbortController().signal
    await expect(dispatch.answer('share-1', imageCall({ path: '/tmp/chart.png' }), viewer, signal)).resolves.toEqual({
      status: 200,
      body: { type: 'server-response', rpcId: 'rpc-7', result: { ok: true, value: { contentType: 'image/png', base64: 'AA==' } } },
    })
    expect(readImage).toHaveBeenCalledWith(['source', 'mine'], '/tmp/chart.png', expect.any(AbortSignal))
    expect(handler.fetch).not.toHaveBeenCalled()
  })

  it('carries a refusal as the Connection failure the page reports', async () => {
    const readImage = vi.fn<ViewerImageReader>(async () => ({ ok: false, code: 'liveshare/image-not-referenced', message: 'no' }))
    const { dispatch } = dispatchWith(readImage)
    await expect(dispatch.answer('share-1', { ...imageCall('not a payload'), body: 'not an envelope' }, viewer)).resolves.toEqual({
      status: 200,
      body: { type: 'server-response', rpcId: '', result: { ok: false, error: { code: 'liveshare/image-not-referenced', message: 'no', details: {} } } },
    })
    expect(readImage).toHaveBeenCalledWith(['source', 'mine'], '', expect.any(AbortSignal))
  })

  it('reads only the shared sources on an owner that records no forks', async () => {
    const readImage = vi.fn<ViewerImageReader>(async () => ({ ok: false, code: 'liveshare/image-not-found', message: 'no' }))
    const { dispatch } = dispatchWith(readImage, undefined, false)
    await dispatch.answer('share-1', imageCall({ path: '/tmp/chart.png' }), viewer)
    expect(readImage).toHaveBeenCalledWith(['source'], '/tmp/chart.png', expect.any(AbortSignal))
  })

  it('refuses every image read on an owner without the image reader', async () => {
    const { dispatch } = dispatchWith(undefined)
    await expect(dispatch.answer('share-1', imageCall({ path: '/tmp/chart.png' }), viewer)).resolves.toMatchObject({
      body: { result: { ok: false, error: { code: 'liveshare/image-unavailable' } } },
    })
  })

  it('reads nothing for a share that no longer serves the reader', async () => {
    const readImage = vi.fn<ViewerImageReader>()
    const stopped = { status: 403, body: { error: 'share-stopped' } }
    const { dispatch } = dispatchWith(readImage, stopped)
    await expect(dispatch.answer('share-1', imageCall({ path: '/tmp/chart.png' }), viewer)).resolves.toEqual(stopped)
    expect(readImage).not.toHaveBeenCalled()
  })
})
