// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { fileMediaUrl } from '@deepseek-ai/dsh-util-workspace-path'
import { MarkdownDelegateProvider } from '../src/client/markdown/MarkdownDelegate.tsx'
import { MarkdownText } from './markdown-test-components.tsx'
import { parseGfm, parseGfmWithMath } from '../src/client/markdown/parse.ts'
import css from '../src/client/markdown/MarkdownText.module.css'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })
const fileDrag = { prepare: vi.fn(async () => ({ start: () => true, release: () => {} })), reportFailure: vi.fn() }
const labels = { dragFailed: 'Image drag failed', open: 'View full image', dialog: 'Image preview', close: 'Close preview', loading: 'Loading image', failed: 'Image unavailable' }
const fileImages = { fileDrag, resolve: (path: string) => `https://example.com/api/file?path=${encodeURIComponent('/workspace/' + path)}`, labels }
function mount(text: string, streaming = false) {
  const openFile = vi.fn()
  const view = render(<MarkdownDelegateProvider openFile={openFile} fileImages={fileImages}>
    <MarkdownText text={text} streaming={streaming} />
  </MarkdownDelegateProvider>)
  return { ...view, openFile }
}

it('loads Desktop inline and hover previews through the file route after streaming settles', () => {
  vi.useFakeTimers()
  const path = '/work/测试 图片#100%.png'
  const src = fileMediaUrl('dsh-app://app/', path)!
  const images = { fileDrag, resolve: (value: string) => fileMediaUrl('dsh-app://app/', value), labels }
  const text = `![图片](<${encodeURI(path).replace('#', '%23')}>)\n\n[打开图片](<${encodeURI(path).replace('#', '%23')}>)`
  const openFile = vi.fn()
  const content = (streaming: boolean) => <MarkdownDelegateProvider fileImages={images} openFile={openFile}>
    <MarkdownText text={text} streaming={streaming} />
  </MarkdownDelegateProvider>
  const view = render(content(true))
  expect(view.container.querySelector('img')).toBeNull()
  view.rerender(content(false))
  const inline = screen.getByRole('img').getAttribute('src')
  expect(inline?.replace(/&load=\d+$/u, '')).toBe(src)
  const trigger = screen.getByRole('button', { name: 'View full image: 图片' })
  trigger.focus()
  fireEvent.click(trigger)
  expect(screen.getByRole('dialog').querySelector('img')?.getAttribute('src')).toBe(inline)
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(trigger)
  const link = screen.getByRole('button', { name: '打开图片' })
  fireEvent.pointerEnter(link.parentElement!)
  act(() => { vi.advanceTimersByTime(500) })
  expect(screen.getByAltText(path).getAttribute('src')?.replace(/&load=\d+$/u, '')).toBe(src)
  fireEvent.error(screen.getByAltText(path))
  expect(screen.getByText(labels.failed)).toBeTruthy()
  fireEvent.click(link)
  expect(openFile).toHaveBeenCalledWith(path, undefined)
})

