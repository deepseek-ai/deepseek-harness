// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { readTextSelection, selectedText } from '../src/client/chat/text-selection.ts'

function readSelection(root: HTMLElement, selection: Selection | null) {
  const result = readTextSelection(root, selection)
  return result === null ? null : { text: selectedText(result) }
}

const markdownLabels = {
  code: { copyLabel: 'Copy', copiedLabel: 'Copied' },
  footnotes: 'Footnotes',
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('quote selection', () => {
  it('extracts one source block and omits Markdown control copy', () => {
    const view = render(
      <div data-chat-flow="">
        <div data-text-interaction-source="">
          <span>Hello </span>
          <button type="button">Copy</button>
          <span>world</span>
        </div>
      </div>,
    )
    const root = view.container.querySelector<HTMLElement>('[data-chat-flow]')!
    const sourceRoot = view.container.querySelector<HTMLElement>('[data-text-interaction-source]')!
    const range = document.createRange()
    range.selectNodeContents(sourceRoot)
    range.getBoundingClientRect = () => ({ left: 10, top: 20, width: 30, height: 10 }) as DOMRect
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    expect(readSelection(root, selection)).toMatchObject({
      text: 'Hello world',
    })
  })

  it('rejects cross-block and pending text selections', () => {
    const view = render(
      <div data-chat-flow="">
        <div data-text-interaction-source="">one</div>
        <span>pending</span>
        <div data-text-interaction-source="">two</div>
      </div>,
    )
    const root = view.container.querySelector<HTMLElement>('[data-chat-flow]')!
    const sources = view.container.querySelectorAll('[data-text-interaction-source]')
    const range = document.createRange()
    range.setStart(sources[0]!.firstChild!, 0)
    range.setEnd(sources[1]!.firstChild!, 3)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    expect(readSelection(root, selection)).toBeNull()
  })

  it.each([
    { kind: 'plain text', content: 'last', text: 'last' },
    { kind: 'a soft break', content: 'hello\nworld', text: 'hello world' },
    { kind: 'a hard break', content: <>first<br />second</>, text: 'first\nsecond' },
    { kind: 'hidden text', content: <>start<span hidden>hidden</span>end</>, text: 'startend' },
  ])('accepts $kind before folded tools but rejects visible text from another reply', ({ content, text }) => {
    const view = render(
      <div>
        <div data-text-interaction-source=""><p>first</p><p>{content}</p></div>
        <div hidden>tool output</div>
        <div data-text-interaction-source="">next</div>
      </div>,
    )
    const range = document.createRange()
    range.setStart(view.container.querySelector('p:last-child')!.firstChild!, 0)
    range.setEnd(view.getByText('next').firstChild!, 0)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    // jsdom includes hidden DOM text. Chromium reports the rendered selection and paragraph breaks.
    const visible = vi.spyOn(selection, 'toString').mockReturnValue(`${text}\n\n`)
    try {
      expect(readSelection(view.container, selection)).toEqual({ text })
      expect(range.endContainer).toBe(view.getByText('next').firstChild)
      range.setEnd(view.getByText('next').firstChild!, 1)
      visible.mockReturnValue(`${text}\n\nn`)
      expect(readSelection(view.container, selection)).toBeNull()
    } finally {
      visible.mockRestore()
    }
  })

  it('ends a selection at its source only when no text follows the source end', () => {
    const view = render(
      <div data-chat-flow="">
        <div data-text-interaction-source=""><p>first</p><p>last line.</p></div>
        {'\n'}
        <div data-actions=""><button type="button">Copy</button></div>
      </div>,
    )
    const root = view.container.querySelector<HTMLElement>('[data-chat-flow]')!
    const sourceRoot = view.container.querySelector<HTMLElement>('[data-text-interaction-source]')!
    const range = document.createRange()
    range.setStart(sourceRoot.lastChild!.firstChild!, 0)
    range.setEnd(view.container.querySelector('[data-actions]')!, 0)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    const result = readTextSelection(root, selection)!
    expect(result.range.endContainer).toBe(sourceRoot)
    expect(selectedText(result)).toBe('last line.')

    range.setEnd(view.container.querySelector('button')!.firstChild!, 4)
    expect(readSelection(root, selection)).toBeNull()

    range.setStart(sourceRoot, sourceRoot.childNodes.length)
    range.setEnd(view.container.querySelector('[data-actions]')!, 0)
    expect(readSelection(root, selection)).toBeNull()

    const nested = document.createElement('span')
    nested.setAttribute('data-text-interaction-source', '')
    nested.textContent = 'nested'
    sourceRoot.append(nested)
    range.setEnd(nested.firstChild!, 3)
    expect(readSelection(root, selection)).toBeNull()
  })

  it('keeps one visible newline for the Markdown hard-break DOM pair', () => {
    const view = render(
      <div data-chat-flow="">
        <div data-text-interaction-source="">
          <span>first</span><br />{'\n'}<span>second</span>
        </div>
      </div>,
    )
    const root = view.container.querySelector<HTMLElement>('[data-chat-flow]')!
    const sourceRoot = view.container.querySelector<HTMLElement>('[data-text-interaction-source]')!
    const range = document.createRange()
    range.selectNodeContents(sourceRoot)
    range.getBoundingClientRect = () => ({ left: 50, top: 60, width: 20, height: 10 }) as DOMRect
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    const candidate = readSelection(root, selection)
    expect(candidate).toMatchObject({
      text: 'first\nsecond',
    })
  })

  it('projects Markdown soft line breaks as visible spaces', () => {
    const view = render(
      <div data-chat-flow="">
        <div data-text-interaction-source=""><p>{'hello\nworld'}</p></div>
      </div>,
    )
    const root = view.container.querySelector<HTMLElement>('[data-chat-flow]')!
    const sourceRoot = view.container.querySelector<HTMLElement>('[data-text-interaction-source]')!
    const range = document.createRange()
    range.selectNodeContents(sourceRoot)
    range.getBoundingClientRect = () => ({ left: 50, top: 60, width: 20, height: 10 }) as DOMRect
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    expect(readSelection(root, selection)).toMatchObject({ text: 'hello world' })

    const text = sourceRoot.querySelector('p')!.firstChild!
    range.setStart(text, 6)
    range.setEnd(text, 11)
    expect(readSelection(root, selection)).toMatchObject({ text: 'world' })
  })

  it('omits code banners while preserving preformatted line breaks', () => {
    const view = render(
      <div data-chat-flow="">
        <div data-text-interaction-source="">
          <div data-text-interaction-exclude="">typescript</div>
          <pre style={{ whiteSpace: 'pre-wrap' }}>{'const x = 1\nreturn x'}</pre>
        </div>
      </div>,
    )
    const root = view.container.querySelector<HTMLElement>('[data-chat-flow]')!
    const sourceRoot = view.container.querySelector<HTMLElement>('[data-text-interaction-source]')!
    const range = document.createRange()
    range.selectNodeContents(sourceRoot)
    range.getBoundingClientRect = () => ({ left: 50, top: 60, width: 20, height: 10 }) as DOMRect
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    expect(readSelection(root, selection)).toMatchObject({ text: 'const x = 1\nreturn x' })
  })

  it('uses one synthetic newline when a hard break has no text-node newline', () => {
    const view = render(
      <div data-chat-flow="">
        <div data-text-interaction-source="">
          <span>first</span><br /><span>second</span>
        </div>
      </div>,
    )
    const root = view.container.querySelector<HTMLElement>('[data-chat-flow]')!
    const sourceRoot = view.container.querySelector<HTMLElement>('[data-text-interaction-source]')!
    const range = document.createRange()
    range.selectNodeContents(sourceRoot)
    range.getBoundingClientRect = () => ({ left: 50, top: 60, width: 20, height: 10 }) as DOMRect
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    const candidate = readSelection(root, selection)
    expect(candidate).toMatchObject({
      text: 'first\nsecond',
    })
  })

  it('preserves visible boundaries between adjacent Markdown blocks', () => {
    const view = render(
      <div data-chat-flow="">
        <div data-text-interaction-source="">
          <p>first</p><p>second</p>
        </div>
      </div>,
    )
    const root = view.container.querySelector<HTMLElement>('[data-chat-flow]')!
    const sourceRoot = view.container.querySelector<HTMLElement>('[data-text-interaction-source]')!
    const range = document.createRange()
    range.selectNodeContents(sourceRoot)
    range.getBoundingClientRect = () => ({ left: 50, top: 60, width: 20, height: 10 }) as DOMRect
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    const candidate = readSelection(root, selection)
    expect(candidate).toMatchObject({
      text: 'first\nsecond',
    })
  })

  it('omits Markdown renderer whitespace between adjacent blocks', () => {
    const view = render(
      <div data-chat-flow="">
        <div data-text-interaction-source="">
          <MarkdownText text={'first\n\nsecond'} labels={markdownLabels} />
        </div>
      </div>,
    )
    const root = view.container.querySelector<HTMLElement>('[data-chat-flow]')!
    const sourceRoot = view.container.querySelector<HTMLElement>('[data-text-interaction-source]')!
    const paragraphs = sourceRoot.querySelectorAll('p')
    expect(paragraphs[0]!.nextSibling?.textContent).toBe('\n')
    const range = document.createRange()
    range.setStart(paragraphs[0]!.firstChild!, 0)
    range.setEnd(paragraphs[1]!.firstChild!, 'second'.length)
    range.getBoundingClientRect = () => (
      { left: 50, top: 60, width: 20, height: 10 } as DOMRect
    )
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    expect(readSelection(root, selection)).toMatchObject({ text: 'first\nsecond' })
  })

  it('maps visible KaTeX text while omitting its duplicate MathML branch', () => {
    const view = render(
      <div data-chat-flow="">
        <div data-text-interaction-source="">
          <span className="katex">
            <span className="katex-mathml">hidden TeX source</span>
            <span className="katex-html" aria-hidden="true">x + 1</span>
          </span>
        </div>
      </div>,
    )
    const root = view.container.querySelector<HTMLElement>('[data-chat-flow]')!
    const visible = view.container.querySelector<HTMLElement>('.katex-html')!
    const range = document.createRange()
    range.selectNodeContents(visible)
    range.getBoundingClientRect = () => ({ left: 50, top: 60, width: 20, height: 10 }) as DOMRect
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    expect(readSelection(root, selection)).toMatchObject({ text: 'x + 1' })
  })

})

describe('text source boundaries', () => {
  function source(html: string) {
    const root = document.createElement('div')
    const source = document.createElement('div')
    source.setAttribute('data-text-interaction-source', '')
    source.innerHTML = html
    root.append(source)
    const range = document.createRange()
    range.selectNodeContents(source)
    return { root, source, range }
  }

  it('preserves table cells, existing tabs, and inline code reference buttons', () => {
    const fixture = source('<table><tbody><tr><td>one</td><td>two</td></tr><tr><td style="white-space:pre">three\t</td><td>four</td></tr><tr><td>five</td><td style="white-space:pre">\tsix</td></tr></tbody></table><code><button>reference</button></code>')
    expect(selectedText(fixture)).toBe('one\ttwo\nthree\tfour\nfive\tsix\nreference')
  })

  it('omits hidden content, comments, and empty text nodes', () => {
    const fixture = source('<!-- renderer --><span aria-hidden="true">decoration</span><span hidden>hidden</span><span class="sr-only">spoken</span><span>visible</span>')
    fixture.source.append(document.createTextNode(''))
    fixture.range.selectNodeContents(fixture.source)
    expect(selectedText(fixture)).toBe('visible')
    const hidden = fixture.source.querySelector('span')!
    fixture.range.selectNodeContents(hidden)
    expect(selectedText(fixture)).toBeNull()
    fixture.range.setStart(hidden.firstChild!, 0)
    fixture.range.setEnd(hidden.firstChild!, 4)
    expect(selectedText(fixture)).toBeNull()
  })

  it('rejects whitespace-only and detached sources outside the area', () => {
    const fixture = source('   ')
    expect(selectedText(fixture)).toBeNull()
    const selection = window.getSelection()!
    selection.removeAllRanges()
    expect(readTextSelection(fixture.root, null)).toBeNull()
    expect(readTextSelection(fixture.root, selection)).toBeNull()
    document.body.append(fixture.root)
    try {
      selection.addRange(fixture.range)
      expect(readTextSelection(document.createElement('div'), selection)).toBeNull()
      fixture.source.hidden = true
      expect(readTextSelection(fixture.root, selection)).toBeNull()
    } finally { fixture.root.remove(); selection.removeAllRanges() }
  })

  it('projects text in a document without a browsing context', () => {
    const doc = document.implementation.createHTMLDocument()
    const source = doc.createElement('div')
    source.textContent = 'hello\nworld'
    const range = doc.createRange()
    range.selectNodeContents(source)
    expect(selectedText({ source, range })).toBe('hello world')
  })

  it('reads and projects a selection on a page of another window', () => {
    // A script-isolated plugin runs in its own window while the transcript belongs to the page.
    const frame = document.createElement('iframe')
    document.body.append(frame)
    try {
      const page = frame.contentDocument!
      expect(page.defaultView!.Element).not.toBe(Element)
      const root = page.createElement('div')
      const source = page.createElement('div')
      source.setAttribute('data-text-interaction-source', '')
      source.innerHTML = '<p>one</p><p>two<br>\nthree</p>'
      root.append(source)
      page.body.append(root)
      const range = page.createRange()
      range.selectNodeContents(source)
      const selection = page.getSelection()!
      selection.removeAllRanges()
      selection.addRange(range)
      expect(readSelection(root, selection)).toEqual({ text: 'one\ntwo\nthree' })
    } finally { frame.remove() }
  })
})
