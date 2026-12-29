// @vitest-environment jsdom
import { contextMenuHook } from '@deepseek-ai/dsh-client-test-runtime'

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { useState } from 'react'
import type { PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { AttachmentId, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { en, zh } from '@deepseek-ai/dsh-client-ui-conversation/src/client/locales.ts'
import { UiConversation } from '@deepseek-ai/dsh-client-ui-conversation/src/client/conversation/assembly.ts'
import { ImageGallery, MessageImage } from '../src/MessageImage.tsx'
import type { ImageLoader, MessageImageLabels, MessageImageSpec } from '../src/MessageImage.tsx'
import * as attachmentPlugin from '../src/client/index.ts'

afterEach(cleanup)

const labels: MessageImageLabels = {
  image: '图片',
  open: '查看原图',
  openNamed: label => `${label}，点击查看原图`,
  loading: '图片加载中…',
  loadFailed: '图片加载失败，点击重试',
  lightbox: { dialog: '原图预览', close: '关闭原图预览' },
}

const attachment = {
  attachmentId: brandString<AttachmentId>(`sha256:${'a'.repeat(64)}`),
  mediaType: 'image/png' as const,
  bytes: 68,
  width: 640,
  height: 320,
  name: 'history.png',
}

describe('MessageImage', () => {
  it('renders a cached URL on the first frame while refreshing it', () => {
    const load = Object.assign(vi.fn(() => new Promise<string>(() => {})), {
      peek: vi.fn(() => 'blob:seeded'),
    })
    const view = render(<MessageImage
      getTriggerProps={contextMenuHook()().getTriggerProps} fileDrag={fileDrag} image={{ attachment }} load={load} variant="single" labels={labels} />)
    expect(view.queryByText('图片加载中…')).toBeNull()
    expect((view.getByAltText('history.png') as HTMLImageElement).src).toContain('blob:seeded')
    expect(load).toHaveBeenCalledWith(attachment)
  })

  it('loads a Gateway-authorized URL, bounds the thumbnail, and clicks into the original', async () => {
    const load = vi.fn().mockResolvedValue('blob:history')
    const view = render(<MessageImage
      getTriggerProps={contextMenuHook()().getTriggerProps} fileDrag={fileDrag} image={{ attachment }} load={load} variant="single" labels={labels} />)
    const frame = view.getByRole('button', { name: 'history.png，点击查看原图' })
    expect(frame.getAttribute('style')).toContain('width: 240px')
    expect(frame.getAttribute('style')).toContain('height: 120px')
    expect(frame.getAttribute('title')).toBe('查看原图')
    await waitFor(() => { expect(view.getByAltText('history.png')).toBeTruthy() })
    expect(load).toHaveBeenCalledWith(attachment)
    fireEvent.click(frame)
    expect(view.getByRole('dialog', { name: '原图预览' })).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: '关闭原图预览' }))
    expect(view.queryByRole('dialog', { name: '原图预览' })).toBeNull()
  })

  it('ignores a click while the thumbnail is still loading', () => {
    const load = vi.fn(() => new Promise<string>(() => {}))
    const view = render(<MessageImage
      getTriggerProps={contextMenuHook()().getTriggerProps} fileDrag={fileDrag} image={{ attachment }} load={load} variant="single" labels={labels} />)
    const frame = view.getByRole('button', { name: 'history.png，点击查看原图' })
    expect(view.getByText('图片加载中…')).toBeTruthy()
    fireEvent.click(frame)
    expect(view.queryByRole('dialog')).toBeNull()
  })

  it('falls back to the image label for an unnamed attachment', async () => {
    const { name: _named, ...unnamed } = attachment
    const load = vi.fn().mockResolvedValue('blob:unnamed')
    const view = render(<MessageImage
      getTriggerProps={contextMenuHook()().getTriggerProps} fileDrag={fileDrag} image={{ attachment: unnamed }} load={load} variant="single" labels={labels} />)
    await waitFor(() => { expect(view.getByAltText('图片')).toBeTruthy() })
    expect(view.getByRole('button', { name: '图片，点击查看原图' })).toBeTruthy()
  })

  it('surfaces a retry control when durable bytes cannot be read, including a failed retry', async () => {
    const load = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('still offline'))
      .mockResolvedValueOnce('blob:retry')
    const view = render(<MessageImage
      getTriggerProps={contextMenuHook()().getTriggerProps} fileDrag={fileDrag} image={{ attachment }} load={load} variant="single" labels={labels} />)
    const retry = await view.findByRole('button', { name: '图片加载失败，点击重试' })
    fireEvent.click(retry)
    const retryAgain = await view.findByRole('button', { name: '图片加载失败，点击重试' })
    fireEvent.click(retryAgain)
    await waitFor(() => { expect(view.getByAltText('history.png')).toBeTruthy() })
    expect(load).toHaveBeenCalledTimes(3)
  })

  it('clamps extreme aspect ratios and anchors the crop toward the informative edge', async () => {
    const load = vi.fn().mockResolvedValue('blob:ratio')
    const tall = render(
      <MessageImage
        getTriggerProps={contextMenuHook()().getTriggerProps} fileDrag={fileDrag} image={{ attachment: { ...attachment, width: 100, height: 2000 } }} load={load} variant="single" labels={labels} />,
    )
    const tallFrame = tall.getByRole('button', { name: 'history.png，点击查看原图' })
    expect(tallFrame.getAttribute('style')).toContain('width: 60px')
    expect(tallFrame.getAttribute('style')).toContain('height: 240px')
    await waitFor(() => { expect(tall.getByAltText('history.png')).toBeTruthy() })
    expect(tall.getByAltText('history.png').style.objectPosition).toBe('center top')
    tall.unmount()
    const wide = render(
      <MessageImage
        getTriggerProps={contextMenuHook()().getTriggerProps} fileDrag={fileDrag} image={{ attachment: { ...attachment, width: 4000, height: 100 } }} load={load} variant="single" labels={labels} />,
    )
    const wideFrame = wide.getByRole('button', { name: 'history.png，点击查看原图' })
    expect(wideFrame.getAttribute('style')).toContain('width: 240px')
    expect(wideFrame.getAttribute('style')).toContain('height: 60px')
    await waitFor(() => { expect(wide.getByAltText('history.png')).toBeTruthy() })
    expect(wide.getByAltText('history.png').style.objectPosition).toBe('left center')
    wide.unmount()
    const small = render(
      <MessageImage
        getTriggerProps={contextMenuHook()().getTriggerProps} fileDrag={fileDrag} image={{ attachment: { ...attachment, width: 100, height: 100 } }} load={load} variant="single" labels={labels} />,
    )
    const smallFrame = small.getByRole('button', { name: 'history.png，点击查看原图' })
    expect(smallFrame.getAttribute('style')).toContain('width: 100px')
    expect(smallFrame.getAttribute('style')).toContain('height: 100px')
  })

  it('renders a tile at the fixed square without inline sizing', () => {
    const load = vi.fn(() => new Promise<string>(() => {}))
    const view = render(<MessageImage
      getTriggerProps={contextMenuHook()().getTriggerProps} fileDrag={fileDrag} image={{ attachment }} load={load} variant="tile" labels={labels} />)
    const frame = view.getByRole('button', { name: 'history.png，点击查看原图' })
    expect(frame.getAttribute('data-variant')).toBe('tile')
    expect(frame.getAttribute('style')).toBeNull()
  })

  it.each(['tile', 'thumbnail'] as const)('keeps the %s variant on the failed-load retry control', async (variant) => {
    const load = vi.fn().mockRejectedValue(new Error('offline'))
    const view = render(<MessageImage
      getTriggerProps={contextMenuHook()().getTriggerProps}
      fileDrag={fileDrag} image={{ attachment }} load={load} variant={variant} labels={labels} />)
    const retry = await view.findByRole('button', { name: '图片加载失败，点击重试' })
    expect(retry.getAttribute('data-variant')).toBe(variant)
  })

  it.each([
    ['Chinese', labels],
    ['English', { ...labels, loading: 'Loading image…', loadFailed: 'Image failed to load; click to retry' }],
  ] as const)('labels thumbnail status icons and retries a failed read in %s', async (_locale, statusLabels) => {
    const pending = Promise.withResolvers<string>()
    const load = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue('blob:retry')
    const view = render(<MessageImage
      getTriggerProps={contextMenuHook()().getTriggerProps} fileDrag={fileDrag} image={{ attachment }} load={load} variant="thumbnail" labels={statusLabels} />)
    const loading = view.getByRole('button', { name: statusLabels.loading })
    expect(loading.getAttribute('title')).toBe(statusLabels.loading)
    expect(loading.getAttribute('aria-busy')).toBe('true')
    expect(loading.textContent).toBe('')
    expect(loading.querySelector('svg')).not.toBeNull()

    await act(async () => { pending.reject(new Error('offline')) })
    const retry = view.getByRole('button', { name: statusLabels.loadFailed })
    expect(retry.getAttribute('title')).toBe(statusLabels.loadFailed)
    expect(retry.textContent).toBe('')
    expect(retry.querySelector('svg')).not.toBeNull()
    fireEvent.click(retry)
    await view.findByAltText(attachment.name)
    const opener = view.getByRole('button', { name: statusLabels.openNamed(attachment.name) })
    expect(opener.getAttribute('aria-busy')).toBeNull()
    expect(opener.getAttribute('title')).toBe(statusLabels.open)
    expect(load).toHaveBeenCalledTimes(2)
    expect(load).toHaveBeenLastCalledWith(attachment)
  })

  it('uses the owner display name for an unnamed thumbnail and its original-image viewer', async () => {
    const { name: _name, ...unnamed } = attachment
    const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue('blob:thumbnail')
    const view = render(<ImageGallery
      getTriggerProps={contextMenuHook()().getTriggerProps} fileDrag={fileDrag} images={[{ attachment: unnamed, label: 'Image 2' }]} load={load} align="start" thumbnail labels={labels} />)
    fireEvent.click(await view.findByRole('button', { name: labels.loadFailed }))
    const image = await view.findByAltText('Image 2')
    expect(image.closest('button')?.getAttribute('data-variant')).toBe('thumbnail')
    const opener = view.getByRole('button', { name: 'Image 2，点击查看原图' })
    opener.focus()
    fireEvent.click(opener)
    expect(view.getByRole('dialog')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(view.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
    expect(load).toHaveBeenLastCalledWith(unnamed)
    expect(unnamed).not.toHaveProperty('name')
  })

  it('ignores a load settling after unmount', async () => {
    let resolve: ((url: string) => void) | undefined
    const load = vi.fn(() => new Promise<string>((r) => { resolve = r }))
    const view = render(<MessageImage
      getTriggerProps={contextMenuHook()().getTriggerProps} fileDrag={fileDrag} image={{ attachment }} load={load} variant="single" labels={labels} />)
    view.unmount()
    resolve?.('blob:late')
    await Promise.resolve()
    let reject: ((error: Error) => void) | undefined
    const failing = vi.fn(() => new Promise<string>((_r, rej) => { reject = rej }))
    const second = render(<MessageImage
      getTriggerProps={contextMenuHook()().getTriggerProps} fileDrag={fileDrag} image={{ attachment }} load={failing} variant="single" labels={labels} />)
    second.unmount()
    reject?.(new Error('late failure'))
    await Promise.resolve()
  })
})

