// @vitest-environment jsdom
/**
 * Viewer page images: a file-route image source on a served viewer page shows the owner's bytes, read
 * through the owner's image call, and a refused read leaves the page's own failure state.
 */

import { act, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MarkdownText, type MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives/client'
import {
  apply,
  installViewerImages,
  isImageBody,
  VIEWER_IMAGE_PENDING_SOURCE,
  VIEWER_IMAGE_RETRY_DELAYS_MS,
  viewerImagePath,
  type ViewerImageHost,
  type ViewerImageRead,
  type ViewerImageReadResult,
} from '../src/client/viewer-images.ts'

const FILE = `${location.origin}/share/x/api/file?path=${encodeURIComponent('/tmp/chart.png')}&load=1`
const PNG_BODY = { contentType: 'image/png', base64: btoa('png-bytes') }

interface Page {
  readonly host: ViewerImageHost
  readonly created: Blob[]
  readonly revoked: string[]
  readonly timers: (() => void)[]
  readonly cleared: unknown[]
}

function page(): Page {
  const created: Blob[] = []
  const revoked: string[] = []
  const timers: (() => void)[] = []
  const cleared: unknown[] = []
  return {
    created, revoked, timers, cleared,
    host: {
      document,
      createObjectURL: (blob) => {
        created.push(blob)
        return `blob:image-${String(created.length)}`
      },
      revokeObjectURL: (url) => { revoked.push(url) },
      setTimeout: (callback) => {
        timers.push(callback)
        return timers.length
      },
      clearTimeout: (handle) => { cleared.push(handle) },
    },
  }
}

function image(src: string): HTMLImageElement {
  const element = document.createElement('img')
  element.setAttribute('src', src)
  return element
}

/** Let observer callbacks and settled reads run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0))
}

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('which image sources name the owner file route', () => {
  it('reads the path of a same-origin file route under any base path', () => {
    expect(viewerImagePath(document, FILE)).toBe('/tmp/chart.png')
    expect(viewerImagePath(document, 'api/file?path=%2Fa.png')).toBe('/a.png')
  })

  it('ignores every other source', () => {
    for (const src of [null, '', 'https://elsewhere.example/api/file?path=%2Fa.png', '/api/filex?path=%2Fa.png',
      '/api/file', '/api/file?path=', 'http://[bad', VIEWER_IMAGE_PENDING_SOURCE, 'blob:x']) {
      expect(viewerImagePath(document, src)).toBeUndefined()
    }
  })

  it('accepts only image bytes from the wire', () => {
    expect(isImageBody(PNG_BODY)).toBe(true)
    expect(isImageBody({ contentType: 'text/html', base64: '' })).toBe(false)
    expect(isImageBody({ contentType: 'image/png' })).toBe(false)
    expect(isImageBody(null)).toBe(false)
    expect(isImageBody('image')).toBe(false)
  })
})

describe('viewer page images', () => {
  it('shows the owner bytes for an image already on the page and one rendered later', async () => {
    const p = page()
    const read = vi.fn<ViewerImageRead>(async () => ({ ok: true, value: PNG_BODY }))
    const first = image(FILE)
    document.body.append(first)
    const dispose = installViewerImages(p.host, read)
    // The file-route load is cancelled at once, before the Relay can answer it with a failure.
    expect(first.getAttribute('src')).toBe(VIEWER_IMAGE_PENDING_SOURCE)
    await settle()
    expect(first.getAttribute('src')).toBe('blob:image-1')
    expect(p.created[0]?.type).toBe('image/png')
    expect(await p.created[0]?.text()).toBe('png-bytes')

    const wrapper = document.createElement('p')
    const later = image(FILE)
    wrapper.append('caption ', later)
    document.body.append(wrapper, 'trailing text')
    await settle()
    // The same path is read once per page.
    expect(later.getAttribute('src')).toBe('blob:image-1')
    expect(read).toHaveBeenCalledTimes(1)
    expect(read).toHaveBeenCalledWith('/tmp/chart.png', expect.any(AbortSignal))
    dispose()
  })

  it('follows a source the page changes and leaves other images alone', async () => {
    const p = page()
    const read = vi.fn<ViewerImageRead>(async () => ({ ok: true, value: PNG_BODY }))
    const remote = image('https://cdn.example/x.png')
    document.body.append(remote)
    const dispose = installViewerImages(p.host, read)
    remote.setAttribute('src', `${location.origin}/api/file?path=%2Fb.png`)
    await settle()
    expect(remote.getAttribute('src')).toBe('blob:image-1')
    expect(read).toHaveBeenCalledWith('/b.png', expect.any(AbortSignal))
    const plain = image('https://cdn.example/y.png')
    document.body.append(plain)
    await settle()
    expect(plain.getAttribute('src')).toBe('https://cdn.example/y.png')
    expect(read).toHaveBeenCalledTimes(1)
    dispose()
  })

  it('restores the original source on a refusal, once, and reads the path again for a new image', async () => {
    const p = page()
    const read = vi.fn<ViewerImageRead>()
      .mockResolvedValueOnce({ ok: false, code: 'liveshare/image-unsupported' })
      .mockRejectedValueOnce(new Error('lost'))
      .mockResolvedValueOnce({ ok: true, value: PNG_BODY })
    const refused = image(FILE)
    document.body.append(refused)
    const dispose = installViewerImages(p.host, read)
    await settle()
    // The page's own error state takes over from the restored source; it is not adopted again.
    expect(refused.getAttribute('src')).toBe(FILE)
    const lost = image(FILE)
    document.body.append(lost)
    await settle()
    expect(lost.getAttribute('src')).toBe(FILE)
    const shown = image(FILE)
    document.body.append(shown)
    await settle()
    expect(shown.getAttribute('src')).toBe('blob:image-1')
    expect(read).toHaveBeenCalledTimes(3)
    dispose()
  })

  it('reads an image again while its message is not yet committed, then gives up', async () => {
    const p = page()
    const notYet: ViewerImageReadResult = { ok: false, code: 'liveshare/image-not-referenced' }
    const read = vi.fn<ViewerImageRead>(async () => notYet)
    const pending = image(FILE)
    document.body.append(pending)
    const dispose = installViewerImages(p.host, read)
    for (const _delay of VIEWER_IMAGE_RETRY_DELAYS_MS) {
      await settle()
      expect(pending.getAttribute('src')).toBe(VIEWER_IMAGE_PENDING_SOURCE)
      p.timers.shift()?.()
    }
    await settle()
    expect(read).toHaveBeenCalledTimes(VIEWER_IMAGE_RETRY_DELAYS_MS.length + 1)
    expect(pending.getAttribute('src')).toBe(FILE)

    read.mockResolvedValueOnce(notYet).mockResolvedValueOnce({ ok: true, value: PNG_BODY })
    const committed = image(`${FILE}&again`)
    document.body.append(committed)
    await settle()
    p.timers.shift()?.()
    await settle()
    expect(committed.getAttribute('src')).toBe('blob:image-1')
    dispose()
  })

  it('keeps a source the page replaced while the read was pending', async () => {
    const p = page()
    let answer: (result: ViewerImageReadResult) => void = () => {}
    const read = vi.fn<ViewerImageRead>(() => new Promise((resolve) => { answer = resolve }))
    const element = image(FILE)
    document.body.append(element)
    const dispose = installViewerImages(p.host, read)
    element.setAttribute('src', 'https://cdn.example/replaced.png')
    answer({ ok: true, value: PNG_BODY })
    await settle()
    expect(element.getAttribute('src')).toBe('https://cdn.example/replaced.png')
    dispose()
  })

  it('stops observing, cancels waits and reads, and revokes its object URLs when disposed', async () => {
    const p = page()
    const signals: AbortSignal[] = []
    const read = vi.fn<ViewerImageRead>(async (path, signal) => {
      signals.push(signal)
      return path === '/tmp/chart.png' ? { ok: true, value: PNG_BODY } : { ok: false, code: 'liveshare/image-not-referenced' }
    })
    document.body.append(image(FILE), image(`${location.origin}/api/file?path=%2Fwait.png`))
    const dispose = installViewerImages(p.host, read)
    await settle()
    expect(p.timers).toHaveLength(1)
    dispose()
    expect(signals.every(signal => signal.aborted)).toBe(true)
    expect(p.revoked).toEqual(['blob:image-1'])
    expect(p.cleared).toEqual([1])
    // A wait that fires after disposal reads nothing more.
    p.timers[0]?.()
    await settle()
    expect(read).toHaveBeenCalledTimes(2)
    const after = image(FILE)
    document.body.append(after)
    await settle()
    expect(after.getAttribute('src')).toBe(FILE)
  })

  it('gives each image the page\u2019s source back on disposal, so a reinstalled module reads it again', async () => {
    const p = page()
    let answerPending: (result: ViewerImageReadResult) => void = () => {}
    const read = vi.fn<ViewerImageRead>(async path => path === '/tmp/chart.png'
      ? { ok: true, value: PNG_BODY }
      : new Promise<ViewerImageReadResult>((resolve) => { answerPending = resolve }))
    const loaded = image(FILE)
    const pendingSrc = `${location.origin}/api/file?path=%2Fslow.png`
    const pending = image(pendingSrc)
    const replaced = image(`${location.origin}/api/file?path=%2Freplaced.png`)
    const foreign = image('https://cdn.example/foreign.png')
    document.body.append(loaded, pending, replaced, foreign)
    const dispose = installViewerImages(p.host, read)
    await settle()
    replaced.setAttribute('src', 'https://cdn.example/page-set.png')
    await settle()
    expect(loaded.getAttribute('src')).toBe('blob:image-1')
    expect(pending.getAttribute('src')).toBe(VIEWER_IMAGE_PENDING_SOURCE)

    dispose()
    expect(loaded.getAttribute('src')).toBe(FILE)
    expect(pending.getAttribute('src')).toBe(pendingSrc)
    expect(replaced.getAttribute('src')).toBe('https://cdn.example/page-set.png')
    expect(foreign.getAttribute('src')).toBe('https://cdn.example/foreign.png')
    expect(p.revoked).toEqual(['blob:image-1'])
    // The disposed module's late answer changes nothing.
    answerPending({ ok: true, value: PNG_BODY })
    await settle()
    expect(pending.getAttribute('src')).toBe(pendingSrc)

    const next = page()
    const reread = vi.fn<ViewerImageRead>(async () => ({ ok: true, value: PNG_BODY }))
    const disposeNext = installViewerImages(next.host, reread)
    await settle()
    expect(loaded.getAttribute('src')).toBe('blob:image-1')
    expect(pending.getAttribute('src')).toBe('blob:image-2')
    expect(reread.mock.calls.map(([path]) => path)).toEqual(['/tmp/chart.png', '/slow.png'])
    disposeNext()
  })

  it('drops an answer that arrives after disposal', async () => {
    const p = page()
    let answer: (result: ViewerImageReadResult) => void = () => {}
    const read = vi.fn<ViewerImageRead>(() => new Promise((resolve) => { answer = resolve }))
    const element = image(FILE)
    document.body.append(element)
    const dispose = installViewerImages(p.host, read)
    dispose()
    answer({ ok: true, value: PNG_BODY })
    await settle()
    expect(p.created).toEqual([])
    expect(element.getAttribute('src')).toBe(FILE)
  })
})

describe('viewer image plugin', () => {
  it('reads each image through the page Connection and releases its object URLs on disposal', async () => {
    const call = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: PNG_BODY })
      .mockResolvedValueOnce({ ok: true, value: { contentType: 'text/html', base64: '' } })
      .mockResolvedValueOnce({ ok: false, error: { code: 'liveshare/image-not-found', message: 'gone', details: {} } })
    const effects: (() => void)[] = []
    const ctx = {
      get: (name: string) => (name === 'connection' ? { rpc: { call } } : undefined),
      effect: (effect: () => () => void) => { effects.push(effect()) },
    }
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:plugin')
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const shown = image(FILE)
    const html = image(`${location.origin}/api/file?path=%2Fpage.html`)
    const missing = image(`${location.origin}/api/file?path=%2Fgone.png`)
    document.body.append(shown, html, missing)
    apply(ctx as never)
    await settle()
    expect(call).toHaveBeenNthCalledWith(1, '/api', 'liveshareViewer/image', { path: '/tmp/chart.png' }, expect.any(AbortSignal))
    expect(shown.getAttribute('src')).toBe('blob:plugin')
    expect(html.getAttribute('src')).toBe(`${location.origin}/api/file?path=%2Fpage.html`)
    expect(missing.getAttribute('src')).toBe(`${location.origin}/api/file?path=%2Fgone.png`)
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    for (const dispose of effects) dispose()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:plugin')
  })

  it('waits with the page timers', async () => {
    vi.useFakeTimers()
    try {
      const call = vi.fn()
        .mockResolvedValueOnce({ ok: false, error: { code: 'liveshare/image-not-referenced', message: 'later', details: {} } })
        .mockResolvedValueOnce({ ok: true, value: PNG_BODY })
      const effects: (() => void)[] = []
      const ctx = { get: () => ({ rpc: { call } }), effect: (effect: () => () => void) => { effects.push(effect()) } }
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:timed')
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
      const element = image(FILE)
      document.body.append(element)
      apply(ctx as never)
      await vi.advanceTimersByTimeAsync(VIEWER_IMAGE_RETRY_DELAYS_MS[0] ?? 0)
      expect(element.getAttribute('src')).toBe('blob:timed')
      document.body.append(image(`${location.origin}/api/file?path=%2Fnever.png`))
      call.mockResolvedValue({ ok: false, error: { code: 'liveshare/image-not-referenced', message: 'later', details: {} } })
      await vi.advanceTimersByTimeAsync(0)
      for (const dispose of effects) dispose()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
describe('a rendered Markdown image on a viewer page', () => {
  /** The owner page's own resolution of an authored local image destination. */
  const labels: MarkdownLabels = { code: { copyLabel: 'Copy', copiedLabel: 'Copied' }, footnotes: 'Footnotes' }
  const pathImages = { resolve: (value: string) => new URL(`api/file?path=${encodeURIComponent(value)}`, document.baseURI).href }

  it('shows the owner bytes in the image the page rendered', async () => {
    const p = page()
    const dispose = installViewerImages(p.host, async () => ({ ok: true, value: PNG_BODY }))
    const view = render(<MarkdownText text="![chart](/tmp/chart.png)" pathImages={pathImages} labels={labels} />)
    await act(settle)
    const shown = view.container.querySelector('img')
    expect(shown?.getAttribute('src')).toBe('blob:image-1')
    expect(shown?.getAttribute('alt')).toBe('chart')
    view.unmount()
    dispose()
  })

  it('leaves a refused image to the page\u2019s own failure state', async () => {
    const p = page()
    const dispose = installViewerImages(p.host, async () => ({ ok: false, code: 'liveshare/image-not-found' }))
    const view = render(<MarkdownText text="![chart](/tmp/gone.png)" pathImages={pathImages} labels={labels} />)
    await act(settle)
    const restored = view.container.querySelector('img')
    expect(viewerImagePath(document, restored?.getAttribute('src') ?? null)).toBe('/tmp/gone.png')
    // The browser answers the restored file-route source with an error, which the page renders as alt text.
    await act(async () => { restored?.dispatchEvent(new Event('error')) })
    expect(view.container.querySelector('img')).toBeNull()
    expect(view.container.textContent).toContain('chart')
    view.unmount()
    dispose()
  })
})
