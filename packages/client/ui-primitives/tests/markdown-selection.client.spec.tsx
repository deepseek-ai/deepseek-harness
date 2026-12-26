// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MarkdownDelegateProvider,
  MarkdownText,
  ReferenceChip,
} from '../src/client/index.ts'
import { rangeToMarkdown } from '../src/client/markdown/range-to-markdown.ts'
import { FenceMathBlock } from '../src/client/markdown/FenceBlocks.tsx'
import type { MarkdownLabels } from '../src/client/index.ts'

const labels: MarkdownLabels = {
  code: { copyLabel: 'Copy', copiedLabel: 'Copied' },
  footnotes: 'Footnotes',
}

afterEach(cleanup)

function findTextNode(root: Node, substring: string): Text {
  const walker = root.ownerDocument!.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let current = walker.nextNode()
  while (current !== null) {
    if ((current.textContent ?? '').includes(substring)) return current as Text
    current = walker.nextNode()
  }
  throw new Error(`Text node containing ${JSON.stringify(substring)} not found`)
}

function renderSource(markdown: string, props?: Omit<ComponentProps<typeof MarkdownDelegateProvider>, 'children'> & {
  readonly fileMentions?: ComponentProps<typeof MarkdownText>['fileMentions']
}) {
  const view = render(
    <MarkdownDelegateProvider
      openExternalLink={props?.openExternalLink}
      openFile={props?.openFile}
      fileImages={props?.fileImages}
      renderCode={props?.renderCode}
    >
      <MarkdownText
        text={markdown}
        labels={labels}
        fileMentions={props?.fileMentions}
        textInteractionSource
      />
    </MarkdownDelegateProvider>,
  )
  const source = view.container.querySelector<HTMLElement>('[data-text-interaction-source]')!
  return { ...view, source }
}