describe('MessageImage preview arm', () => {
  it('displays a local preview immediately, without the loader, sized by its probed dimensions', () => {
    const load = vi.fn()
    const view = render(
      <MessageImage getTriggerProps={contextMenuHook()().getTriggerProps} fileDrag={fileDrag}
        image={{ preview: { url: 'blob:echo', name: 'echo.png', width: 640, height: 320 } }}
        load={load}
        variant="single"
        labels={labels}
      />,
    )
    expect(load).not.toHaveBeenCalled()
    const img = view.getByAltText('echo.png') as HTMLImageElement
    expect(img.src).toContain('blob:echo')
    const frame = img.closest('button') as HTMLButtonElement
    expect(frame.style.width).toBe('240px')
    expect(frame.style.height).toBe('120px')
  })

  it('sizes an unprobed lone preview as a square crop and falls back to the image label', () => {
    const load = vi.fn()
    const view = render(
      <MessageImage
        getTriggerProps={contextMenuHook()().getTriggerProps} fileDrag={fileDrag} image={{ preview: { url: 'blob:unprobed' } }} load={load} variant="single" labels={labels} />,
    )
    const img = view.getByAltText('图片') as HTMLImageElement
    const frame = img.closest('button') as HTMLButtonElement
    expect(frame.style.width).toBe('240px')
    expect(frame.style.height).toBe('240px')
  })

  it('opens the lightbox from a preview thumbnail', () => {
    const view = render(
      <MessageImage
        getTriggerProps={contextMenuHook()().getTriggerProps} fileDrag={fileDrag} image={{ preview: { url: 'blob:box' } }} load={vi.fn(async () => '')} variant="tile" labels={labels} />,
    )
    fireEvent.click(view.getByRole('button', { name: '图片，点击查看原图' }))
    expect(view.getByRole('dialog', { name: '原图预览' })).toBeTruthy()
  })
})

