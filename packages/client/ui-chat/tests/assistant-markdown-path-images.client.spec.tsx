// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MarkdownDelegateProvider } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { fileMediaUrl } from '@deepseek-ai/dsh-util-workspace-path'
import { AssistantMarkdown, localPathMediaUrl } from '../src/client/chat/AssistantMarkdown.tsx'
import { useDetailedPresentation } from './presentation-fixture.client.ts'
import { unusedImageLoader } from './reasoning-component-fixture.tsx'
import { useDisclosure } from '../src/client/chat/use-disclosure.ts'
import { useSearchableHidden } from '../src/client/chat/searchable-hidden.ts'
import type { ChatViewSlotProps } from '../src/client/contract/slots.ts'
import type { AssistantBlock } from '../src/client/contract/snapshot.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const t = ((_key: string) => 'label') as ChatViewSlotProps['t']

function textBlock(text: string): AssistantBlock {
  return { kind: 'text', text }
}

const BASE = 'http://127.0.0.1:3080/'
const MOUNTED_BASE = 'http://127.0.0.1:3080/tools/dsh/'

describe('localPathMediaUrl', () => {
  it('maps an absolute POSIX path to the file route of the document, root or mount', () => {
    const path = encodeURIComponent('/tmp/graph.png')
    for (const [base, root] of [
      [BASE, BASE],
      ['https://127.0.0.1:3080/', 'https://127.0.0.1:3080/'],
      [MOUNTED_BASE, MOUNTED_BASE],
      ['dsh-app://app/', 'dsh-app://app/'],
      ['dsh-app://app/index.html', 'dsh-app://app/'],
      ['http://127.0.0.1:3080/tools/dsh/index.html', MOUNTED_BASE],
    ]) {
      expect(localPathMediaUrl(base!, '/tmp/graph.png')).toBe(`${root!}api/file?path=${path}`)
    }
  })

  it('keeps unsupported application transports inert', () => {
    expect(localPathMediaUrl('about:blank', '/tmp/graph.png')).toBeUndefined()
    expect(localPathMediaUrl('dsh-app://shell/', '/tmp/graph.png')).toBeUndefined()
    expect(localPathMediaUrl('file:///app', '/tmp/graph.png')).toBeUndefined()
    expect(localPathMediaUrl('ws://127.0.0.1:3080/', '/tmp/graph.png')).toBeUndefined()
  })

  it('keeps destinations that cannot be Host-served local files inert', () => {
    expect(localPathMediaUrl(BASE, '')).toBeUndefined()
    expect(localPathMediaUrl(BASE, '//cdn.example.com/x.png')).toBeUndefined()
    expect(localPathMediaUrl(BASE, 'relative.png')).toBeUndefined()
    expect(new URL(localPathMediaUrl(BASE, 'C:\\tmp\\x.png')!).searchParams.get('path')).toBe('C:\\tmp\\x.png')
  })

  it('encodes the full path including spaces', () => {
    expect(localPathMediaUrl(BASE, '/tmp/my graph.png'))
      .toBe(`${BASE}api/file?path=${encodeURIComponent('/tmp/my graph.png')}`)
  })
})

