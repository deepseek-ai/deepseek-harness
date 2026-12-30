// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { useDisclosure } from '@deepseek-ai/dsh-client-ui-chat/src/client/chat/use-disclosure.ts'
import { cleanup, fireEvent, render } from '@testing-library/react'
import type { StartedToolCall, ToolResultNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ToolCallOwnerProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { MessageImagesContentInput } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots/client'
import { IconGlobeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { searchesByConversationImage, webCardModel, webFetchHref, webPreviewImages } from '../src/client/tool/models/web-card-model.ts'
import { toolRowModel } from '../src/client/tool/models/tool-call-model.ts'
import { GenericToolCard } from '../src/client/tool/toolviews/GenericToolCard.tsx'
import { WebRow, webToolview } from '../src/client/tool/toolviews/web-row.tsx'
import { contextMenuHook, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import { zh } from '@deepseek-ai/dsh-client-ui-conversation/src/client/locales.ts'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'

afterEach(cleanup)


const t = makeTranslate(zh, commonZh)

const SEARCH_ARGS = '{"queries":["deepseek harness"]}'
const FETCH_ARGS = '{"url":"https://example.com/page"}'

interface SearchMeta {
  sources: { url: string; title?: string; snippet?: string; publishedAt?: string; image?: unknown }[]
  truncated: boolean
  answer?: string
}

interface FetchMeta {
  url: string
  statusCode: number
  truncated: boolean
}

/** Persisted web_search result metadata. */
const searchMeta = (over?: Partial<SearchMeta>): SearchMeta => ({
  truncated: false,
  answer: 'A short answer.',
  sources: [
    { url: 'https://example.com/a', title: 'Titled', snippet: 'excerpt', publishedAt: '2026-07-01' },
    { url: 'https://plain.example.org/b' },
  ],
  ...over,
})

/** Persisted metadata of an image search: every source carries the image found on its page. */
const imageSearchMeta = (): SearchMeta => ({
  truncated: false,
  sources: [{
    url: 'https://photos.example.com/bridge',
    title: 'Bridge at sunset',
    image: {
      url: 'https://images.example.com/full.jpg',
      thumbnailUrl: 'https://images.example.com/thumb.webp',
      originUrl: 'https://origin.example.net/bridge.jpg',
      alt: 'A bridge',
    },
  }],
})

/** Persisted web_fetch result metadata. */
const fetchMeta = (over?: Partial<FetchMeta>): FetchMeta => ({
  url: 'https://example.com/page', statusCode: 200, truncated: false, ...over,
})

const runningSearch = (over?: Partial<StartedToolCall>): StartedToolCall => {
  const argsRaw = over?.argsRaw ?? SEARCH_ARGS
  return {
    phase: 'start' as const, args: PartialArguments.fromText(argsRaw), callId: 'c1', name: 'web_search', argsRaw,
    turn: 1, step: 1, time: 1_000, subCalls: [], ...over,
  }
}

const settledSearch = (over?: Partial<ToolResultNode>): ToolResultNode => {
  const call = over?.call === undefined ? { name: 'web_search', argsRaw: SEARCH_ARGS } : over.call
  return {
    kind: 'tool-result', seq: 10, time: 2_000, callId: 'c1',
    name: call?.name ?? '', args: call === null ? PartialArguments.EMPTY : PartialArguments.fromText(call.argsRaw),
    call,
    callTime: 1_000,
    content: [{ type: 'text', text: 'search text' }], isError: false,
    meta: searchMeta(), subCalls: [], ...over,
  }
}

const settledFetch = (over?: Partial<ToolResultNode>): ToolResultNode => {
  const call = over?.call === undefined ? { name: 'web_fetch', argsRaw: FETCH_ARGS } : over.call
  return {
    kind: 'tool-result', seq: 11, time: 2_000, callId: 'c2',
    name: call?.name ?? '', args: call === null ? PartialArguments.EMPTY : PartialArguments.fromText(call.argsRaw),
    call,
    callTime: 1_000,
    content: [{ type: 'text', text: 'fetch body' }], isError: false,
    meta: fetchMeta(), subCalls: [], ...over,
  }
}

describe('webCardModel', () => {
  it('derives a search card from result metadata, projecting every source field', () => {
    expect(webCardModel(settledSearch())).toEqual({
      kind: 'search',
      answer: 'A short answer.',
      truncated: false,
      sources: [
        { url: 'https://example.com/a', title: 'Titled', snippet: 'excerpt', publishedAt: '2026-07-01' },
        { url: 'https://plain.example.org/b' },
      ],
    })
  })

  it('projects the image of an image-search source, leaving out its origin address', () => {
    expect(webCardModel(settledSearch({ meta: imageSearchMeta() }))).toEqual({
      kind: 'search',
      answer: undefined,
      truncated: false,
      sources: [{
        url: 'https://photos.example.com/bridge',
        title: 'Bridge at sunset',
        image: { url: 'https://images.example.com/full.jpg', thumbnailUrl: 'https://images.example.com/thumb.webp', alt: 'A bridge' },
      }],
    })
    // Only the address is required of an image.
    const bare = webCardModel(settledSearch({
      meta: { truncated: false, sources: [{ url: 'https://a.example.com', image: { url: 'https://images.example.com/a.jpg' } }] },
    }))
    expect(bare).toMatchObject({ sources: [{ url: 'https://a.example.com', image: { url: 'https://images.example.com/a.jpg' } }] })
  })

  it.each([
    ['a string', 'https://images.example.com/a.jpg'],
    ['an array', [{ url: 'https://images.example.com/a.jpg' }]],
    ['null', null],
    ['an object without a url', { thumbnailUrl: 'https://images.example.com/t.webp' }],
    ['a non-string url', { url: 7 }],
    ['a non-string thumbnail', { url: 'https://images.example.com/a.jpg', thumbnailUrl: 7 }],
    ['a non-string origin address', { url: 'https://images.example.com/a.jpg', originUrl: false }],
    ['a non-string alt', { url: 'https://images.example.com/a.jpg', alt: ['a'] }],
  ])('returns null when a source image is %s', (_label, image) => {
    expect(webCardModel(settledSearch({
      meta: { truncated: false, sources: [{ url: 'https://a.example.com', image }] },
    }))).toBeNull()
  })

  it.each([
    ['queries with a web result type', '{"queries":["deepseek"],"type":"web"}'],
    ['queries with an image result type', '{"queries":["bridge at sunset"],"type":"image"}'],
    ['a query image given by path', '{"image":{"source":"/work/photos/bridge.png"}}'],
    ['a query image with a region, empty queries, and a result type', '{"image":{"source":"https://images.example.com/a.jpg","region":{"x_min":0.2,"y_max":0.8}},"queries":[],"type":"image"}'],
    ['a query image narrowed by queries', '{"image":{"source":"bridge.png"},"queries":["at night"]}'],
  ])('accepts a search called with %s', (_label, argsRaw) => {
    expect(webCardModel(settledSearch({ call: { name: 'web_search', argsRaw } }))).not.toBeNull()
  })

  it.each([
    ['no queries and no image', '{"type":"image"}'],
    ['empty queries and no image', '{"queries":[]}'],
    ['an unknown result type', '{"queries":["deepseek"],"type":"video"}'],
    ['a blank image source', '{"image":{"source":" "}}'],
    ['an image that is not an object', '{"image":"bridge.png"}'],
    ['a blank query beside an image', '{"image":{"source":"bridge.png"},"queries":[" "]}'],
    ['a region that is not an object', '{"image":{"source":"bridge.png","region":[0,0,1,1]}}'],
    ['a region bound that is not a number', '{"image":{"source":"bridge.png","region":{"x_min":"0.2"}}}'],
  ])('returns null for a search called with %s', (_label, argsRaw) => {
    expect(webCardModel(settledSearch({ call: { name: 'web_search', argsRaw } }))).toBeNull()
  })

  it('carries the search truncation flag and an absent answer', () => {
    const model = webCardModel(settledSearch({ meta: { truncated: true, sources: [] } }))
    expect(model).toEqual({ kind: 'search', answer: undefined, truncated: true, sources: [] })
  })

  it('derives a fetch card from result metadata', () => {
    expect(webCardModel(settledFetch())).toEqual({
      kind: 'fetch', url: 'https://example.com/page', statusCode: 200, truncated: false,
    })
    expect(webCardModel(settledFetch({ meta: fetchMeta({ statusCode: 404, truncated: true }) })))
      .toEqual({ kind: 'fetch', url: 'https://example.com/page', statusCode: 404, truncated: true })
  })

  it('returns null for a running call, since the web card is result-only', () => {
    expect(webCardModel(runningSearch())).toBeNull()
  })

  it('returns null for missing calls, errors, malformed args/meta, and unrelated tools', () => {
    expect(webCardModel(settledSearch({ call: null }))).toBeNull()
    expect(webCardModel(settledSearch({ isError: true }))).toBeNull()
    expect(webCardModel(settledSearch({ call: { name: 'web_search', argsRaw: '{' } }))).toBeNull()
    expect(webCardModel(settledSearch({ meta: undefined }))).toBeNull()
    expect(webCardModel(settledSearch({ meta: { sources: [], truncated: 'yes' } }))).toBeNull()
    expect(webCardModel(settledSearch({ call: { name: 'echo', argsRaw: '{}' } }))).toBeNull()
  })

  it('derives the same cards for the calls a program made, and none for a nested record without metadata', () => {
    expect(webCardModel(settledSearch({ parentCallId: 'program' }))).toEqual(webCardModel(settledSearch()))
    expect(webCardModel(settledSearch({ parentCallId: 'program', meta: imageSearchMeta() }))).toEqual(webCardModel(settledSearch({ meta: imageSearchMeta() })))
    expect(webCardModel(settledFetch({ parentCallId: 'program' }))).toEqual(webCardModel(settledFetch()))
    expect(webCardModel(settledSearch({ parentCallId: 'program', meta: undefined }))).toBeNull()
  })

  it('accepts open-root extensions while validating declared web arguments', () => {
    expect(webCardModel(settledSearch({
      call: { name: 'web_search', argsRaw: '{"queries":["deepseek"],"extension":1}' },
    }))).not.toBeNull()
    expect(webCardModel(settledSearch({
      call: { name: 'web_search', argsRaw: '{"queries":[7]}' },
    }))).toBeNull()
    expect(webCardModel(settledFetch({
      call: { name: 'web_fetch', argsRaw: '{"url":" "}' },
    }))).toBeNull()
  })
})

describe('webPreviewImages', () => {
  it('lists the images a search card loads, named by their source and linked to its page', () => {
    expect(webPreviewImages(webCardModel(settledSearch({ meta: imageSearchMeta() })))).toEqual([{ remote: {
      url: 'https://images.example.com/thumb.webp', name: 'Bridge at sunset', href: 'https://photos.example.com/bridge',
    } }])
  })

  it('lists nothing for a page search, a fetch card, or a row without a card', () => {
    expect(webPreviewImages(webCardModel(settledSearch()))).toEqual([])
    expect(webPreviewImages(webCardModel(settledFetch()))).toEqual([])
    expect(webPreviewImages(null)).toEqual([])
  })
})

describe('searchesByConversationImage', () => {
  const search = (argsRaw: string) => settledSearch({ call: { name: 'web_search', argsRaw } })
  const digest = 'ab'.repeat(32)

  it('is true for a search whose only input is an image of the conversation, however the call names it', () => {
    for (const source of [`sha256:${digest}`, digest, `/dsh/attachments/${digest}.webp`]) {
      expect(searchesByConversationImage(search(JSON.stringify({ image: { source } })))).toBe(true)
      expect(searchesByConversationImage(search(JSON.stringify({ image: { source }, queries: [] })))).toBe(true)
    }
    expect(searchesByConversationImage(runningSearch({ argsRaw: JSON.stringify({ image: { source: digest } }) }))).toBe(true)
  })

  it('agrees with the row summary: a source is named by its host or worded as a conversation image, never neither', () => {
    for (const source of ['https://images.example.com/full.jpg', ' https://images.example.com/full.jpg ', `sha256:${digest}`, ` ${digest} `]) {
      const block = search(JSON.stringify({ image: { source } }))
      const named = toolRowModel('web_search', block).summary !== ''
      expect({ source, named, conversation: searchesByConversationImage(block) })
        .toEqual({ source, named: source.includes('https://'), conversation: !source.includes('https://') })
    }
  })

  it('is false when query text, an image address, or no image names the search, and for other tools', () => {
    expect(searchesByConversationImage(search(JSON.stringify({ image: { source: digest }, queries: ['at night'] })))).toBe(false)
    expect(searchesByConversationImage(search('{"image":{"source":"https://images.example.com/full.jpg"}}'))).toBe(false)
    expect(searchesByConversationImage(search('{"image":{"source":" "}}'))).toBe(false)
    expect(searchesByConversationImage(search('{"image":{"source":7}}'))).toBe(false)
    expect(searchesByConversationImage(search('{"image":"sha256:abab"}'))).toBe(false)
    expect(searchesByConversationImage(settledSearch())).toBe(false)
    expect(searchesByConversationImage(settledFetch())).toBe(false)
    expect(searchesByConversationImage(settledSearch({ call: null }))).toBe(false)
  })
})

describe('webFetchHref', () => {
  it('returns only an http(s) web_fetch URL', () => {
    expect(webFetchHref(settledFetch())).toBe('https://example.com/page')
    expect(webFetchHref(settledFetch({ call: { name: 'web_fetch', argsRaw: '{"url":"http://a.test/"}' } })))
      .toBe('http://a.test/')
    expect(webFetchHref(settledFetch({ call: { name: 'web_fetch', argsRaw: '{"url":"javascript:alert(1)"}' } })))
      .toBeUndefined()
    expect(webFetchHref(settledFetch({ call: { name: 'web_fetch', argsRaw: '{"url":"not a url"}' } }))).toBeUndefined()
    expect(webFetchHref(settledFetch({ call: { name: 'web_fetch', argsRaw: '{"url":1}' } }))).toBeUndefined()
    expect(webFetchHref(settledFetch({ call: null }))).toBeUndefined()
    expect(webFetchHref(settledSearch())).toBeUndefined()
  })
})

/** The web addresses a gallery input displays. */
function webPreviewAddresses({ images }: MessageImagesContentInput): string {
  return images.flatMap(image => 'remote' in image ? [image.remote.url] : []).join(' ')
}

describe('chat row web body', () => {
  const ownerProps = (block: StartedToolCall | ToolResultNode, toolName: string): ToolCallOwnerProps => ({
    useDisclosure, callId: block.callId, toolName, ...('kind' in block ? { phase: 'result' as const, block: block } : { phase: block.phase, block: block }), openFile: vi.fn(), loadImage: vi.fn(() => Promise.reject(new Error('not used'))),
  })
  // WebRow reads only toolName/block off the full runtime share plus the locale
  // seat; the standard kit is unused, so the cast supplies the owner slice and
  // `t` alone (as BashRow's tests do for the terminal card).
  const rowProps = (block: StartedToolCall | ToolResultNode, toolName: string): Parameters<typeof WebRow>[0] =>
    ({ ...ownerProps(block, toolName), t } as unknown as Parameters<typeof WebRow>[0])
  /** Records what a row asks the image gallery Factory to draw. */
  const previewed = vi.fn<(name: string, input: MessageImagesContentInput) => void>()
  afterEach(() => { previewed.mockClear() })
  /** Stands in for the image gallery Factory: one marked element naming the addresses it would load. */
  const renderFactorySlot: PropsRenderFactories['renderFactorySlot'] = (name, props) => {
    const input = props as MessageImagesContentInput
    previewed(name, input)
    return <span data-testid="preview">{webPreviewAddresses(input)}</span>
  }

  /** The whole summary row is the expand toggle (ToolRow's unified interaction). */
  const toggleRow = (view: { container: HTMLElement }) => {
    fireEvent.click(view.container.querySelector('[data-expandable]')!)
  }

  it('the WebRow collapses to the summary row, expanding to the full search card', () => {
    const globe = render(<IconGlobeOutlineRegular />).container.querySelector('svg')!.outerHTML
    const view = render(<WebRow {...rowProps(settledSearch(), 'web_search')} useContextMenu={contextMenuHook()} />)
    // Collapsed: the summary row alone, no card in the DOM.
    expect(view.getByText('网页搜索')).toBeTruthy()
    expect(view.container.querySelector('svg')?.outerHTML).toBe(globe)
    expect(view.queryByText('Titled')).toBeNull()
    expect(view.container.querySelector('[data-web]')).toBeNull()
    toggleRow(view)
    // Expanded: the resident search card with every source field.
    expect(view.getByText('Titled')).toBeTruthy()
    expect(view.getByText('excerpt')).toBeTruthy()
    // hostname fallback for the source with no title
    expect(view.getByText('plain.example.org')).toBeTruthy()
    // A search without images has no preview to draw.
    expect(previewed).not.toHaveBeenCalled()
  })

  it('a collapsed image search previews its images at the end of the row until the card opens', () => {
    const props = rowProps(settledSearch({
      call: { name: 'web_search', argsRaw: '{"queries":["bridge at sunset"],"type":"image"}' },
      meta: imageSearchMeta(),
    }), 'web_search')
    const view = render(<WebRow {...props} renderFactorySlot={renderFactorySlot} useContextMenu={contextMenuHook()} />)
    expect(previewed).toHaveBeenLastCalledWith('conversation.images.content', {
      images: [{ remote: {
        url: 'https://images.example.com/thumb.webp', name: 'Bridge at sunset', href: 'https://photos.example.com/bridge',
      } }],
      loadImage: props.loadImage, align: 'start', inline: true,
    })
    expect(view.getByTestId('preview').textContent).toBe('https://images.example.com/thumb.webp')
    toggleRow(view)
    expect(view.queryByTestId('preview')).toBeNull()
    expect(view.getByRole('img', { name: 'A bridge' })).toBeTruthy()
    toggleRow(view)
    expect(view.getByTestId('preview')).toBeTruthy()
  })

  it('the WebRow of an image search expands to thumbnails that link to their source pages', () => {
    const view = render(<WebRow {...rowProps(settledSearch({
      call: { name: 'web_search', argsRaw: '{"queries":["bridge at sunset"],"type":"image"}' },
      meta: imageSearchMeta(),
    }), 'web_search')} renderFactorySlot={renderFactorySlot} useContextMenu={contextMenuHook()} />)
    // Collapsed: the queries summarize the call as they do for a page search.
    expect(view.getByText('bridge at sunset')).toBeTruthy()
    expect(view.container.querySelector('[data-web]')).toBeNull()
    toggleRow(view)
    const thumbnail = view.getByRole('img', { name: 'A bridge' })
    expect(thumbnail.getAttribute('src')).toBe('https://images.example.com/thumb.webp')
    const link = view.getByRole('link', { name: /Bridge at sunset/u })
    expect(link.getAttribute('href')).toBe('https://photos.example.com/bridge')
    // The origin address is never loaded or linked.
    expect(view.container.innerHTML).not.toContain('origin.example.net')
  })

  it.each([
    ['words for an image of the conversation named by its id', `{"image":{"source":"sha256:${'ab'.repeat(32)}"}}`, '会话里的图片'],
    ['words for an image of the conversation named by a read-only path', '{"image":{"source":"/dsh/attachments/abab.webp"},"type":"image"}', '会话里的图片'],
    ['the host of a URL image', '{"image":{"source":"https://images.example.com/full.jpg?size=3000"}}', 'images.example.com'],
    ['its queries when it has both', `{"image":{"source":"${'ab'.repeat(32)}"},"queries":["at night"]}`, 'at night'],
  ])('a search by image is summarized by %s', (_label, argsRaw, summary) => {
    const view = render(<WebRow {...rowProps(settledSearch({
      call: { name: 'web_search', argsRaw }, meta: imageSearchMeta(),
    }), 'web_search')} renderFactorySlot={renderFactorySlot} useContextMenu={contextMenuHook()} />)
    expect(view.getByText(summary)).toBeTruthy()
    // The id the call names the image by is never shown.
    expect(view.container.textContent).not.toContain('abab')
    toggleRow(view)
    expect(view.getByRole('img', { name: 'A bridge' })).toBeTruthy()
  })

  it('a search a program made has the same row: its images at the end while collapsed, its card when open', () => {
    const props = rowProps(settledSearch({
      parentCallId: 'program',
      call: { name: 'web_search', argsRaw: '{"queries":["bridge at sunset"],"type":"image"}' },
      meta: imageSearchMeta(),
    }), 'web_search')
    const view = render(<WebRow {...props} renderFactorySlot={renderFactorySlot} useContextMenu={contextMenuHook()} />)
    expect(previewed).toHaveBeenLastCalledWith('conversation.images.content', {
      images: [{ remote: {
        url: 'https://images.example.com/thumb.webp', name: 'Bridge at sunset', href: 'https://photos.example.com/bridge',
      } }],
      loadImage: props.loadImage, align: 'start', inline: true,
    })
    expect(view.getByTestId('preview')).toBeTruthy()
    toggleRow(view)
    expect(view.queryByTestId('preview')).toBeNull()
    expect(view.container.querySelector('[data-web="search"]')).not.toBeNull()
    expect(view.getByRole('link', { name: /Bridge at sunset/u }).getAttribute('href')).toBe('https://photos.example.com/bridge')
    // The text the model received is not what the row opens to.
    expect(view.queryByText('search text')).toBeNull()
  })

  it('the WebRow expands to the fetch card, titled Fetch', () => {
    const view = render(<WebRow {...rowProps(settledFetch(), 'web_fetch')} useContextMenu={contextMenuHook()} />)
    expect(view.getByText('网页获取')).toBeTruthy()
    expect(view.container.querySelector('[data-web]')).toBeNull()
    toggleRow(view)
    // The url shows as the card's link; scope to the card.
    const card = view.container.querySelector('[data-web="fetch"]')
    expect(card?.querySelector('a')?.getAttribute('href')).toBe('https://example.com/page')
    expect(view.getByText('HTTP 200')).toBeTruthy()
  })

  it('the collapsed WebRow summary opens the fetch URL in a new tab without expanding', () => {
    const view = render(<WebRow {...rowProps(settledFetch(), 'web_fetch')} useContextMenu={contextMenuHook()} />)
    const link = view.getByRole('link', { name: 'https://example.com/page' })
    expect(link.getAttribute('href')).toBe('https://example.com/page')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    // jsdom does not implement navigation; cancel it after the row's handlers run.
    link.addEventListener('click', (event) => { event.preventDefault() })
    fireEvent.click(link)
    fireEvent.keyDown(link, { key: 'Enter' })
    expect(view.container.querySelector('[data-web]')).toBeNull()
  })

  it('a failed web fetch keeps its plain error summary', () => {
    const view = render(<WebRow {...rowProps(settledFetch({ isError: true }), 'web_fetch')} useContextMenu={contextMenuHook()} />)
    expect(view.queryByRole('link')).toBeNull()
  })

  /** A settled web_fetch transport failure as the provider records it. */
  const transportFailure = (code: string, text: string, toolName = 'web_fetch') => settledFetch({
    call: { name: toolName, argsRaw: FETCH_ARGS },
    isError: true,
    content: [{ type: 'text', text }],
    meta: undefined,
    error: { name: 'WebError', code },
  })

  it.each([
    ['WEB_FETCH_DNS_FAILED', 'could not resolve the host name (ENOTFOUND): getaddrinfo ENOTFOUND example.com', '无法解析域名，请检查网络、代理或 DNS 设置'],
    ['WEB_FETCH_CONNECTION_REFUSED', 'the server refused the connection (ECONNREFUSED): connect ECONNREFUSED 127.0.0.1:8080', '连接被拒绝，请检查地址、端口或代理'],
    ['WEB_FETCH_CONNECTION_TIMEOUT', 'the connection timed out (UND_ERR_CONNECT_TIMEOUT): Connect Timeout Error', '连接超时，请检查网络或代理后重试'],
    ['WEB_FETCH_CERTIFICATE_INVALID', 'the server certificate could not be verified (CERT_HAS_EXPIRED): certificate has expired', '安全证书校验失败，请检查系统时间、代理或证书配置'],
    ['WEB_FETCH_CONNECTION_INTERRUPTED', 'the connection was interrupted (UND_ERR_SOCKET): other side closed', '连接中断，请稍后重试'],
    ['WEB_FETCH_NETWORK_UNREACHABLE', 'the network or host is unreachable (ENETUNREACH): connect ENETUNREACH 10.0.0.1:443', '网络或主机不可达，请检查网络连接或代理'],
    ['WEB_FETCH_NETWORK_ERROR', 'the network request failed (EPROTO): write EPROTO', '网络请求失败，详情见输出'],
  ])('a %s web fetch leads with its localized summary and keeps the detail in the output', (code, detail, summary) => {
    const text = `Error: web fetch failed: ${detail}`
    const view = render(<WebRow {...rowProps(transportFailure(code, text), 'web_fetch')} useContextMenu={contextMenuHook()} />)
    expect(view.getByText(summary)).toBeTruthy()
    expect(view.queryByText(text)).toBeNull()
    toggleRow(view)
    expect(view.getByText(text)).toBeTruthy()
  })

  it('a failure without a transport failure code keeps the recorded first line', () => {
    const text = 'Error: unsupported content type "image/png"'
    const view = render(<WebRow {...rowProps(transportFailure('WEB_UNSUPPORTED_CONTENT_TYPE', text), 'web_fetch')} useContextMenu={contextMenuHook()} />)
    expect(view.getByText(text)).toBeTruthy()
  })

  it('a web search failure keeps the recorded first line even with a fetch failure code', () => {
    const text = 'Error: web search failed'
    const view = render(<WebRow {...rowProps(transportFailure('WEB_FETCH_NETWORK_ERROR', text, 'web_search'), 'web_search')} useContextMenu={contextMenuHook()} />)
    expect(view.getByText(text)).toBeTruthy()
  })

  it('a running web call is the summary row alone, with nothing to expand', () => {
    const view = render(<WebRow {...rowProps(runningSearch(), 'web_search')} useContextMenu={contextMenuHook()} />)
    expect(view.getByText('网页搜索')).toBeTruthy()
    expect(view.queryByText('Titled')).toBeNull()
    // No card material and no expandable body: clicking the row reveals nothing.
    expect(view.container.querySelector('[data-expandable]')).toBeNull()
    expect(view.container.querySelector('[data-web]')).toBeNull()
  })

  it('a failed web call keeps the summary row without the card', () => {
    const view = render(<WebRow {...rowProps(settledSearch({
      isError: true,
    }), 'web_search')} useContextMenu={contextMenuHook()} />)
    expect(view.getByText('网页搜索')).toBeTruthy()
    expect(view.container.querySelector('[data-web]')).toBeNull()
    // The row reflects the error state so the summary line still reads as failed.
    expect(view.container.querySelector('[data-state="error"]')).not.toBeNull()
    expect(view.container.querySelector('[data-state="error"] svg')).not.toBeNull()
  })

  it('the GenericToolCard fallback does not promote an unknown tool from metadata alone', () => {
    const view = render(<GenericToolCard {...ownerProps(settledSearch({
      call: { name: 'fx-web', argsRaw: SEARCH_ARGS },
    }), 'fx-web')} t={t}
    getFileTriggerProps={() => ({})} />)
    toggleRow(view)
    expect(view.container.querySelector('[data-web]')).toBeNull()
    expect(view.getByText('search text')).toBeTruthy()
  })

  it('the GenericToolCard fallback keeps the plain row for a non-web call', () => {
    const view = render(<GenericToolCard {...ownerProps(settledSearch({
      call: { name: 'echo', argsRaw: '{}' },
      meta: undefined,
    }), 'echo')} t={t}
    getFileTriggerProps={() => ({})} />)
    expect(view.container.querySelector('[data-web]')).toBeNull()
  })
})

describe('web toolview registration', () => {
  it('registers one WebRow under both web_search and web_fetch', () => {
    const registered: { key: string; locale: unknown; component: unknown }[] = []
    const ctx = {
      slots: {
        inject: (_name: string, callback: () => Iterable<() => void>) => {
          for (const _dispose of callback()) { /* exhaust transactional setup */ }
          return () => undefined
        },
        register: (options: { name: string; key: string; locale?: string }, component: unknown) => {
          registered.push({ key: options.key, locale: options.locale, component })
          return () => {}
        },
      },
    } as unknown as import('@deepseek-ai/cordis').Context
    webToolview.apply(ctx)
    expect(registered.map(r => r.key)).toEqual(['web_search', 'web_fetch'])
    // Both keys claim the conversation locale seat ToolRow's body copy needs.
    expect(registered.map(r => r.locale)).toEqual(['conversation', 'conversation'])
    // One component under both keys, not two thin rows.
    expect(registered[0]?.component).toBe(WebRow)
    expect(registered[1]?.component).toBe(WebRow)
    expect(webToolview.inject).toEqual(['slots'])
  })
})