describe('ImageGallery', () => {
  it('renders nothing without images and an aligned wrapping group with them', async () => {
    const load = vi.fn().mockResolvedValue('blob:gallery')
    const empty = render(<ImageGallery
      getTriggerProps={contextMenuHook()().getTriggerProps} fileDrag={fileDrag} images={[]} load={load} align="start" labels={labels} />)
    expect(empty.container.firstChild).toBeNull()
    const view = render(
      <ImageGallery getTriggerProps={contextMenuHook()().getTriggerProps} fileDrag={fileDrag}
        images={[{ attachment }, { preview: { url: 'blob:echo', name: 'echo.png' } }, { attachment }]}
        load={load}
        align="end"
        labels={labels}
      />,
    )
    expect(view.container.querySelector('[data-align="end"]')).not.toBeNull()
    await waitFor(() => { expect(view.getAllByAltText('history.png')).toHaveLength(2) })
    expect(view.getByAltText('echo.png')).toBeTruthy()
  })

  it('renders a lone image large and compact or grouped images as square tiles', () => {
    const load = vi.fn(() => new Promise<string>(() => {}))
    const lone = render(<ImageGallery
      getTriggerProps={contextMenuHook()().getTriggerProps} fileDrag={fileDrag} images={[{ attachment }]} load={load} align="start" labels={labels} />)
    expect(lone.container.querySelectorAll('[data-variant="single"]')).toHaveLength(1)
    lone.unmount()
    const compact = render(
      <ImageGallery
        getTriggerProps={contextMenuHook()().getTriggerProps} fileDrag={fileDrag} images={[{ attachment }]} load={load} align="end" compact labels={labels} />,
    )
    expect(compact.container.querySelectorAll('[data-variant="tile"]')).toHaveLength(1)
    compact.unmount()
    const several = render(
      <ImageGallery
        getTriggerProps={contextMenuHook()().getTriggerProps} fileDrag={fileDrag} images={[{ attachment }, { attachment }, { attachment }]} load={load} align="end" labels={labels} />,
    )
    expect(several.container.querySelectorAll('[data-variant="tile"]')).toHaveLength(3)
  })

  it('uses complete Factory labels unchanged and restores defaults without remounting the image', async () => {
    const runtime = await SlotTestRuntime.create()
    onTestFinished(() => runtime.dispose())
    const locale = new LocaleRuntime(runtime.ctx)
    locale.register('conversation', { en, zh })
    locale.setLocale('en')
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    runtime.ctx.provide('fileDrag', { actions: fileDrag, read: () => undefined })
    runtime.ctx.provide('contextMenus', { open: vi.fn() } as never)
    runtime.slots.provideRoot({ props: {
      useContextMenu: contextMenuHook((target, point) => { runtime.ctx.contextMenus.open(target, point) }),
    } })
    await runtime.mount(attachmentPlugin)
    const images = [{ preview: { url: 'blob:labels', name: 'preview.png' } }]
    const loadImage = vi.fn(async () => 'blob:unused')
    await runtime.root.declare({}, ({ renderFactorySlot }: PropsRuntime<'root'> & PropsRenderFactories) => {
      const [custom, setCustom] = useState(true)
      return <>
        <button onClick={() => { setCustom(false) }}>Default labels</button>
        {renderFactorySlot('conversation.images.content', {
          images, loadImage, align: 'start', ...(custom ? { labels } : {}),
        })}
      </>
    })
    const view = runtime.renderRoot()
    const image = view.getByAltText('preview.png')
    fireEvent.contextMenu(image, { clientX: 7, clientY: 8 })
    expect(vi.spyOn(runtime.ctx.contextMenus, 'open')).toHaveBeenCalledWith({ kind: 'image', value: { url: 'blob:labels', name: 'preview.png' } }, { x: 7, y: 8 })
    const frame = view.getByRole('button', { name: 'preview.png，点击查看原图' })
    expect(frame.getAttribute('title')).toBe(labels.open)
    fireEvent.click(frame)
    expect(view.getByRole('dialog', { name: labels.lightbox.dialog })).toBeTruthy()
    fireEvent.contextMenu(view.getByRole('dialog').querySelector('img')!, { clientX: 13, clientY: 14 })
    expect(vi.spyOn(runtime.ctx.contextMenus, 'open')).toHaveBeenLastCalledWith({ kind: 'image', value: { url: 'blob:labels', name: 'preview.png' } }, { x: 13, y: 14 })
    fireEvent.click(view.getByRole('button', { name: labels.lightbox.close }))
    fireEvent.click(view.getByRole('button', { name: 'Default labels' }))
    const defaultFrame = view.getByRole('button', { name: 'preview.png, click to view original' })
    expect(defaultFrame).toBe(frame)
    expect(view.getByAltText('preview.png')).toBe(image)
    expect(defaultFrame.getAttribute('title')).toBe('View original')
    fireEvent.click(defaultFrame)
    expect(view.getByRole('dialog', { name: 'Original image preview' })).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Close original image preview' }))
    expect(loadImage).not.toHaveBeenCalled()
  })

  it('renders the conversation slot entry with translated labels', async () => {
    const runtime = await SlotTestRuntime.create()
    onTestFinished(() => runtime.dispose())
    const locale = new LocaleRuntime(runtime.ctx)
    locale.register('conversation', { en, zh })
    locale.setLocale('zh')
    runtime.ctx.provide('locale', locale)
    new UiConversation(runtime.ctx, runtime.sessions)
    runtime.slots.installLocale(locale)
    await runtime.declare({ 'conversation.chat.message.images': { kind: 'single', scope: 'session' } })
    runtime.ctx.provide('fileDrag', { actions: fileDrag, read: () => undefined })
    runtime.ctx.provide('contextMenus', { open: vi.fn() } as never)
    runtime.slots.provideRoot({ props: {
      useContextMenu: contextMenuHook((target, point) => { runtime.ctx.contextMenus.open(target, point) }),
    } })
    await runtime.mount(attachmentPlugin)
    await runtime.sessions.add({ id: 'message-images-test' })
    const session = runtime.sessions.retainFor(runtime.ctx, brandString<SessionId>('message-images-test'))
    const loadImage = vi.fn().mockResolvedValue('blob:slot-image')
    const slot = runtime.renderSlot('conversation.chat.message.images', {
      images: [{ attachment }], loadImage, align: 'end',
    }, { session })
    const { view, container } = slot
    await waitFor(() => { expect(view.getByAltText('history.png')).toBeTruthy() })
    expect(view.getByRole('button', { name: 'history.png，点击查看原图' })).toBeTruthy()
    expect(container.querySelector('[data-align="end"]')).not.toBeNull()
    expect(loadImage).toHaveBeenCalledWith(attachment)
    fireEvent.contextMenu(view.getByAltText('history.png'), { clientX: 9, clientY: 10 })
    expect(vi.spyOn(runtime.ctx.contextMenus, 'open')).toHaveBeenCalledWith({ kind: 'image', value: { url: 'blob:slot-image', name: 'history.png', mediaType: 'image/png' } }, { x: 9, y: 10 })
    expect(view.getByRole('button', { name: 'history.png，点击查看原图' }).getAttribute('data-variant')).toBe('single')
    for (const [compact, thumbnail, variant] of [
      [true, false, 'tile'],
      [false, true, 'thumbnail'],
      [false, false, 'single'],
    ] as const) {
      slot.update({ images: [{ attachment }], loadImage, align: 'end', compact, thumbnail })
      expect(view.getByRole('button', { name: 'history.png，点击查看原图' }).getAttribute('data-variant')).toBe(variant)
      expect(view.getByAltText('history.png').getAttribute('src')).toBe('blob:slot-image')
      expect(container.querySelector('[data-align="end"]')).not.toBeNull()
    }
    expect(loadImage).toHaveBeenCalledOnce()
    slot.update({ images: [{ attachment }, { preview: { url: 'blob:echo', name: 'echo.png' } }], loadImage, align: 'end', inline: true })
    await waitFor(() => { expect(view.getByRole('button', { name: 'history.png，点击查看原图' })).toBeTruthy() })
    expect(view.getByRole('button', { name: 'echo.png，点击查看原图' }).hasAttribute('data-variant')).toBe(false)
  })
})

