/**
 * The upload stage : `POST /v2/{groups|users}/{id}/files`, the `file_type` mapping and the TTL
 * that lets the core cache a `file_info` per chat. Every request is answered by a stubbed transport.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { createThreadChat, PlatformError, ResourceRef, Satori, type PrepareContext } from '@deepseek-ai/cordis-plugin-im-core'
import QQBot, {
  Config,
  MEDIA_IMAGES_SCOPE,
  uploadFileName,
  uploadFileType,
  uploadResource,
  type QQConfig,
} from '@deepseek-ai/cordis-plugin-im-adapter-qq'

const GROUP = 'group:FBB1D91204242AAB8B61A0179A6245B0'
const DIRECT = 'user:DD8246C68EC19CAF8D2AA76941180EA4'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** One request the adapter made (the token call is not recorded). */
interface Call {
  url: string
  method: string | undefined
  data: any
  signal: AbortSignal | undefined
}

/** An answer body or status of the scripted platform. */
interface Answer {
  status?: number
  body?: unknown
}

/** Mount the adapter on a context whose only transport is the scripted `http/fetch` hook. */
async function mount(answer: (call: Call) => Answer = () => ({ body: { file_info: 'FILE_INFO', ttl: 3600 } })) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  const calls: Call[] = []
    // Contextual typing gives the hook the http package's own request init (undici), so the stub stays exact.
  ctx.on('http/fetch', async (url, init) => {
    const href = String(url)
    if (href.startsWith('https://bots.qq.com/')) {
      return new Response(JSON.stringify({ access_token: 'access-token', expires_in: 7200 }), { status: 200 })
    }
    const call: Call = {
      url: href,
      method: init.method,
      data: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
      signal: init.signal ?? undefined,
    }
    calls.push(call)
    const result = answer(call)
    return new Response(result.body === undefined ? null : JSON.stringify(result.body), { status: result.status ?? 200 })
  })
  const config: QQConfig = Config({ appId: '102106848', secret: 'secret', transport: 'none' } as QQConfig)
  await ctx.plugin(QQBot, config)
  const bot = ctx.bots[0] as QQBot
  return { ctx, bot, calls }
}

/** The prepare context the core hands to `upload`; only `fetch` is exercised by a scripted source. */
function createPrepareContext(
  fetch: PrepareContext['fetch'] = async () => ({ data: new Uint8Array([104, 105]) }),
): PrepareContext {
  return {
    target: { chat: { id: GROUP, type: 'group' } },
    signal: new AbortController().signal,
    fetch,
    cache: { get: () => undefined, set: () => {} },
  }
}

describe('uploadFileType', () => {
  it('uploads images as images', () => {
    expect(uploadFileType(new ResourceRef('image', 'https://example.com/a.png'))).toEqual({ fileType: 1, downgraded: false })
  })

  it('uploads MP4 video as video, by MIME or by extension', () => {
    expect(uploadFileType(new ResourceRef('video', 'https://example.com/clip', { mime: 'video/mp4' })))
      .toEqual({ fileType: 2, downgraded: false })
    expect(uploadFileType(new ResourceRef('video', 'https://example.com/clip.MP4')))
      .toEqual({ fileType: 2, downgraded: false })
  })

  it('uploads any other video as a plain file', () => {
    expect(uploadFileType(new ResourceRef('video', 'https://example.com/clip.mov', { mime: 'video/quicktime' })))
      .toEqual({ fileType: 4, downgraded: true })
  })

  it('uploads SILK voice as voice, by MIME or by extension', () => {
    expect(uploadFileType(new ResourceRef('audio', 'https://example.com/a', { mime: 'audio/silk' })))
      .toEqual({ fileType: 3, downgraded: false })
    expect(uploadFileType(new ResourceRef('audio', 'https://example.com/a.silk?x=1')))
      .toEqual({ fileType: 3, downgraded: false })
  })

  it('uploads any other audio as a plain file instead of transcoding', () => {
    expect(uploadFileType(new ResourceRef('audio', 'https://example.com/a.mp3', { mime: 'audio/mpeg' })))
      .toEqual({ fileType: 4, downgraded: true })
  })

  it('uploads a file as a file', () => {
    expect(uploadFileType(new ResourceRef('file', 'https://example.com/report.pdf', { name: 'report.pdf' })))
      .toEqual({ fileType: 4, downgraded: false })
  })

  it('uses the MIME type a fetch discovered when the resource carries none', () => {
    const audio = new ResourceRef('audio', 'base64:AAAA')
    expect(uploadFileType(audio)).toEqual({ fileType: 4, downgraded: true })
    expect(uploadFileType(audio, 'audio/silk; codecs=silk')).toEqual({ fileType: 3, downgraded: false })
    // The element's own hint wins over what the fetch reports.
    expect(uploadFileType(new ResourceRef('audio', 'base64:AAAA', { mime: 'audio/silk' }), 'audio/mpeg'))
      .toEqual({ fileType: 3, downgraded: false })
  })
})