it('opens inline images in the shared lightbox, restores focus, and never opens the sidebar', () => {
  const { openFile } = mount('![Compare](<.artifacts/对比 image.png>)')
  const trigger = screen.getByRole('button', { name: 'View full image: Compare' })
  trigger.focus()
  expect(new URL(screen.getByRole('img').getAttribute('src')!).searchParams.get('path')).toBe('/workspace/.artifacts/对比 image.png')
  fireEvent.click(trigger)
  expect(screen.getByRole('dialog', { name: 'Image preview' })).toBeTruthy()
  fireEvent.keyDown(window, { key: 'Tab' })
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close preview' }))
  fireEvent.click(screen.getByRole('button', { name: 'Close preview' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(trigger)
  expect(openFile).not.toHaveBeenCalled()
})

it.each([
  ['assets/my%20photo.png', 'my photo.png'],
  ['assets/%E5%9B%BE%E7%89%87.png', '图片.png'],
  ['C:%5Cassets%5Cmy%20photo.png', 'my photo.png'],
])('prepares the decoded basename for %s', async (destination, name) => {
  fileDrag.prepare.mockClear()
  mount(`![source](${destination})`)
  await act(async () => { fireEvent.pointerEnter(screen.getByRole('img')) })
  expect(fileDrag.prepare).toHaveBeenCalledWith(expect.objectContaining({ name }), expect.any(AbortSignal))
})

it('uses the decoded file path for the image menu and drag source when the destination has a query', async () => {
  const getTriggerProps = vi.fn(() => ({}))
  const resourceAddress = vi.fn(() => 'dsh-resource://file/session/s/chat%20pixel.png')
  render(<MarkdownDelegateProvider getTriggerProps={getTriggerProps} fileImages={{ ...fileImages, resourceAddress }}>
    <MarkdownText text="![chat pixel](./chat%20pixel.png?v=1)" />
  </MarkdownDelegateProvider>)
  expect(getTriggerProps).toHaveBeenCalledWith(expect.objectContaining({ kind: 'image', path: './chat pixel.png' }))
  await act(async () => { fireEvent.pointerDown(screen.getByRole('img'), { button: 0, buttons: 1 }) })
  expect(resourceAddress).toHaveBeenCalledWith('./chat pixel.png')
  expect(fileDrag.prepare).toHaveBeenCalledWith(expect.objectContaining({
    name: 'chat pixel.png', resourceAddress: 'dsh-resource://file/session/s/chat%20pixel.png',
  }), expect.any(AbortSignal))
})

it('loads a link preview only after hover dwell and keeps its existing sidebar activation', () => {
  vi.useFakeTimers()
  const { openFile } = mount('[View comparison](.artifacts/对比%20image.png)')
  const link = screen.getByRole('button', { name: 'View comparison' })
  expect(screen.queryByRole('img')).toBeNull()
  fireEvent.pointerEnter(link.parentElement!)
  act(() => { vi.advanceTimersByTime(499) })
  expect(screen.queryByRole('img')).toBeNull()
  act(() => { vi.advanceTimersByTime(1) })
  const image = screen.getByRole('img')
  expect(new URL(image.getAttribute('src')!).searchParams.get('path')).toBe('/workspace/.artifacts/对比 image.png')
  fireEvent.load(image)
  expect(screen.queryByText('Loading image')).toBeNull()
  fireEvent.pointerDown(link)
  fireEvent.click(link)
  expect(screen.queryByRole('img')).toBeNull()
  expect(openFile).toHaveBeenCalledWith('.artifacts/对比 image.png', undefined)
})

it('supports keyboard previews, Escape dismissal, and an inert failure state', () => {
  mount('[View comparison](graph.png)')
  const link = screen.getByRole('button', { name: 'View comparison' })
  // jsdom does not model keyboard input modality for :focus-visible.
  vi.spyOn(link, 'matches').mockReturnValue(true)
  act(() => { link.focus() })
  fireEvent.error(screen.getByRole('img'))
  expect(screen.getByText('Image unavailable')).toBeTruthy()
  fireEvent.keyDown(link, { key: 'Escape' })
  expect(screen.queryByText('Image unavailable')).toBeNull()
})

it('leaves non-image links and streaming paths without a preview', () => {
  mount('[Report](report.pdf)')
  fireEvent.focus(screen.getByRole('button', { name: 'Report' }))
  expect(screen.queryByRole('img')).toBeNull()
  cleanup()
  mount('![Compare](image.png)', true)
  expect(screen.queryByRole('img')).toBeNull()
})

it('keeps image-only links as one activation target', () => {
  const { container, openFile } = mount('[![Compare](image.png)](image.png)')
  expect(container.querySelectorAll('button')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button'))
  expect(openFile).toHaveBeenCalledWith('image.png', undefined)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it.each([parseGfm, parseGfmWithMath])('recovers standalone bare-space paths without promoting code or escaped syntax', (parse) => {
  const source = '![图](/work/test workspace/测试文件/图.png)'
  expect(parse(source).children[0]).toMatchObject({ children: [{ type: 'image', url: '/work/test workspace/测试文件/图.png' }] })
  for (const example of ['`' + source + '`', '```md\n' + source + '\n```', '\\' + source, 'Example: ' + source,
    '![图](https://example.com/test image.png)', '![图](/work/test (image).png)']) {
    expect(JSON.stringify(parse(example))).not.toContain('"type":"image"')
  }
})

it('keeps an unavailable image link navigable without showing a hover preview', () => {
  const openFile = vi.fn()
  render(<MarkdownDelegateProvider openFile={openFile} fileImages={{ ...fileImages, resolve: () => undefined }}>
    <MarkdownText text="[Image](relative.png)" />
  </MarkdownDelegateProvider>)
  const link = screen.getByRole('button', { name: 'Image' })
  fireEvent.focus(link)
  expect(screen.queryByRole('img')).toBeNull()
  fireEvent.click(link)
  expect(openFile).toHaveBeenCalledWith('relative.png', undefined)
})

it('emits an unparsable file image URL unchanged', () => {
  render(<MarkdownDelegateProvider openFile={vi.fn()} fileImages={{ ...fileImages, resolve: () => 'relative.png' }}>
    <MarkdownText text="![Compare](image.png)" />
  </MarkdownDelegateProvider>)
  expect(screen.getByRole('img').getAttribute('src')).toBe('relative.png')
})

it('labels empty-alt image activation and retains a localized failure description', () => {
  mount('![](image.png)')
  expect(screen.getByRole('button', { name: 'View full image' })).toBeTruthy()
  fireEvent.error(document.querySelector('img')!)
  expect(screen.getByText('Image unavailable · image.png')).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
})

it('routes settled query-suffixed paths through fileImages on both local and remote hosts and never falls back to pathImages while streaming', () => {
  const pathImages = { resolve: vi.fn((value: string) => `https://example.com/api/file?path=${encodeURIComponent(value)}`) }
  const remoteResolve = vi.fn((path: string) => `https://example.com/api/file?path=${encodeURIComponent(path)}&sessionId=s1&host=dev-01`)
  const remoteImages = { fileDrag, resolve: remoteResolve, labels }

  // Streaming absolute or query-suffixed paths must not fall back to local pathImages.
  const view = render(
    <MarkdownDelegateProvider openFile={vi.fn()} fileImages={remoteImages}>
      <MarkdownText text={'![streamed](/srv/app/pic.png) ![queried](/srv/app/pic.png?v=1) ![web](https://cdn.example.com/ok.png?w=2)'} streaming pathImages={pathImages} />
    </MarkdownDelegateProvider>,
  )
  expect(pathImages.resolve).not.toHaveBeenCalled()
  const streamingImgs = [...view.container.querySelectorAll('img')]
  expect(streamingImgs.map(img => img.getAttribute('src'))).toEqual(['https://cdn.example.com/ok.png?w=2'])

  // Once settled, both plain and query-suffixed paths route through host-aware fileImages; HTTP(S) keeps its query.
  view.rerender(
    <MarkdownDelegateProvider openFile={vi.fn()} fileImages={remoteImages}>
      <MarkdownText text={'![streamed](/srv/app/pic.png) ![queried](/srv/app/pic.png?v=1) ![web](https://cdn.example.com/ok.png?w=2)'} streaming={false} pathImages={pathImages} />
    </MarkdownDelegateProvider>,
  )
  expect(pathImages.resolve).not.toHaveBeenCalled()
  expect(remoteResolve).toHaveBeenCalledWith('/srv/app/pic.png')
  const settledImgs = [...view.container.querySelectorAll('img')]
  expect(settledImgs).toHaveLength(3)
  for (const alt of ['streamed', 'queried']) {
    const src = settledImgs.find(img => img.getAttribute('alt') === alt)?.getAttribute('src') ?? ''
    expect(src).toContain('path=%2Fsrv%2Fapp%2Fpic.png')
    expect(src).toContain('host=dev-01')
    expect(src).toContain('sessionId=s1')
  }
  expect(settledImgs.find(img => img.getAttribute('alt') === 'web')?.getAttribute('src')).toBe('https://cdn.example.com/ok.png?w=2')

  // Local delegate also resolves settled query-suffixed local paths through fileImages without falling back.
  const localResolve = vi.fn((path: string) => `https://example.com/api/file?path=${encodeURIComponent(path)}`)
  view.rerender(
    <MarkdownDelegateProvider openFile={vi.fn()} fileImages={{ fileDrag, resolve: localResolve, labels }}>
      <MarkdownText text={'![local-q](/tmp/chart.png?v=1)'} streaming={false} pathImages={pathImages} />
    </MarkdownDelegateProvider>,
  )
  expect(pathImages.resolve).not.toHaveBeenCalled()
  expect(localResolve).toHaveBeenCalledWith('/tmp/chart.png')
  expect(view.container.querySelector('img[alt="local-q"]')?.getAttribute('src')).toContain('path=%2Ftmp%2Fchart.png')
})

it.each([parseGfm, parseGfmWithMath])('uses the shared image categories for bare-space recovery', (parse) => {
  for (const extension of ['avif', 'tif', 'tiff', 'heic', 'heif']) {
    expect(parse(`![图](/work/test dir/photo.${extension})`).children[0])
      .toMatchObject({ children: [{ type: 'image', url: `/work/test dir/photo.${extension}` }] })
  }
  expect(JSON.stringify(parse('![report](/work/test dir/report.pdf)'))).not.toContain('"type":"image"')
})

it('uses the fallback filename for an external image URL without a path', () => {
  mount('![Remote](https://example.com/)')
  expect(screen.getByRole('img').getAttribute('src')).toBe('https://example.com/')
})

/** How each rendered image participates in its paragraph: on a line of its own, or inline. */
const imageLayout = (container: HTMLElement) => [...container.querySelectorAll('button')]
  .map(button => button.classList.contains(css.imageLine!) ? 'line' : 'inline')

it.each([
  ['a caption on the next line', '![a](a.png)\nSource: one', ['line'], 0],
  ['a caption after a hard break', '![a](a.png)  \nSource: one', ['line'], 0],
  ['a lead line above', 'Result:\n![a](a.png)', ['line'], 0],
  ['a hard break above', 'Result:  \n![a](a.png)', ['line'], 1],
  ['captions that are plain text', '![a](a.png)\nSource: one\n![b](b.png)\nSource: two', ['line', 'line'], 0],
  ['a caption that is a link', '![a](a.png)\n[Source](https://example.com/)', ['line'], 0],
  ['a caption in a tight list item', '- Bridge\n  ![a](a.png)\n  Source: one', ['line'], 0],
  ['a reference image over its caption', '![a][ref]\nSource: one\n\n[ref]: a.png', ['line'], 0],
])('gives an image its own line beside %s', (_name, text, layout, breaks) => {
  const { container } = mount(text)
  expect(imageLayout(container)).toEqual(layout)
  expect(container.querySelectorAll('br')).toHaveLength(breaks)
})

it.each([
  ['a lone image', '![a](a.png)', ['inline'], 0],
  ['images on consecutive lines', '![a](a.png)\n![b](b.png)', ['inline', 'inline'], 0],
  ['images around a hard break', '![a](a.png)  \n![b](b.png)', ['inline', 'inline'], 1],
  ['an image inside a sentence', 'Press ![a](a.png) to continue.\nThen wait.', ['inline'], 0],
  ['an image that starts a sentence', '![a](a.png) opens the menu.', ['inline'], 0],
  ['images in a table cell', '| Shot |\n| --- |\n| ![a](a.png) ![b](b.png) |', ['inline', 'inline'], 0],
])('keeps the inline layout of %s', (_name, text, layout, breaks) => {
  const { container } = mount(text)
  expect(imageLayout(container)).toEqual(layout)
  expect(container.querySelectorAll('br')).toHaveLength(breaks)
})

it('keeps the caption on its own line while an image streams and after it fails', () => {
  const text = '![Bridge](a.png)\nSource: one'
  const streaming = mount(text, true)
  expect(streaming.container.querySelector('p > span')?.classList).toContain(css.imageLine)
  cleanup()
  const { container } = mount(text)
  fireEvent.error(screen.getByRole('img'))
  expect(screen.getByText('Image unavailable · Bridge').classList).toContain(css.imageLine)
  expect(container.textContent).toContain('Source: one')
})

it('lays out a caption the same way without an image delegate', () => {
  const { container } = render(<MarkdownText text={'![Bridge](https://example.com/a.png)  \nSource: one'} />)
  expect(screen.getByRole('img').classList).toContain(css.imageLine)
  expect(container.querySelector('br')).toBeNull()
})

it.each([
  ['a caption below', '![a](a.png)\nSource: one', [[false, true]]],
  ['a lead line above', 'Result:\n![a](a.png)', [[true, false]]],
  ['text on both sides', 'Result:\n![a](a.png)\nSource: one', [[true, true]]],
  ['captions of two images', '![a](a.png)\nSource: one\n![b](b.png)\nSource: two', [[false, true], [true, true]]],
])('spaces an image only from the content of its own paragraph: %s', (_name, text, sides) => {
  const { container } = mount(text)
  expect([...container.querySelectorAll('button')].map(({ classList }) =>
    [classList.contains(css.contentAbove!), classList.contains(css.contentBelow!)])).toEqual(sides)
})