const fileDrag = { prepare: vi.fn(async () => ({ start: () => true, release: () => {} })), reportFailure: vi.fn() }

it('opens image menus from the thumbnail and lightbox using the original source', async () => {
  const openImageMenu = vi.fn()
  const view = render(<MessageImage
    getTriggerProps={contextMenuHook(openImageMenu)().getTriggerProps} fileDrag={fileDrag} image={{ attachment }} load={vi.fn(async () => 'blob:original')}
    variant="single" labels={labels} />)
  const image = await view.findByAltText('history.png')
  fireEvent.contextMenu(image, { clientX: 18, clientY: 29 })
  expect(openImageMenu).toHaveBeenLastCalledWith({ kind: 'image', value: { url: 'blob:original', name: 'history.png', mediaType: attachment.mediaType } }, { x: 18, y: 29 })
  fireEvent.click(image)
  fireEvent.contextMenu(view.getByRole('dialog').querySelector('img')!, { clientX: 31, clientY: 42 })
  expect(openImageMenu).toHaveBeenLastCalledWith({ kind: 'image', value: { url: 'blob:original', name: 'history.png', mediaType: attachment.mediaType } }, { x: 31, y: 42 })
})

describe('inline thumbnails', () => {
  const shot = (name: string, digit: string) => ({
    attachment: { ...attachment, name, attachmentId: brandString<AttachmentId>(`sha256:${digit.repeat(64)}`) },
  })
  const inline = (images: readonly MessageImageSpec[], load: ImageLoader, openMenu = vi.fn()) => render(<ImageGallery inline
    getTriggerProps={contextMenuHook(openMenu)().getTriggerProps} fileDrag={fileDrag} images={images} load={load} align="start" labels={labels} />)
  /** Dwell on a thumbnail until its magnified card opens. */
  const pointAt = (element: HTMLElement) => {
    fireEvent.pointerEnter(element, { pointerType: 'pen' })
    act(() => { vi.advanceTimersByTime(200) })
  }

  it('draws the first three images and counts the others', async () => {
    const load = vi.fn(async (ref: ImageAttachmentRef) => `blob:${ref.name!}`)
    const view = inline([shot('a.png', '1'), shot('b.png', '2'), shot('c.png', '3'), shot('d.png', '4'), shot('e.png', '5')], load)
    await waitFor(() => { expect(view.getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual([
      'a.png，点击查看原图', 'b.png，点击查看原图', 'c.png，点击查看原图',
    ]) })
    expect(view.getByText('+2')).toBeTruthy()
    expect(load.mock.calls.map(([ref]) => ref.name)).toEqual(['a.png', 'b.png', 'c.png'])
  })

  it('draws a repeated image once and leaves repeats out of the count', () => {
    const [a, b, c, d] = [shot('a.png', '1'), shot('b.png', '2'), shot('c.png', '3'), shot('d.png', '4')]
    const load = Object.assign(async () => 'blob:x', { peek: () => 'blob:x' })
    const view = inline([a, a, b, { attachment: { ...b.attachment } }, c, a, d], load)
    expect(view.getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual([
      'a.png，点击查看原图', 'b.png，点击查看原图', 'c.png，点击查看原图',
    ])
    expect(view.getByText('+1')).toBeTruthy()
  })

  it('magnifies the image under the pointer with its name, then opens the original', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const view = inline([shot('a.png', '1'), { preview: { url: 'blob:echo', name: 'echo.png' } }],
      Object.assign(async () => 'blob:a', { peek: () => 'blob:a' }))
    const second = view.getByRole('button', { name: 'echo.png，点击查看原图' })
    pointAt(second)
    expect(view.getByText('echo.png').previousElementSibling?.getAttribute('src')).toBe('blob:echo')
    fireEvent.pointerDown(second)
    fireEvent.click(second)
    expect(view.queryByText('echo.png')).toBeNull()
    expect(view.getByRole('dialog', { name: '原图预览' })).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: '关闭原图预览' }))
    expect(view.queryByRole('dialog', { name: '原图预览' })).toBeNull()
  })

  it('stays unmagnified when closing the original returns focus, until the thumbnail is pointed at or focused again', () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const view = inline([shot('a.png', '1')], Object.assign(async () => 'blob:a', { peek: () => 'blob:a' }))
    const thumbnail = view.getByRole('button')
    // jsdom does not model keyboard input modality for :focus-visible.
    vi.spyOn(thumbnail, 'matches').mockReturnValue(true)
    act(() => { thumbnail.focus() })
    expect(view.getByText('a.png')).toBeTruthy()
    fireEvent.click(thumbnail)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(view.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(thumbnail)
    expect(view.queryByText('a.png')).toBeNull()
    pointAt(thumbnail)
    expect(view.getByText('a.png')).toBeTruthy()
    fireEvent.click(thumbnail)
    fireEvent.keyDown(window, { key: 'Escape' })
    act(() => { thumbnail.blur() })
    act(() => { thumbnail.focus() })
    expect(view.getByText('a.png')).toBeTruthy()
  })

  it.each([
    ['an image over the height limit is scaled down to it', { width: 640, height: 320 }, '480px', '640 / 320'],
    ['a small image keeps its own size', { width: 100, height: 50 }, '100px', '100 / 50'],
    ['an image without recorded dimensions reserves nothing', {}, '', ''],
  ])('reserves the magnified size before the image decodes: %s', (_name, dimensions, width, aspectRatio) => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const view = inline([{ preview: { url: 'blob:echo', name: 'echo.png', ...dimensions } }], async () => 'unused')
    pointAt(view.getByRole('button'))
    const { style } = view.getByText('echo.png').previousElementSibling as HTMLImageElement
    expect([style.width, style.aspectRatio]).toEqual([width, aspectRatio])
  })

  it('names an unnamed magnified image by the fallback label', () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const { name: _name, ...unnamed } = attachment
    const view = inline([{ attachment: unnamed }], Object.assign(async () => 'blob:a', { peek: () => 'blob:a' }))
    pointAt(view.getByRole('button', { name: '图片，点击查看原图' }))
    expect(view.getByText('图片')).toBeTruthy()
  })

  it('offers the image menu on a thumbnail', () => {
    const openMenu = vi.fn()
    const view = inline([shot('a.png', '1')], Object.assign(async () => 'blob:a', { peek: () => 'blob:a' }), openMenu)
    fireEvent.contextMenu(view.getByRole('button'), { clientX: 3, clientY: 4 })
    expect(openMenu).toHaveBeenLastCalledWith({ kind: 'image', value: { url: 'blob:a', name: 'a.png', mediaType: 'image/png' } }, { x: 3, y: 4 })
  })

  it('replaces a failed thumbnail with a retry control', async () => {
    const load = vi.fn<(ref: ImageAttachmentRef) => Promise<string>>()
      .mockRejectedValueOnce(new Error('missing')).mockResolvedValue('blob:a')
    const view = inline([shot('a.png', '1')], load)
    fireEvent.click(await view.findByRole('button', { name: '图片加载失败，点击重试' }))
    expect(await view.findByRole('button', { name: 'a.png，点击查看原图' })).toBeTruthy()
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('reads image bytes only after the thumbnail enters the viewport', async () => {
    let report: (isIntersecting: boolean) => void = () => {}
    const disconnect = vi.fn()
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        report = (isIntersecting) => { callback([{ isIntersecting }]) }
      }
      observe = vi.fn()
      disconnect = disconnect
    })
    onTestFinished(() => { vi.unstubAllGlobals() })
    const load = vi.fn(async () => 'blob:a')
    const view = inline([shot('a.png', '1')], load)
    expect(view.getByRole('img', { name: '图片加载中…' }).getAttribute('aria-busy')).toBe('true')
    act(() => { report(false) })
    expect(load).not.toHaveBeenCalled()
    act(() => { report(true) })
    expect(await view.findByRole('button', { name: 'a.png，点击查看原图' })).toBeTruthy()
    expect(load).toHaveBeenCalledOnce()
    expect(disconnect).toHaveBeenCalled()
  })

  const found = (name: string) => ({
    remote: { url: `https://cdn.example/${name}`, name, href: `https://site.example/${name}.html` },
  })
  const cached = Object.assign(async () => 'blob:a', { peek: () => 'blob:a' })

  it('links a web image to the page it was found on and loads it without a Referer', () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const load = vi.fn(async () => 'blob:unused')
    const view = inline([found('lighthouse'), found('harbor')], load)
    const link = view.getByRole('link', { name: 'harbor' })
    expect([link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')])
      .toEqual(['https://site.example/harbor.html', '_blank', 'noopener noreferrer'])
    const thumbnail = link.querySelector('img')!
    expect([thumbnail.getAttribute('src'), thumbnail.getAttribute('referrerpolicy'), thumbnail.getAttribute('loading')])
      .toEqual(['https://cdn.example/harbor', 'no-referrer', 'lazy'])
    pointAt(link)
    // The card names the image and gives no place among the others.
    const caption = view.getByText('harbor')
    const magnified = caption.previousElementSibling!
    expect([magnified.getAttribute('src'), magnified.getAttribute('referrerpolicy')]).toEqual(['https://cdn.example/harbor', 'no-referrer'])
    expect(caption.parentElement?.textContent).toBe('harbor')
    fireEvent.click(link)
    expect(view.queryByRole('dialog')).toBeNull()
    expect(load).not.toHaveBeenCalled()
  })

  it('draws a web image without a source page in a box that is not a link', () => {
    const view = inline([{ remote: { url: 'https://cdn.example/unnamed' } }], cached)
    expect(view.queryByRole('link')).toBeNull()
    expect(view.getByAltText('图片').parentElement?.getAttribute('data-remote')).toBe('image')
  })

  it('leaves out a web image that fails to load, and draws nothing once none of the thumbnails remain', () => {
    const view = inline([found('a'), shot('b.png', '2'), found('c'), found('d')], cached)
    const group = view.getByText('+1').parentElement!
    expect(group.hasAttribute('data-first-missing')).toBe(false)
    fireEvent.error(view.getByAltText('c'))
    expect(view.queryByAltText('c')).toBeNull()
    expect(view.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual(['https://site.example/a.html'])
    expect(view.getByText('+1')).toBeTruthy()
    fireEvent.error(view.getByAltText('a'))
    expect(group.hasAttribute('data-first-missing')).toBe(true)
    expect(view.getByRole('button', { name: 'b.png，点击查看原图' })).toBeTruthy()

    const failing = inline([found('x'), found('y')], cached)
    fireEvent.error(failing.getByAltText('x'))
    fireEvent.error(failing.getByAltText('y'))
    expect(failing.container.childElementCount).toBe(0)
  })

  it('keeps the first thumbnail and counts the others in a container of at most 460px', () => {
    const view = inline([shot('a.png', '1'), found('b'), found('c'), found('d'), found('e')], cached)
    const counts = [...view.container.querySelectorAll('[data-layout]')]
    expect(counts.map(count => [count.getAttribute('data-layout'), count.textContent])).toEqual([['wide', '+2'], ['narrow', '+4']])
    const rest = [...view.container.querySelectorAll('[data-rest]')]
    expect(rest.map(item => item.querySelector('img')?.getAttribute('alt'))).toEqual(['b', 'c'])
    expect(view.getByAltText('a.png').closest('[data-rest]')).toBeNull()

    const pair = inline([found('x'), found('y')], cached)
    expect([...pair.container.querySelectorAll('[data-layout]')].map(count => [count.getAttribute('data-layout'), count.textContent]))
      .toEqual([['narrow', '+1']])
    // A lone image has nothing to count at either width.
    expect(inline([shot('z.png', '8')], cached).container.querySelectorAll('[data-layout]')).toHaveLength(0)

    const stylesheet = readFileSync(resolve(import.meta.dirname, '../src/InlineImages.module.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')
    expect(stylesheet).toContain('.more[data-layout=\'narrow\'] { display: none; }')
    expect(stylesheet).toContain('@container (max-width: 460px) { .item[data-rest], .more[data-layout=\'wide\'], '
      + '.group[data-first-missing] { display: none; } .more[data-layout=\'narrow\'] { display: inline; } }')
  })
})

describe('web images in a gallery', () => {
  const gallery = (images: readonly MessageImageSpec[]) => render(<ImageGallery
    getTriggerProps={contextMenuHook()().getTriggerProps} fileDrag={fileDrag} images={images}
    load={vi.fn(async () => 'blob:unused')} align="start" labels={labels} />)

  it('draws a lone web image in the square box of an image of unknown size, linked to its page', () => {
    const view = gallery([{ remote: { url: 'https://cdn.example/a', name: 'a', href: 'https://site.example/a.html' } }])
    const link = view.getByRole('link', { name: 'a' })
    expect(link.getAttribute('href')).toBe('https://site.example/a.html')
    expect(link.getAttribute('data-variant')).toBe('single')
    expect(link.getAttribute('style')).toContain('width: 240px')
    expect(link.getAttribute('style')).toContain('height: 240px')
    expect(link.querySelector('img')?.getAttribute('referrerpolicy')).toBe('no-referrer')
  })

  it('draws web images among several as tiles the stylesheet sizes', () => {
    const view = gallery([{ remote: { url: 'https://cdn.example/a' } }, { attachment }])
    const box = view.getByAltText('图片').parentElement!
    expect([box.tagName, box.getAttribute('data-variant'), box.getAttribute('style')]).toEqual(['SPAN', 'tile', null])
  })
})