describe('rangeToMarkdown', () => {
  it('serializes a selection in a top-level paragraph without checking sibling paragraphs', () => {
    const { source } = renderSource('before\n\nsome **bold** text\n\nafter')
    const paragraphs = source.querySelectorAll('p')
    const range = document.createRange()
    range.selectNodeContents(findTextNode(source, 'bold'))
    const style = vi.spyOn(window, 'getComputedStyle')
    try {
      expect(rangeToMarkdown(source, range)).toBe('**bold**')
      const inspected = style.mock.calls.map(([element]) => element)
      expect(inspected).not.toContain(paragraphs[0])
      expect(inspected).not.toContain(paragraphs[2])
    } finally {
      style.mockRestore()
    }
  })

  it('expands partial external and reference link selections and guards drag/selection clicks', () => {
    const openExternalLink = vi.fn()
    const { source } = renderSource(
      'Check [Architecture Guide](https://example.com/docs/arch) and [Spec][s] next.\n\n[s]: https://example.com/a(1)',
      { openExternalLink },
    )
    const linkText = findTextNode(source, 'Architecture Guide')
    const anchor = linkText.parentElement as HTMLAnchorElement

    // Partial selection inside link auto-expands to full Markdown link.
    const partial = document.createRange()
    partial.setStart(linkText, 5)
    partial.setEnd(linkText, 12)
    expect(rangeToMarkdown(source, partial)).toBe('[Architecture Guide](https://example.com/docs/arch)')

    // Boundary touching end of link without selecting characters inside it does not pull the link in.
    const trailingText = findTextNode(source, ' and ')
    const adjacent = document.createRange()
    adjacent.setStart(linkText, linkText.data.length)
    adjacent.setEnd(trailingText, 4)
    expect(rangeToMarkdown(source, adjacent)).toBe('and')

    // Full paragraph selection escapes parentheses in destinations cleanly via mdast-util-to-markdown.
    const all = document.createRange()
    all.selectNodeContents(source)
    expect(rangeToMarkdown(source, all)).toBe(
      'Check [Architecture Guide](https://example.com/docs/arch) and [Spec](https://example.com/a\\(1\\)) next.',
    )

    // Native link drag is suppressed via draggable="false", CSS, and onDragStart, while image drag inside an image link is allowed.
    expect(anchor.getAttribute('draggable')).toBe('false')
    const markdownCss = readFileSync(resolve(import.meta.dirname, '../src/client/markdown/MarkdownText.module.css'), 'utf8')
    expect(markdownCss).toMatch(/\.markdown a,\s*\.markdown \.fileLink\s*\{[^}]*-webkit-user-drag:\s*none;[^}]*user-select:\s*text;/)
    const dragAllowed = fireEvent.dragStart(anchor)
    expect(dragAllowed).toBe(false)

    const imgLinkView = renderSource('[![badge](https://example.com/b.png)](https://example.com/target)')
    const imgLinkAnchor = imgLinkView.source.querySelector('a')!
    const imgInLink = imgLinkAnchor.querySelector('img')!
    expect(imgLinkAnchor.getAttribute('draggable')).toBeNull()
    expect(fireEvent.dragStart(imgInLink)).toBe(true)

    // Active non-collapsed selection, multi-click, or pointer drag > 4px suppresses click; keyboard detail=0 and ordinary click open.
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(partial)
    fireEvent.click(anchor, { detail: 1 })
    expect(openExternalLink).not.toHaveBeenCalled()

    selection.removeAllRanges()
    fireEvent.click(anchor, { detail: 2 })
    expect(openExternalLink).not.toHaveBeenCalled()

    fireEvent.pointerDown(anchor, { button: 0, clientX: 10, clientY: 10 })
    fireEvent.click(anchor, { button: 0, detail: 1, clientX: 24, clientY: 10 })
    expect(openExternalLink).not.toHaveBeenCalled()

    fireEvent.pointerDown(anchor, { button: 2, clientX: 10, clientY: 10 })
    fireEvent.click(anchor, { button: 0, detail: 0 })
    expect(openExternalLink).toHaveBeenCalledExactlyOnceWith('https://example.com/docs/arch')
  })

  it('restores local file links with line anchors and image-preview file links', () => {
    const openFile = vi.fn()
    const fileImages = {
      resolve: (path: string) => (path.endsWith('.png') ? 'http://127.0.0.1:47100/api/file?path=diagram.png' : undefined),
      labels: { open: 'Open', dialog: 'Preview', close: 'Close', loading: 'Loading', failed: 'Failed' },
      fileDrag: { prepare: async () => ({ start: () => false, release: () => {} }), reportFailure: () => {} },
    }
    const { source } = renderSource(
      'See [selection](packages/ui-chat/src/text-selection.ts#L10-L14) and [diagram](<docs/my diagram.png>).',
      { openFile, fileImages },
    )
    const buttons = source.querySelectorAll('button')
    expect(buttons).toHaveLength(2)

    const fileText = findTextNode(buttons[0]!, 'selection')
    const partial = document.createRange()
    partial.setStart(fileText, 2)
    partial.setEnd(fileText, 6)
    expect(rangeToMarkdown(source, partial)).toBe(
      '[selection](packages/ui-chat/src/text-selection.ts#L10-L14)',
    )

    const all = document.createRange()
    all.selectNodeContents(source)
    expect(rangeToMarkdown(source, all)).toBe(
      'See [selection](packages/ui-chat/src/text-selection.ts#L10-L14) and [diagram](<docs/my diagram.png>).',
    )

    // Selection suppresses file open; collapsed single click opens file with line.
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(partial)
    fireEvent.click(buttons[0]!, { detail: 1 })
    expect(openFile).not.toHaveBeenCalled()

    selection.removeAllRanges()
    fireEvent.pointerDown(buttons[0]!, { button: 0, clientX: 5, clientY: 5 })
    fireEvent.click(buttons[0]!, { button: 0, detail: 1, clientX: 18, clientY: 5 })
    expect(openFile).not.toHaveBeenCalled()

    fireEvent.click(buttons[0]!, { detail: 1 })
    expect(openFile).toHaveBeenCalledExactlyOnceWith('packages/ui-chat/src/text-selection.ts', { line: 10 })

    // Local paths with parentheses and Windows backslashes round-trip through MarkdownText -> openFile without corruption,
    // and local links without an openFile delegate still retain authored link destinations when textInteractionSource is enabled.
    const parenOpen = vi.fn()
    const paren = renderSource(
      [
        '[posix](notes(1).md#L12) [amp](notes&more[1].md#L4) [angle](<./notes &lt;1&gt;.md#L3>) [win](C:\\docs\\notes(1)&a.md#L10-L14) [dot](D:\\repo\\.github\\ci(1).yml) ![shot](C:\\shots\\img(1).png)',
        '',
        '| File |',
        '| --- |',
        '| [pipe](./notes&#124;draft.md#L7) |',
      ].join('\n'),
      { openFile: parenOpen },
    )
    const parenRange = document.createRange()
    parenRange.selectNodeContents(paren.source)
    const roundTripped = rangeToMarkdown(paren.source, parenRange)!
    expect(roundTripped).toBe(
      [
        '[posix](notes%281%29.md#L12) [amp](notes%26more%5B1%5D.md#L4) [angle](<./notes %3C1%3E.md#L3>) [win](C:\\docs\\notes%281%29%26a.md#L10-L14) [dot](D:\\repo%5C.github\\ci%281%29.yml) ![shot](C:\\shots\\img%281%29.png)',
        '',
        '| File |',
        '| - |',
        '| [pipe](./notes%7Cdraft.md#L7) |',
      ].join('\n'),
    )
    const reparsed = renderSource(roundTripped, { openFile: parenOpen })
    const reparsedButtons = reparsed.source.querySelectorAll('button')
    for (const button of reparsedButtons) {
      fireEvent.click(button, { detail: 1 })
    }
    expect(parenOpen.mock.calls).toEqual([
      ['notes(1).md', { line: 12 }],
      ['notes&more[1].md', { line: 4 }],
      ['./notes <1>.md', { line: 3 }],
      ['C:\\docs\\notes(1)&a.md', { line: 10 }],
      ['D:\\repo\\.github\\ci(1).yml', undefined],
      ['./notes|draft.md', { line: 7 }],
    ])

    // Unmounting cleans up WeakMap metadata from detached elements.
    const detachedButton = reparsedButtons[0]!
    const detachedWrapper = document.createElement('div')
    detachedWrapper.setAttribute('data-text-interaction-source', '')
    reparsed.unmount()
    detachedWrapper.append(detachedButton)
    const detachedRange = document.createRange()
    detachedRange.selectNodeContents(detachedWrapper)
    expect(rangeToMarkdown(detachedWrapper, detachedRange)).toBeNull()

    const noOpener = renderSource('See [selection](packages/ui-chat/src/text-selection.ts#L10-L14) plain.')
    const noOpenerRange = document.createRange()
    noOpenerRange.selectNodeContents(noOpener.source)
    expect(rangeToMarkdown(noOpener.source, noOpenerRange)).toBe(
      'See [selection](packages/ui-chat/src/text-selection.ts#L10-L14) plain.',
    )
  })

  it('preserves inline code, URL-promoted inline code, and file-mention inline code', () => {
    const openMention = vi.fn()
    const { source } = renderSource(
      'Run `demo_option`, ``a`b``, `` `tick ``, `https://example.com/api`, and `src/index.ts`.',
      {
        fileMentions: {
          resolve: value => (value === 'src/index.ts' ? { open: openMention, label: 'Open src/index.ts', title: '/repo/src/index.ts' } : undefined),
        },
      },
    )
    const mentionButton = source.querySelector('code button')!

    // Partial selection inside URL-promoted inline code expands to the whole inline-code token.
    const urlNode = findTextNode(source, 'https://example.com/api')
    const urlPartial = document.createRange()
    urlPartial.setStart(urlNode, 8)
    urlPartial.setEnd(urlNode, 15)
    expect(rangeToMarkdown(source, urlPartial)).toBe('`https://example.com/api`')

    // Partial selection inside file-mention inline code expands to the whole inline-code token.
    const mentionNode = findTextNode(mentionButton, 'src/index.ts')
    const mentionPartial = document.createRange()
    mentionPartial.setStart(mentionNode, 4)
    mentionPartial.setEnd(mentionNode, 9)
    expect(rangeToMarkdown(source, mentionPartial)).toBe('`src/index.ts`')

    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(mentionPartial)
    fireEvent.click(mentionButton, { detail: 1 })
    expect(openMention).not.toHaveBeenCalled()
    selection.removeAllRanges()
    fireEvent.click(mentionButton, { detail: 1 })
    expect(openMention).toHaveBeenCalledOnce()

    const all = document.createRange()
    all.selectNodeContents(source)
    expect(rangeToMarkdown(source, all)).toBe(
      'Run `demo_option`, ``a`b``, `` `tick ``, `https://example.com/api`, and `src/index.ts`.',
    )
  })

  it('lifts partial single-token, single-line, and multi-line fence selections to code fences', () => {
    const { source } = renderSource([
      '```ts',
      'const alpha = readText()',
      'const beta = "```"',
      'return alpha',
      '```',
      '',
      '```bash',
      'pnpm install',
      '```',
      '',
      '- Nested item',
      '',
      '  ```sh',
      '  echo 1',
      '  echo 2',
      '  ```',
      '',
      '```py',
      '```',
    ].join('\n'))

    // Single-line partial identifier inside a multi-line fence lifts to a ```ts fence.
    const firstLine = findTextNode(source, 'readText')
    const startIdx = firstLine.data.indexOf('readText')
    const singleToken = document.createRange()
    singleToken.setStart(firstLine, startIdx)
    singleToken.setEnd(firstLine, startIdx + 'readText'.length)
    expect(rangeToMarkdown(source, singleToken)).toBe('```ts\nreadText\n```')

    // Single whole-line selections inside a multi-line fence retain ```ts and escalate backticks when needed.
    const codeLines = source.querySelectorAll('pre')[0]!.querySelectorAll('.line')
    const singleWholeLine = document.createRange()
    singleWholeLine.selectNodeContents(codeLines[0]!)
    expect(rangeToMarkdown(source, singleWholeLine)).toBe('```ts\nconst alpha = readText()\n```')

    const singleBacktickLine = document.createRange()
    singleBacktickLine.selectNodeContents(codeLines[1]!)
    expect(rangeToMarkdown(source, singleBacktickLine)).toBe('````ts\nconst beta = "```"\n````')

    // Multi-line partial selection inside the fence retains ```ts and upgrades fence length for inner backticks.
    const multiLine = document.createRange()
    multiLine.setStartBefore(codeLines[0]!)
    multiLine.setEndAfter(codeLines[1]!)
    expect(rangeToMarkdown(source, multiLine)).toBe([
      '````ts',
      'const alpha = readText()',
      'const beta = "```"',
      '````',
    ].join('\n'))

    // Selecting the entire single-line bash fence keeps the ```bash block.
    const bashLine = source.querySelectorAll('pre')[1]!.querySelector('.line')!
    const fullSingleLine = document.createRange()
    fullSingleLine.selectNodeContents(bashLine)
    expect(rangeToMarkdown(source, fullSingleLine)).toBe('```bash\npnpm install\n```')

    // Selecting one line inside a fence nested under a list item lifts to a standalone ```sh fence.
    const nestedShLine = source.querySelector('li pre .line')!
    const nestedLineRange = document.createRange()
    nestedLineRange.selectNodeContents(nestedShLine)
    expect(rangeToMarkdown(source, nestedLineRange)).toBe('```sh\necho 1\n```')

    // Selecting all blocks preserves the empty ```py fence as well.
    const all = document.createRange()
    all.selectNodeContents(source)
    expect(rangeToMarkdown(source, all)).toContain('```py\n```')
  })

  it('recovers delegated non-pre fence blocks, preserves c++/c# and meta, and omits hidden null fences', () => {
    const { source } = renderSource(
      [
        'Intro',
        '',
        '```mermaid title="flow"',
        'graph TD;',
        '  A-->B;',
        '',
        '```',
        '',
        '```artifact',
        '<section>Interactive chart</section>',
        '```',
        '',
        '```txt',
        'bare-text',
        '```',
        '',
        '```math',
        'a + b',
        '```',
        '',
        '```action-card',
        '{"hidden":"secret"}',
        '```',
        '',
        '```slot-empty',
        '{"slot":"hidden"}',
        '```',
        '',
        '```c++ title="main.cpp"',
        'int main() { return 0; }',
        '```',
        '',
        'Outro',
      ].join('\n'),
      {
        renderCode: ({ lang, code, streaming, meta }) => {
          if (lang === 'action-card') return null
          if (lang === 'slot-empty') {
            return <div data-slot="conversation.chat.markdown.fence"><div data-slot-children="fence">{'   '}</div></div>
          }
          if (lang === 'math') return <FenceMathBlock code={code} />
          if (lang === 'mermaid') {
            return (
              <div data-diagram={`${lang}:${meta ?? ''}:${String(streaming)}`}>
                <svg viewBox="0 0 10 10"><path d="M0 0L10 10" /></svg>
              </div>
            )
          }
          if (lang === 'artifact') {
            return (
              <div data-slot="conversation.chat.markdown.fence">
                <div data-slot-item=""><iframe title="artifact-preview" /></div>
              </div>
            )
          }
          if (lang === 'txt') return 'Diagram text'
          return <pre><code>{code}</code></pre>
        },
      },
    )
    const diagramNode = source.querySelector<HTMLElement>('[data-diagram]')!
    const range = document.createRange()
    range.selectNode(diagramNode)
    expect(rangeToMarkdown(source, range)).toBe('```mermaid title="flow"\ngraph TD;\n  A-->B;\n\n```')

    // Zero-width touch at offset 0 of a custom fence seat does not include the custom fence.
    const diagramSeat = diagramNode.parentElement!
    const introText = findTextNode(source, 'Intro')
    const touchSeat = document.createRange()
    touchSeat.setStart(introText, 0)
    touchSeat.setEnd(diagramSeat, 0)
    expect(rangeToMarkdown(source, touchSeat)).toBe('Intro')

    // Hidden fence whose delegate returned null (or empty slot wrappers) must never leak its raw fence code.
    const seats = source.querySelectorAll<HTMLElement>('div')
    const hiddenSeat = [...seats].find(el => el.childNodes.length === 0)!
    const hiddenOnly = document.createRange()
    hiddenOnly.selectNodeContents(hiddenSeat)
    expect(rangeToMarkdown(source, hiddenOnly)).toBeNull()
    hiddenOnly.selectNode(hiddenSeat)
    expect(rangeToMarkdown(source, hiddenOnly)).toBeNull()

    const all = document.createRange()
    all.selectNodeContents(source)
    expect(rangeToMarkdown(source, all)).toBe([
      'Intro',
      '',
      '```mermaid title="flow"',
      'graph TD;',
      '  A-->B;',
      '',
      '```',
      '',
      '```artifact',
      '<section>Interactive chart</section>',
      '```',
      '',
      '```txt',
      'bare-text',
      '```',
      '',
      '$$a + b$$',
      '',
      '```c++ title="main.cpp"',
      'int main() { return 0; }',
      '```',
      '',
      'Outro',
    ].join('\n'))

    // Built-in path (without renderCode delegate) also preserves c++/c#, non-word langs, empty fence meta, and info meta.
    const builtin = renderSource([
      '```c# title="Program.cs"',
      'Console.WriteLine(1);',
      '```',
      '',
      '```+++ meta-flag',
      'custom()',
      '```',
      '',
      '```',
      'plain-no-lang',
      '```',
      '',
      '```c++ title="empty.cpp"',
      '```',
      '',
      '```ts',
      'const doubled = true',
      '',
      '',
      '```',
    ].join('\n'))
    const builtinAll = document.createRange()
    builtinAll.selectNodeContents(builtin.source)
    expect(rangeToMarkdown(builtin.source, builtinAll)).toBe([
      '```c# title="Program.cs"',
      'Console.WriteLine(1);',
      '```',
      '',
      '```+++ meta-flag',
      'custom()',
      '```',
      '',
      '```',
      'plain-no-lang',
      '```',
      '',
      '```c++ title="empty.cpp"',
      '```',
      '',
      '```ts',
      'const doubled = true',
      '',
      '',
      '```',
    ].join('\n'))
  })

  it('reconstructs GFM tables with headers and alignments or degrades single-cell phrases', () => {
    const { source } = renderSource([
      '| Key | Align | Value |',
      '| :--- | :---: | ---: |',
      '| `a` | **center** | 10 \\| 20 |',
      '| `b` | plain | 30 |',
    ].join('\n'))

    // Single-cell interior phrase degrades to inline Markdown without table bars.
    const centerNode = findTextNode(source, 'center')
    const singleCell = document.createRange()
    singleCell.setStart(centerNode, 0)
    singleCell.setEnd(centerNode, centerNode.data.length)
    expect(rangeToMarkdown(source, singleCell)).toBe('**center**')

    // Selecting only body rows automatically includes the corresponding thead columns and alignments.
    const rows = source.querySelectorAll('tbody tr')
    const bodyOnly = document.createRange()
    bodyOnly.setStartBefore(rows[0]!)
    bodyOnly.setEndAfter(rows[1]!)
    expect(rangeToMarkdown(source, bodyOnly)).toBe([
      '| Key | Align | Value |',
      '| :- | :-: | -: |',
      '| `a` | **center** | 10 \\| 20 |',
      '| `b` | plain | 30 |',
    ].join('\n'))
  })

  it('handles headings, ordered/task/nested lists, blockquotes, and partial interior phrases', () => {
    const { source } = renderSource([
      '### Section **One**',
      '',
      '3. Third item',
      '4. Fourth item',
      '   - Nested bullet',
      '',
      '- [x] Done task',
      '- [ ] Pending task',
      '',
      '> Quoted **warning** line',
      '>',
      '> Second quote line',
      '',
      '---',
    ].join('\n'))

    // Partial phrase inside a single heading omits ### while preserving bold.
    const sectionText = findTextNode(source, 'Section ')
    const oneText = findTextNode(source, 'One')
    const partialHeading = document.createRange()
    partialHeading.setStart(sectionText, 4)
    partialHeading.setEnd(oneText, 3)
    expect(rangeToMarkdown(source, partialHeading)).toBe('ion **One**')

    // Full heading keeps ###.
    const fullHeading = document.createRange()
    fullHeading.setStart(sectionText, 0)
    fullHeading.setEnd(oneText, 3)
    expect(rangeToMarkdown(source, fullHeading)).toBe('### Section **One**')

    // Partial phrase inside a single list item omits list marker.
    const thirdText = findTextNode(source, 'Third item')
    const partialItem = document.createRange()
    partialItem.setStart(thirdText, 6)
    partialItem.setEnd(thirdText, 10)
    expect(rangeToMarkdown(source, partialItem)).toBe('item')

    // Selecting only the second item of <ol start="3"> preserves its ordinal (4.) and nested list indentation.
    const olItems = source.querySelector('ol')!.children
    const fourthRange = document.createRange()
    fourthRange.selectNodeContents(olItems[1]!)
    expect(rangeToMarkdown(source, fourthRange)).toBe('4. Fourth item\n   - Nested bullet')

    // Partial single-line phrase inside blockquote omits `> `; full blockquote preserves `> `.
    const warnText = findTextNode(source, 'warning')
    const partialQuote = document.createRange()
    partialQuote.setStart(warnText, 0)
    partialQuote.setEnd(warnText, warnText.data.length)
    expect(rangeToMarkdown(source, partialQuote)).toBe('**warning**')

    const all = document.createRange()
    all.selectNodeContents(source)
    const serialized = rangeToMarkdown(source, all)!
    expect(serialized).toContain('- [x] Done task\n- [ ] Pending task')
    expect(serialized).toContain('> Quoted **warning** line\n>\n> Second quote line')
    expect(serialized).toContain('---')

    // Escapes literal punctuation & image alt brackets, keeps Markdown hard breaks,
    // indents nested task-list continuations by 2 spaces, and preserves ordered task checkboxes.
    const tricky = renderSource([
      'Keep \\*literal\\* text and ![img \\] \\*alt\\*](https://example.com/a.png) safe.',
      '',
      'First line  ',
      'Second line',
      '',
      '3. [x] Ordered done',
      '4. [ ] Ordered todo',
      '',
      '- [x] Parent task',
      '  - Nested child A',
      '  - Nested child B',
      '',
      '---',
      '',
      '- Intro item',
      '',
      '  > alpha beta gamma',
      '  >',
      '  > second quote line',
    ].join('\n'))
    const trickyAll = document.createRange()
    trickyAll.selectNodeContents(tricky.source)
    expect(rangeToMarkdown(tricky.source, trickyAll)).toBe([
      'Keep \\*literal\\* text and ![img \\] \\*alt\\*](https://example.com/a.png) safe.',
      '',
      'First line\\',
      'Second line',
      '',
      '3. [x] Ordered done',
      '4. [ ] Ordered todo',
      '',
      '- [x] Parent task',
      '  - Nested child A',
      '  - Nested child B',
      '',
      '---',
      '',
      '- Intro item',
      '',
      '  > alpha beta gamma',
      '  >',
      '  > second quote line',
    ].join('\n'))

    // Selecting across sibling items inside a nested list omits the unselected outer parent bullet.
    const childA = findTextNode(tricky.source, 'Nested child A')
    const childB = findTextNode(tricky.source, 'Nested child B')
    const nestedItemsRange = document.createRange()
    nestedItemsRange.setStart(childA, 0)
    nestedItemsRange.setEnd(childB, childB.data.length)
    expect(rangeToMarkdown(tricky.source, nestedItemsRange)).toBe('- Nested child A\n- Nested child B')

    // Single-line phrase inside a blockquote nested under a list item degrades to inline text,
    // while multi-line selection inside that nested blockquote keeps `> ` without outer `- `.
    const nestedQuoteNode = findTextNode(tricky.source, 'alpha beta gamma')
    const nestedQuotePhrase = document.createRange()
    nestedQuotePhrase.setStart(nestedQuoteNode, 6)
    nestedQuotePhrase.setEnd(nestedQuoteNode, 10)
    expect(rangeToMarkdown(tricky.source, nestedQuotePhrase)).toBe('beta')

    const nestedQuoteSecond = findTextNode(tricky.source, 'second quote line')
    const nestedQuoteFull = document.createRange()
    nestedQuoteFull.setStart(nestedQuoteNode, 0)
    nestedQuoteFull.setEnd(nestedQuoteSecond, nestedQuoteSecond.data.length)
    expect(rangeToMarkdown(tricky.source, nestedQuoteFull)).toBe('> alpha beta gamma\n>\n> second quote line')
  })

  it('expands partial KaTeX formulas and preserves authored image destinations', () => {
    const fileImages = {
      resolve: () => 'dsh-app://app/api/file?path=%2Fworkspace%2Fplot.png',
      labels: { open: 'Open', dialog: 'Preview', close: 'Close', loading: 'Loading', failed: 'Failed' },
      fileDrag: { prepare: async () => ({ start: () => false, release: () => {} }), reportFailure: () => {} },
    }
    const { source } = renderSource(
      'Inline $x^2 + 1$ and [$y^2$](https://example.com/math) and ![chart](./assets/plot.png) plus ![missing](./local/offline.png)\n\n## $$h_1$$\n\n$$\na + b\n$$',
      { fileImages },
    )
    const katexHtml = source.querySelector('.katex .katex-html')!
    const partialMath = document.createRange()
    partialMath.selectNodeContents(katexHtml.firstChild!)
    expect(rangeToMarkdown(source, partialMath)).toBe('$x^2 + 1$')

    // Zero-width boundary contact at offset 0 of a formula or formula-only link does not include it.
    const inlineLead = findTextNode(source, 'Inline ')
    const firstKatexText = [...katexHtml.querySelectorAll('*')]
      .flatMap(el => [...el.childNodes])
      .find((n): n is Text => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').length > 0)!
    const zeroTouchFormula = document.createRange()
    zeroTouchFormula.setStart(inlineLead, 0)
    zeroTouchFormula.setEnd(firstKatexText, 0)
    expect(rangeToMarkdown(source, zeroTouchFormula)).toBe('Inline')

    const mathLink = source.querySelector('a')!
    const andBeforeLink = findTextNode(source, ' and ')
    const mathLinkFirstText = [...mathLink.querySelectorAll('.katex-html *')]
      .flatMap(el => [...el.childNodes])
      .find((n): n is Text => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').length > 0)!
    const zeroTouchMathLink = document.createRange()
    zeroTouchMathLink.setStart(andBeforeLink, 1)
    zeroTouchMathLink.setEnd(mathLinkFirstText, 0)
    expect(rangeToMarkdown(source, zeroTouchMathLink)).toBe('and')

    // Wrapping a textless KaTeX formula (e.g. \rule) or formula inside a link still serializes its TeX annotation.
    const ruleDom = document.createElement('div')
    ruleDom.setAttribute('data-text-interaction-source', '')
    ruleDom.innerHTML = 'Lead <span class="katex"><span class="katex-mathml"><annotation encoding="application/x-tex">\\rule{1em}{1em}</annotation></span><span class="katex-html" aria-hidden="true"></span></span> <a href="https://example.com/r"><span class="katex"><span class="katex-mathml"><annotation encoding="application/x-tex">\\rule{2em}{1em}</annotation></span><span class="katex-html" aria-hidden="true"></span></span></a> tail'
    const ruleRange = document.createRange()
    ruleRange.selectNodeContents(ruleDom)
    expect(rangeToMarkdown(ruleDom, ruleRange)).toBe('Lead $\\rule{1em}{1em}$ [$\\rule{2em}{1em}$](https://example.com/r) tail')

    // Image lightbox button serializes back to authored destination.
    expect(source.querySelector('button')).not.toBeNull()

    const all = document.createRange()
    all.selectNodeContents(source)
    expect(rangeToMarkdown(source, all)).toBe(
      'Inline $x^2 + 1$ and [$y^2$](https://example.com/math) and ![chart](./assets/plot.png) plus ![missing](./local/offline.png)\n\n## $$h_1$$\n\n$$a + b$$',
    )
  })

  it('restores atomic UserText ReferenceChips, emphasis, strikethrough, and edge fallbacks', () => {
    const onActivate = vi.fn()
    const view = render(
      <div data-text-interaction-source="">
        <span>Inspect </span>
        <ReferenceChip appearance="file" label="foo.ts" title="@packages/core/src/foo.ts" onActivate={onActivate} />
        <span> and </span>
        <em>italic </em>
        <del>old</del>
        <span> </span>
        <a href="https://example.com">Array[0]</a>
        <span> </span>
        <a href="https://example.com/unbalanced">slice [0..1</a>
        <img alt="plain" src="https://example.com/p.png" />
      </div>,
    )
    const source = view.container.querySelector<HTMLElement>('[data-text-interaction-source]')!
    const chipButton = source.querySelector('button[data-ref-chip]')!

    const chipText = findTextNode(chipButton, 'foo.ts')
    const partialChip = document.createRange()
    partialChip.setStart(chipText, 0)
    partialChip.setEnd(chipText, 3)
    expect(rangeToMarkdown(source, partialChip)).toBe('@packages/core/src/foo.ts')

    // Zero-width boundary contact at the end of ReferenceChip does not pull @packages/core/src/foo.ts into trailing text.
    const afterChipText = findTextNode(source, ' and ')
    const chipTrailingTouch = document.createRange()
    chipTrailingTouch.setStart(chipText, chipText.data.length)
    chipTrailingTouch.setEnd(afterChipText, afterChipText.data.length)
    expect(rangeToMarkdown(source, chipTrailingTouch)).toBe('and')

    // Excluded single-block interiors (.sr-only heading, hidden fence/pre) return null without leaking hidden text.
    const hiddenDom = document.createElement('div')
    hiddenDom.setAttribute('data-text-interaction-source', '')
    hiddenDom.innerHTML = '<h2 class="sr-only">Footnotes</h2><div data-fence=""><pre hidden>secret()</pre></div><p>shown</p>'
    document.body.append(hiddenDom)
    try {
      const srHeadingRange = document.createRange()
      srHeadingRange.selectNodeContents(hiddenDom.querySelector('h2')!)
      expect(rangeToMarkdown(hiddenDom, srHeadingRange)).toBeNull()

      const hiddenPreRange = document.createRange()
      hiddenPreRange.selectNodeContents(hiddenDom.querySelector('pre')!)
      expect(rangeToMarkdown(hiddenDom, hiddenPreRange)).toBeNull()

      const allHiddenMix = document.createRange()
      allHiddenMix.selectNodeContents(hiddenDom)
      expect(rangeToMarkdown(hiddenDom, allHiddenMix)).toBe('shown')
    } finally {
      hiddenDom.remove()
    }

    const delegatedHiddenPre = render(
      <MarkdownDelegateProvider renderCode={({ lang }) => (lang === 'ts' ? <pre hidden>secret()</pre> : <div hidden><pre>wrapped()</pre></div>)}>
        <MarkdownText text={'```ts\nsecret()\n```\n\n```js\nwrapped()\n```\n\nvisible'} labels={labels} textInteractionSource />
      </MarkdownDelegateProvider>,
    )
    const delegatedSource = delegatedHiddenPre.container.querySelector<HTMLElement>('[data-text-interaction-source]')!
    const delegatedRange = document.createRange()
    delegatedRange.selectNodeContents(delegatedSource)
    expect(rangeToMarkdown(delegatedSource, delegatedRange)).toBe('visible')

    const all = document.createRange()
    all.selectNodeContents(source)
    expect(rangeToMarkdown(source, all)).toBe(
      'Inspect @packages/core/src/foo.ts and *italic* ~~old~~ [Array\\[0\\]](https://example.com) [slice \\[0..1](https://example.com/unbalanced)![plain](https://example.com/p.png)',
    )

    // User message bubbles (`data-message-bubble`) preserve raw prompt characters without double-escaping.
    const bubble = render(
      <div data-message-bubble="" data-text-interaction-source="">
        <span>/cmd **literal** </span>
        <strong> *b* </strong>
        <span data-quote-preview=""><span>*quoted*</span></span>
      </div>,
    )
    const bubbleEl = bubble.container.querySelector<HTMLElement>('[data-message-bubble]')!
    const bubbleRange = document.createRange()
    bubbleRange.selectNodeContents(bubbleEl)
    expect(rangeToMarkdown(bubbleEl, bubbleRange)).toBe('/cmd **literal**  ***b*** *quoted*')

    // Collapsed and out-of-source ranges return null.
    const collapsed = document.createRange()
    collapsed.setStart(chipText, 0)
    collapsed.collapse(true)
    expect(rangeToMarkdown(source, collapsed)).toBeNull()

    const outside = document.createElement('span')
    outside.textContent = 'outside'
    document.body.append(outside)
    try {
      const outRange = document.createRange()
      outRange.selectNodeContents(outside)
      expect(rangeToMarkdown(source, outRange)).toBeNull()
    } finally {
      outside.remove()
    }
  })

  it('covers edge branches across links, code runs, tables, lists, formulas, and empty block slices', () => {
    // Cross-link partial selection (startAtomic !== endAtomic), image-only link, escaped/closing brackets,
    // anchor without href, img without src/alt, chip without title, non-content UI button, and empty inline tags.
    const dom = document.createElement('div')
    dom.setAttribute('data-text-interaction-source', '')
    dom.innerHTML = [
      '<p>',
      '<a href="https://a.test">First<!-- comment --></a> ',
      '<a href="https://b.test">Second</a> ',
      '<button type="button">ui-chrome-action</button> ',
      '<a href="https://img.test"><img alt="badge" src="https://img.test/1.png"><img alt="other" src="https://img.test/2.png"></a> ',
      '<a href="https://esc.test">a \\] b</a> ',
      '<a href="https://close.test">end ] here</a> ',
      '<a>no-href</a> ',
      '<img> ',
      '<img alt="alt-only"> ',
      '<span data-ref-chip="file">@bare-chip</span> ',
      '<span data-ref-chip="file"><img alt="" src="https://img.test/c.png"></span> ',
      '<span data-ref-chip="file"></span> ',
      '<code></code> ',
      '<code>   </code> ',
      '<code> padded </code> ',
      '<code>a``b`c</code> ',
      '<strong>   </strong>',
      '<strong><img alt="only-img" src="https://img.test/o.png"></strong> ',
      '<strong><br> lead <img alt="s" src="https://img.test/s.png">   <br></strong> ',
      '<span hidden>attr-hidden</span>',
      '<span style="display:none">css-hidden</span>',
      '<span>lineA<br>\nlineB</span>',
      '<img alt="tail-ws" src="https://img.test/t.png">   ',
      '</p>',
      '<p>endBr<br>\n</p>',
      '<div class="katex-display"><span class="katex"><annotation encoding="application/x-tex">a + b\nc + d</annotation></span></div>',
      '<div class="katex-display"><span class="katex"><annotation encoding="application/x-tex">   </annotation></span></div>',
      '<div class="katex-display"><span class="katex">display-fallback</span></div>',
      '<span class="katex"></span>',
      '<span class="katex">bare-katex</span>',
      '<div><p>nested block</p></div>',
      '<div>plain div text</div>',
      '<div>   </div>',
    ].join('')
    document.body.append(dom)
    try {
      const links = dom.querySelectorAll('a')
      const crossLinks = document.createRange()
      crossLinks.setStart(links[0]!.firstChild!, 2)
      crossLinks.setEnd(links[1]!.firstChild!, 3)
      expect(rangeToMarkdown(dom, crossLinks)).toBe('[First](https://a.test) [Second](https://b.test)')

      // Image-only link where only the second <img> is inside the range
      const imgsInLink = links[2]!.querySelectorAll('img')
      const imgRange = document.createRange()
      imgRange.selectNode(imgsInLink[1]!)
      expect(rangeToMarkdown(dom, imgRange)).toBe(
        '[![badge](https://img.test/1.png)![other](https://img.test/2.png)](https://img.test)',
      )

      // Zero-width touch at offset 0 of `.katex-display` does not emit the display formula
      const endBrPara = dom.querySelectorAll('p')[1]!
      const firstDisplayMath = dom.querySelector('.katex-display')!
      const zeroDisplayTouch = document.createRange()
      zeroDisplayTouch.setStart(endBrPara.firstChild!, 0)
      zeroDisplayTouch.setEnd(firstDisplayMath, 0)
      expect(rangeToMarkdown(dom, zeroDisplayTouch)).toBe('endBr')

      const fullDom = document.createRange()
      fullDom.selectNodeContents(dom)
      const fullOut = rangeToMarkdown(dom, fullDom)!
      expect(fullOut).toContain('[a \\\\\\] b](https://esc.test)')
      expect(fullOut).toContain('[end \\] here](https://close.test)')
      expect(fullOut).toContain('no-href')
      expect(fullOut).not.toContain('ui-chrome-action')
      expect(fullOut).toContain('@bare-chip')
      expect(fullOut).toContain('`   `')
      expect(fullOut).toContain('`  padded  `')
      expect(fullOut).toContain('```a``b`c```')
      expect(fullOut).toContain('$$\na + b\nc + d\n$$')
      expect(fullOut).toContain('bare-katex')
      expect(fullOut).toContain('nested block')
    } finally {
      dom.remove()
    }

    // Loose list, <ol> without start / invalid start, non-LI list children, ragged table cells,
    // partial table columns, and empty interior selections.
    const blocks = document.createElement('div')
    blocks.setAttribute('data-text-interaction-source', '')
    blocks.innerHTML = [
      '<pre><code class="language-json">real\n   \n   </code></pre>',
      '<pre>````\n```\n````</pre>',
      '<h2>   <br>   </h2>',
      '<h3>Head1<br>Head2</h3>',
      '<ol start="bad"><hr><li><p>Loose one</p></li><li><p>Loose two</p></li><li>   </li></ol>',
      '<ol><li>Plain ordered</li><li>First line<p>Second para</p></li><li>Nested parent<ol><li>Sub ordered</li></ol></li><li><span>   </span>Item tail</li></ol>',
      '<blockquote><p>   </p><p>Quote line 2</p></blockquote>',
      '<blockquote>   </blockquote>',
      '<blockquote><img alt="q" src="https://example.com/q.png"></blockquote>',
      '<table><thead><tr><th style="text-align:left">H1</th></tr></thead><tbody><tr><td>   </td><td>C2</td></tr><tr><td>R2C1</td><td>R2C2</td></tr></tbody></table>',
      '<table><tbody><tr><td>B1</td><td>B2</td></tr><tr><td>B3</td><td>B4</td></tr></tbody></table>',
      '<table><tbody><tr><td>text   </td></tr></tbody></table>',
      '<p>   </p>',
      '<ul><li>   </li></ul>',
      '<ul><li>Bullet one</li><li><strong>First<br>Second</strong> tail</li><li><span style="white-space:pre">pre\nline</span> end</li></ul>',
    ].join('')
    document.body.append(blocks)
    try {
      // Whitespace-only single-line and multi-line selections inside pre, h2, td, li, blockquote
      const pre = blocks.querySelector('pre code')!.firstChild! as Text
      const wsSingleFence = document.createRange()
      wsSingleFence.setStart(pre, 5)
      wsSingleFence.setEnd(pre, 7)
      expect(rangeToMarkdown(blocks, wsSingleFence)).toBeNull()

      const wsMultiFence = document.createRange()
      wsMultiFence.setStart(pre, 5)
      wsMultiFence.setEnd(pre, 10)
      expect(rangeToMarkdown(blocks, wsMultiFence)).toBeNull()

      // Cross-block range starting in whitespace-only tail of <pre> into next <pre>
      const secondPre = blocks.querySelectorAll('pre')[1]!
      const crossWsFence = document.createRange()
      crossWsFence.setStart(pre, 5)
      crossWsFence.setEndAfter(secondPre)
      expect(rangeToMarkdown(blocks, crossWsFence)).toBe('`````\n````\n```\n````\n`````')

      const h2Text = blocks.querySelector('h2')!.firstChild! as Text
      const wsHeading = document.createRange()
      wsHeading.setStart(h2Text, 0)
      wsHeading.setEnd(h2Text, 2)
      expect(rangeToMarkdown(blocks, wsHeading)).toBeNull()

      // Partial selection inside heading containing <br>
      const h3Text = blocks.querySelector('h3')!.firstChild! as Text
      const partialBrHeading = document.createRange()
      partialBrHeading.setStart(h3Text, 0)
      partialBrHeading.setEnd(h3Text, 5)
      expect(rangeToMarkdown(blocks, partialBrHeading)).toBe('Head1')

      const emptyLiText = blocks.querySelectorAll('ol li')[2]!.firstChild! as Text
      const wsLi = document.createRange()
      wsLi.setStart(emptyLiText, 0)
      wsLi.setEnd(emptyLiText, 2)
      expect(rangeToMarkdown(blocks, wsLi)).toBeNull()

      // Partial whitespace-only slice inside non-empty LI
      const tailSpanLi = blocks.querySelectorAll('ol')[1]!.lastElementChild!
      const partialWsLi = document.createRange()
      partialWsLi.setStart(tailSpanLi.querySelector('span')!.firstChild!, 0)
      partialWsLi.setEnd(tailSpanLi.querySelector('span')!.firstChild!, 2)
      expect(rangeToMarkdown(blocks, partialWsLi)).toBeNull()

      // Multi-line partial selection inside a 2-block LI falls back to full LI marker
      const multiLi = blocks.querySelectorAll('ol')[1]!.children[1]!
      const multiLiRange = document.createRange()
      multiLiRange.setStart(multiLi.firstChild!, 6)
      multiLiRange.setEnd(multiLi.querySelector('p')!.firstChild!, 6)
      expect(rangeToMarkdown(blocks, multiLiRange)).toBe('2. line\n\n   Second')

      // Whitespace-only and multi-line partial selections inside blockquote
      const bq = blocks.querySelector('blockquote')!
      const wsBq = document.createRange()
      wsBq.setStart(bq.querySelector('p')!.firstChild!, 0)
      wsBq.setEnd(bq.querySelector('p')!.firstChild!, 2)
      expect(rangeToMarkdown(blocks, wsBq)).toBeNull()

      // Multi-line partial selection inside a multi-paragraph blockquote preserves `> `
      bq.firstElementChild!.textContent = 'First quote para'
      const multiBq = document.createRange()
      multiBq.setStart(bq.firstElementChild!.firstChild!, 6)
      multiBq.setEnd(bq.lastElementChild!.firstChild!, 5)
      expect(rangeToMarkdown(blocks, multiBq)).toBe('> quote para\n>\n> Quote')
      bq.firstElementChild!.textContent = '   '

      // Image-only blockquote (`fullText === ''` in `isFullElementSelected`)
      const imgBq = blocks.querySelectorAll('blockquote')[2]!
      const imgBqRange = document.createRange()
      imgBqRange.selectNode(imgBq.firstElementChild!)
      expect(rangeToMarkdown(blocks, imgBqRange)).toBe('> ![q](https://example.com/q.png)')

      // Whitespace-only partial selection inside a table cell
      const firstTdText = blocks.querySelector('tbody td')!.firstChild! as Text
      const wsCell = document.createRange()
      wsCell.setStart(firstTdText, 0)
      wsCell.setEnd(firstTdText, 2)
      expect(rangeToMarkdown(blocks, wsCell)).toBeNull()

      // Selecting across thead + ragged tbody rows, plus partial second-column selection
      const firstTable = blocks.querySelector('table')!
      const tableRange = document.createRange()
      tableRange.selectNodeContents(firstTable)
      expect(rangeToMarkdown(blocks, tableRange)).toBe(
        '| H1 | |\n| :- | - |\n| | C2 |\n| R2C1 | R2C2 |',
      )
      const firstTableCells = firstTable.querySelectorAll('tbody td')
      const col2Only = document.createRange()
      col2Only.setStart(firstTableCells[1]!.firstChild!, 0)
      col2Only.setEnd(firstTableCells[3]!.firstChild!, 4)
      expect(rangeToMarkdown(blocks, col2Only)).toBe(
        '| H1 | |\n| :- | - |\n| | C2 |\n| R2C1 | R2C2 |',
      )

      // Partial selection starting in trailing whitespace of a non-empty table cell across empty paragraph + empty list returns null
      const secondTable = blocks.querySelectorAll('table')[2]!
      const emptyUl = blocks.querySelectorAll('ul')[0]!
      const tailEmptyRange = document.createRange()
      tailEmptyRange.setStart(secondTable.querySelector('td')!.firstChild!, 4)
      tailEmptyRange.setEndAfter(emptyUl)
      expect(rangeToMarkdown(blocks, tailEmptyRange)).toBeNull()

      // Full single UL LI selection, plus partial multiline LI selections (break, nested strong break, and pre-wrap newline)
      const ulItems = blocks.querySelectorAll('ul')[1]!.children
      const fullUlItem = document.createRange()
      fullUlItem.selectNodeContents(ulItems[0]!)
      expect(rangeToMarkdown(blocks, fullUlItem)).toBe('- Bullet one')

      const partialStrongBrLi = document.createRange()
      partialStrongBrLi.setStart(ulItems[1]!.querySelector('strong')!.firstChild!, 1)
      partialStrongBrLi.setEnd(ulItems[1]!.querySelector('strong')!.lastChild!, 3)
      expect(rangeToMarkdown(blocks, partialStrongBrLi)).toBe('- **irst\\\n  Sec**')

      const partialPreLi = document.createRange()
      partialPreLi.setStart(ulItems[2]!.querySelector('span')!.firstChild!, 1)
      partialPreLi.setEnd(ulItems[2]!.querySelector('span')!.firstChild!, 7)
      expect(rangeToMarkdown(blocks, partialPreLi)).toBe('- re\n  lin')

      // Headless document (`defaultView === null`) preserves soft-break collapse
      const headless = document.implementation.createHTMLDocument()
      const headlessSource = headless.createElement('div')
      headlessSource.textContent = 'alpha\nbeta'
      const headlessRange = headless.createRange()
      headlessRange.selectNodeContents(headlessSource)
      expect(rangeToMarkdown(headlessSource, headlessRange)).toBe('alpha beta')

      // Full selection across all blocks covers loose list, fallback fence backtick escalation, and empty block pieces
      const allBlocks = document.createRange()
      allBlocks.selectNodeContents(blocks)
      const allText = rangeToMarkdown(blocks, allBlocks)!
      expect(allText).toContain('`````\n````\n```\n````\n`````')
      expect(allText).toContain('1. Loose one\n\n2. Loose two')
      expect(allText).toContain('1) Plain ordered')
    } finally {
      blocks.remove()
    }
  })
})