describe('uploadFileName', () => {
  it('prefers the explicit file name for file, audio and video resources', () => {
    expect(uploadFileName(new ResourceRef('file', 'data:application/octet-stream;base64,AA==', {
      name: '2026_实验报告.pdf',
    }))).toBe('2026_实验报告.pdf')
    expect(uploadFileName(new ResourceRef('audio', 'data:audio/mpeg;base64,AA==', { name: 'dir/voice.mp3' })))
      .toBe('voice.mp3')
  })

  it('falls back to Content-Disposition, file: URL basename, then MIME', () => {
    expect(uploadFileName(new ResourceRef('file', 'satori:lark/app/files/f1'), 'report.docx', 'application/octet-stream'))
      .toBe('report.docx')
    expect(uploadFileName(new ResourceRef('file', 'file:///tmp/my%20%E6%8A%A5%E5%91%8A.pdf')))
      .toBe('my 报告.pdf')
    expect(uploadFileName(new ResourceRef('file', 'file:///tmp/%ZZ.pdf')))
      .toBe('%ZZ.pdf')
    expect(uploadFileName(new ResourceRef('file', 'file:///')))
      .toBe('file')
    expect(uploadFileName(new ResourceRef('file', 'https://example.com/files/'), undefined, 'application/pdf'))
      .toBe('file.pdf')
    expect(uploadFileName(new ResourceRef('file', 'not-a-url')))
      .toBe('file')
    expect(uploadFileName(new ResourceRef('file', 'data:application/pdf;base64,AA=='), undefined, 'application/pdf'))
      .toBe('file.pdf')
    expect(uploadFileName(new ResourceRef('file', 'data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,AA==')))
      .toBe('file')
  })

  it('sanitizes control characters, path separators and dot segments', () => {
    expect(uploadFileName(new ResourceRef('file', 'data:application/pdf;base64,AA==', { name: 'a\nb\x7f.pdf' })))
      .toBe('ab.pdf')
    expect(uploadFileName(new ResourceRef('file', 'data:application/pdf;base64,AA==', { name: ' \r\n\t ' }), undefined, 'application/pdf'))
      .toBe('file.pdf')
    expect(uploadFileName(new ResourceRef('file', 'data:application/pdf;base64,AA==', { name: '..' }), undefined, 'application/pdf'))
      .toBe('file.pdf')
    expect(uploadFileName(new ResourceRef('file', 'data:application/pdf;base64,AA==', { name: '///' }), undefined, 'application/pdf'))
      .toBe('file.pdf')
  })

  it('ignores prose alt captions on images and prefers file names with extensions', () => {
    expect(uploadFileName(new ResourceRef('image', 'satori:lark/app/img/1', { name: 'alt' }), 'shot.webp', 'image/webp'))
      .toBe('shot.webp')
    expect(uploadFileName(new ResourceRef('image', 'file:///tmp/submit-result.png', { name: '提交结果截图' }), 'shot', 'image/png'))
      .toBe('submit-result.png')
    expect(uploadFileName(new ResourceRef('image', 'data:image/png;base64,AA==', { name: '表单截图' }), undefined, 'image/png'))
      .toBe('image.png')
    expect(uploadFileName(new ResourceRef('image', 'data:image/jpeg;base64,AA==', { name: 'photo.jpg' }), undefined, 'image/jpeg'))
      .toBe('photo.jpg')
    expect(uploadFileName(new ResourceRef('image', 'data:image/png;base64,AA==', { name: '.png' }), undefined, 'image/png'))
      .toBe('image.png')
    expect(uploadFileName(new ResourceRef('image', 'base64:AA==')))
      .toBe('image.png')
  })
})