describe('AssistantMarkdown local-path images', () => {
  it.each([BASE, 'dsh-app://app/'])('renders a local image in closing prose through %s', (base) => {
    vi.spyOn(document, 'baseURI', 'get').mockReturnValue(base)
    const { container } = render(
      <AssistantMarkdown renderSlot={() => null} useDisclosure={useDisclosure} useGroupAction={useSearchableHidden}
        usePresentation={useDetailedPresentation}
        blocks={[textBlock('See ![diagram](/tmp/graph.png) for the layout.')]}
        streaming={false}
        loadImage={unusedImageLoader}
        t={t}
      />,
    )
    const image = container.querySelector('img')
    expect(image?.getAttribute('alt')).toBe('diagram')
    const url = new URL(image?.getAttribute('src') ?? '')
    expect(url.pathname).toBe('/api/file')
    expect(url.protocol).toBe(new URL(base).protocol)
    expect(url.searchParams.get('path')).toBe('/tmp/graph.png')
  })

  it('keeps non-absolute destinations inert', () => {
    const { container } = render(
      <AssistantMarkdown renderSlot={() => null} useDisclosure={useDisclosure} useGroupAction={useSearchableHidden}
        usePresentation={useDetailedPresentation}
        blocks={[textBlock('See ![diagram](relative.png).')]}
        streaming={false}
        loadImage={unusedImageLoader}
        t={t}
      />,
    )
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toContain('diagram')
  })

  it('routes settled query-suffixed images through fileImages on local and remote hosts and suppresses streaming images', () => {
    vi.spyOn(document, 'baseURI', 'get').mockReturnValue(BASE)
    const remoteFileImages = {
      fileDrag: { prepare: vi.fn(async () => ({ start: () => true, release: () => {} })), reportFailure: vi.fn() },
      resolve: (path: string) => fileMediaUrl(BASE, path, { sessionId: 's-remote', hostId: 'dev-01' }),
      labels: {
        dragFailed: 'drag failed', open: 'open', dialog: 'dialog', close: 'close', loading: 'loading', failed: 'failed',
      },
    }
    const content = (streaming: boolean) => (
      <MarkdownDelegateProvider fileImages={remoteFileImages}>
        <AssistantMarkdown renderSlot={() => null} useDisclosure={useDisclosure} useGroupAction={useSearchableHidden}
          usePresentation={useDetailedPresentation}
          blocks={[textBlock('![a](/srv/app/a.png) ![b](/srv/app/b.png?v=1)')]}
          streaming={streaming}
          loadImage={unusedImageLoader}
          t={t}
        />
      </MarkdownDelegateProvider>
    )
    const view = render(content(true))
    expect(view.container.querySelectorAll('img')).toHaveLength(0)
    view.rerender(content(false))
    const imgs = [...view.container.querySelectorAll('img')]
    expect(imgs).toHaveLength(2)
    for (const [index, expectedPath] of [['0', '/srv/app/a.png'], ['1', '/srv/app/b.png']] as const) {
      const url = new URL(imgs[Number(index)]!.getAttribute('src') ?? '')
      expect(url.searchParams.get('path')).toBe(expectedPath)
      expect(url.searchParams.get('sessionId')).toBe('s-remote')
      expect(url.searchParams.get('host')).toBe('dev-01')
    }

    const localFileImages = {
      ...remoteFileImages,
      resolve: (path: string) => fileMediaUrl(BASE, path),
    }
    view.rerender(
      <MarkdownDelegateProvider fileImages={localFileImages}>
        <AssistantMarkdown renderSlot={() => null} useDisclosure={useDisclosure} useGroupAction={useSearchableHidden}
          usePresentation={useDetailedPresentation}
          blocks={[textBlock('![c](/tmp/chart.png?v=2)')]}
          streaming={false}
          loadImage={unusedImageLoader}
          t={t}
        />
      </MarkdownDelegateProvider>,
    )
    const localUrl = new URL(view.container.querySelector('img[alt="c"]')?.getAttribute('src') ?? '')
    expect(localUrl.searchParams.get('path')).toBe('/tmp/chart.png')
    expect(localUrl.searchParams.get('host')).toBeNull()
  })
})

it('decodes Markdown URL escapes once before encoding the file query', () => {
  for (const [authored, path] of [
    ['/work/test%20workspace/图.png', '/work/test workspace/图.png'],
    ['/work/100%25%23.png', '/work/100%#.png'],
    ['/work/literal%2520.png', '/work/literal%20.png'],
  ]) expect(new URL(localPathMediaUrl(BASE, authored!)!).searchParams.get('path')).toBe(path)
  expect(localPathMediaUrl(BASE, '/work/bad%escape.png')).toBeUndefined()
})