describe('uploadResource', () => {
  it('lets the platform download a remote source and caches the answered key', async () => {
    const { bot, calls } = await mount()
    const ref = new ResourceRef('image', 'https://example.com/a.png', { mime: 'image/png' })
    const before = Date.now()
    const resolved = await uploadResource(bot, ref, GROUP, createPrepareContext())
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      url: 'https://api.sgroup.qq.com/v2/groups/FBB1D91204242AAB8B61A0179A6245B0/files',
      method: 'POST',
      data: { file_type: 1, url: 'https://example.com/a.png', srv_send_msg: false },
    })
    expect(resolved.key).toBe('FILE_INFO')
    expect(resolved.extra).toEqual({ fileType: 1, kind: 'image', downgraded: false })
    // `ttl: 3600` seconds is the expiry the core caches the key for.
    expect(resolved.expiresAt).toBeGreaterThanOrEqual(before + 3_600_000)
    expect(resolved.expiresAt).toBeLessThanOrEqual(Date.now() + 3_600_000)
  })

  it('uploads a C2C key on the users route', async () => {
    const { bot, calls } = await mount()
    await uploadResource(bot, new ResourceRef('file', 'https://example.com/r.pdf'), DIRECT, createPrepareContext())
    expect(calls[0]!.url).toBe('https://api.sgroup.qq.com/v2/users/DD8246C68EC19CAF8D2AA76941180EA4/files')
  })

  it('fetches any other source and sends it as base64 file_data with file_name', async () => {
    const { bot, calls } = await mount()
    const fetched: string[] = []
    const signal = new AbortController().signal
    const ctx = createPrepareContext(async (src) => {
      fetched.push(src)
      return { data: new Uint8Array([104, 105]), mime: 'image/png' }
    })
    ctx.signal = signal
    const resolved = await uploadResource(bot, new ResourceRef('image', 'data:image/png;base64,aGk='), GROUP, ctx)
    expect(fetched).toEqual(['data:image/png;base64,aGk='])
    expect(calls[0]!.data).toEqual({ file_type: 1, file_data: 'aGk=', file_name: 'image.png', srv_send_msg: false })
    // The upload carries the cancellation of the prepare stage.
    expect(calls[0]!.signal).toBeDefined()
    expect(resolved.key).toBe('FILE_INFO')
  })

  it('sends file_name on file_data document uploads so QQ does not label them 未命名', async () => {
    const { bot, calls } = await mount()
    const ctx = createPrepareContext(async () => ({
      data: new Uint8Array([104, 105]),
      mime: 'application/octet-stream',
    }))
    await uploadResource(
      bot,
      new ResourceRef('file', 'data:application/octet-stream;base64,aGk=', { name: '实验报告.pdf' }),
      DIRECT,
      ctx,
    )
    expect(calls[0]!.data).toEqual({
      file_type: 4,
      file_data: 'aGk=',
      file_name: '实验报告.pdf',
      srv_send_msg: false,
    })
  })

  it('forwards explicit file_name on remote file URL uploads', async () => {
    const { bot, calls } = await mount()
    await uploadResource(
      bot,
      new ResourceRef('file', 'https://example.com/download?id=1', { name: 'report.pdf' }),
      DIRECT,
      createPrepareContext(),
    )
    expect(calls[0]!.data).toEqual({
      file_type: 4,
      url: 'https://example.com/download?id=1',
      file_name: 'report.pdf',
      srv_send_msg: false,
    })
  })

  it('reports a SILK-less voice upload as a file', async () => {
    const { bot, calls } = await mount()
    const resolved = await uploadResource(bot, new ResourceRef('audio', 'https://example.com/a.mp3'), GROUP, createPrepareContext())
    expect(calls[0]!.data).toMatchObject({ file_type: 4 })
    expect(resolved.extra).toEqual({ fileType: 4, kind: 'audio', downgraded: true })
  })

  it('keeps a key without an expiry when the platform answers no ttl', async () => {
    const { bot } = await mount(() => ({ body: { file_info: 'FOREVER' } }))
    const resolved = await uploadResource(bot, new ResourceRef('image', 'https://example.com/a.png'), GROUP, createPrepareContext())
    expect(resolved).toEqual({ key: 'FOREVER', extra: { fileType: 1, kind: 'image', downgraded: false } })
  })

  it('rejects a scope that is not a chat id without calling the platform', async () => {
    const { bot, calls } = await mount()
    const error = await uploadResource(bot, new ResourceRef('image', 'https://example.com/a.png'), 'oc_chat', createPrepareContext())
      .catch(error => error)
    expect(error).toBeInstanceOf(PlatformError)
    expect(error).toMatchObject({ kind: 'invalid', published: 'no' })

    const threadScope = await uploadResource(bot, new ResourceRef('image', 'https://example.com/a.png'), `${GROUP}#ROBOT1.0_root`, createPrepareContext())
      .catch(error => error)
    expect(threadScope).toBeInstanceOf(PlatformError)
    expect(threadScope).toMatchObject({ kind: 'invalid', published: 'no' })

    const threadCtx = createPrepareContext()
    threadCtx.target = { chat: createThreadChat({ id: GROUP, type: 'group' }, 'ROBOT1.0_root') }
    const threadTarget = await uploadResource(bot, new ResourceRef('image', 'https://example.com/a.png'), GROUP, threadCtx)
      .catch(error => error)
    expect(threadTarget).toBeInstanceOf(PlatformError)
    expect(threadTarget).toMatchObject({ kind: 'invalid', published: 'no' })
    expect(calls).toHaveLength(0)
  })

  it('surfaces the platform failure of the upload', async () => {
    const { bot } = await mount(() => ({ status: 400, body: { code: 40054010, message: 'URL not allowed' } }))
    const error = await uploadResource(bot, new ResourceRef('image', 'https://example.com/a.png'), GROUP, createPrepareContext())
      .catch(error => error)
    expect(bot.classify(error)).toMatchObject({ kind: 'invalid', code: 40054010, published: 'no' })
  })

  it('retries an unwhitelisted remote URL (40054010) in /files with base64 file_data and file_name', async () => {
    let attempts = 0
    const { bot, calls } = await mount(() => {
      attempts++
      return attempts === 1
        ? { status: 400, body: { code: 40054010, message: 'URL not allowed' } }
        : { body: { file_info: 'FALLBACK_BASE64', ttl: 600 } }
    })
    const resolved = await uploadResource(
      bot,
      new ResourceRef('image', 'https://unwhitelisted.example.com/pic.png'),
      GROUP,
      createPrepareContext(async () => ({ data: new Uint8Array([104, 105]), mime: 'image/png' })),
    )
    expect(calls).toHaveLength(2)
    expect(calls[0]!.data).toEqual({ file_type: 1, url: 'https://unwhitelisted.example.com/pic.png', srv_send_msg: false })
    expect(calls[1]!.data).toEqual({ file_type: 1, file_data: 'aGk=', file_name: 'pic.png', srv_send_msg: false })
    expect(resolved.key).toBe('FALLBACK_BASE64')
  })

  it('uses fetched Content-Disposition file_name on 40054010 file_data retry', async () => {
    let attempts = 0
    const { bot, calls } = await mount(() => {
      attempts++
      return attempts === 1
        ? { status: 400, body: { code: 40054010, message: 'URL not allowed' } }
        : { body: { file_info: 'FALLBACK_DOC', ttl: 600 } }
    })
    const resolved = await uploadResource(
      bot,
      new ResourceRef('file', 'https://unwhitelisted.example.com/download?id=42'),
      DIRECT,
      createPrepareContext(async () => ({
        data: new Uint8Array([104, 105]),
        mime: 'application/pdf',
        name: 'quarterly.pdf',
      })),
    )
    expect(calls).toHaveLength(2)
    expect(calls[0]!.data).toEqual({ file_type: 4, url: 'https://unwhitelisted.example.com/download?id=42', srv_send_msg: false })
    expect(calls[1]!.data).toEqual({ file_type: 4, file_data: 'aGk=', file_name: 'quarterly.pdf', srv_send_msg: false })
    expect(resolved.key).toBe('FALLBACK_DOC')
  })

  it('passes through existing qqbot-media:// URIs for inline markdown images without uploading', async () => {
    const { bot, calls } = await mount()
    const ref = new ResourceRef('image', 'qqbot-media://image/v1/existing', { inline: true })
    const resolved = await uploadResource(bot, ref, MEDIA_IMAGES_SCOPE, createPrepareContext())
    expect(calls).toHaveLength(0)
    expect(resolved).toEqual({
      key: 'qqbot-media://image/v1/existing',
      extra: { fileType: 1, kind: 'image', downgraded: false, markdownImage: true },
    })
  })

  it('uploads inline markdown images through /v2/media-images with detected dimensions', async () => {
    const png = new Uint8Array(24)
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
    png.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8)
    png[18] = 0x02; png[19] = 0x80 // 640
    png[22] = 0x01; png[23] = 0xe0 // 480

    const { bot, calls } = await mount((call) => {
      if (call.url.endsWith('/v2/media-images/prepare')) {
        return { body: { upload_id: 'up-1', presigned_url: 'https://cos.example.com/put' } }
      }
      if (call.url === 'https://cos.example.com/put') {
        return { status: 200 }
      }
      if (call.url.endsWith('/v2/media-images/complete')) {
        return { body: { image_id: 'img-1', url: 'qqbot-media://image/v1/tok1', ttl: 3600 } }
      }
      return { status: 404 }
    })

    const ref = new ResourceRef('image', 'https://example.com/photo.png', { inline: true })
    const resolved = await uploadResource(
      bot,
      ref,
      MEDIA_IMAGES_SCOPE,
      createPrepareContext(async () => ({ data: png, mime: 'image/png' })),
    )
    expect(calls.map(c => `${c.method} ${c.url}`)).toEqual([
      'POST https://api.sgroup.qq.com/v2/media-images/prepare',
      'PUT https://cos.example.com/put',
      'POST https://api.sgroup.qq.com/v2/media-images/complete',
    ])
    expect(resolved.key).toBe('qqbot-media://image/v1/tok1')
    expect(resolved.extra).toEqual({
      fileType: 1,
      kind: 'image',
      downgraded: false,
      markdownImage: true,
      imageId: 'img-1',
      width: 640,
      height: 480,
    })
  })

  it('falls back to chat-scoped /files (non-cacheable) when /v2/media-images fails, and never falls back on abort', async () => {
    const { bot, calls } = await mount((call) => {
      if (call.url.endsWith('/v2/media-images/prepare')) {
        return { status: 500, body: { code: 50000, message: 'internal error' } }
      }
      if (call.url.endsWith('/files')) {
        return { body: { file_info: 'CHAT_FALLBACK_INFO', ttl: 300 } }
      }
      return { status: 404 }
    })

    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const ref = new ResourceRef('image', 'data:image/png;base64,iVBORw0KGgo=', { inline: true })
    const resolved = await uploadResource(
      bot,
      ref,
      MEDIA_IMAGES_SCOPE,
      createPrepareContext(async () => ({ data: png, mime: 'image/png' })),
    )
    expect(calls.map(c => c.url)).toEqual([
      'https://api.sgroup.qq.com/v2/media-images/prepare',
      'https://api.sgroup.qq.com/v2/groups/FBB1D91204242AAB8B61A0179A6245B0/files',
    ])
    expect(calls[1]!.data).toMatchObject({ file_type: 1, file_name: 'image.png', srv_send_msg: false })
    expect(resolved.key).toBe('CHAT_FALLBACK_INFO')
    expect(resolved.cacheable).toBe(false)
    expect(resolved.extra).toEqual({
      fileType: 1,
      kind: 'image',
      downgraded: false,
      markdownImage: false,
      markdownFallbackFileInfo: true,
    })

    // Cancellation must propagate immediately instead of triggering a /files fallback upload.
    const controller = new AbortController()
    const abortReason = new DOMException('cancelled', 'AbortError')
    controller.abort(abortReason)
    const abortedCtx = createPrepareContext(async () => {
      throw abortReason
    })
    abortedCtx.signal = controller.signal
    const beforeCount = calls.length
    await expect(uploadResource(bot, ref, MEDIA_IMAGES_SCOPE, abortedCtx)).rejects.toBe(abortReason)
    expect(calls).toHaveLength(beforeCount)
  })
})
