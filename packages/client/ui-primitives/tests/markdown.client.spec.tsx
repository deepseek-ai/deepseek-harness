// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { JsonBlock, MarkdownText } from './markdown-test-components.tsx'
import { LinkIconMedium, MarkdownDelegateProvider } from '../src/client/index.ts'
import { cjkFriendlyStrong } from '../src/client/markdown/cjkFriendlyStrong.ts'

afterEach(cleanup)

describe('MarkdownText', () => {
  it('renders CommonMark and GFM elements as semantic DOM', () => {
    const markdown = [
      '# Heading',
      '',
      'Paragraph with **strong**, *emphasis*, ~~deleted~~, `inline`, and [safe](https://example.com).  ',
      'Hard break.',
      '',
      '> Quote',
      '',
      '- parent',
      '  - child',
      '',
      '1. first',
      '2. second',
      '',
      '- [x] done',
      '- [ ] pending',
      '',
      '| Name | Value |',
      '| --- | --- |',
      '| alpha | beta |',
      '',
      '---',
      '',
      '```ts',
      'const answer = 42',
      '```',
      '',
      '<https://deepseek.com>',
    ].join('\n')
    const { container } = render(<MarkdownText text={markdown} />)

    expect(screen.getByRole('heading', { level: 1, name: 'Heading' })).toBeTruthy()
    expect(container.querySelector('strong')?.textContent).toBe('strong')
    expect(container.querySelector('em')?.textContent).toBe('emphasis')
    expect(container.querySelector('del')?.textContent).toBe('deleted')
    expect(container.querySelector('blockquote')?.textContent?.trim()).toBe('Quote')
    expect(container.querySelectorAll('ul')).toHaveLength(3)
    expect(container.querySelector('ol')).not.toBeNull()
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(2)
    expect(container.querySelector('table')?.textContent).toContain('alphabeta')
    expect(container.querySelector('hr')).not.toBeNull()
    expect(container.querySelector('pre code')?.textContent).toContain('const answer = 42')
    // The ts fence routed through the shared CodeBlock: shiki token spans + banner.
    expect(container.querySelector('pre.shiki')).not.toBeNull()
    expect(screen.getByText('ts')).toBeTruthy()
    expect(screen.getByRole('button', { name: '复制' })).toBeTruthy()
    expect(container.querySelector('br')).not.toBeNull()
    expect(screen.getByRole('link', { name: 'safe' }).getAttribute('target')).toBe('_blank')
    expect(screen.getByRole('link', { name: 'https://deepseek.com' })).toBeTruthy()
  })

  it('keeps single tildes literal and strikes only double-tilde runs', () => {
    const source = '约 10~20 分钟，或 30~40 分钟，~~删除~~'
    for (const streaming of [false, true]) {
      const rendered = render(<MarkdownText text={source} streaming={streaming} />)
      expect([...rendered.container.querySelectorAll('del')].map(node => node.textContent)).toEqual(['删除'])
      expect(rendered.container.textContent).toContain('约 10~20 分钟，或 30~40 分钟')
      rendered.unmount()
    }
  })

  it('closes punctuation-terminated strong emphasis before adjacent CJK text', () => {
    const cases = [
      ['**注意：**内容', '注意：'],
      ['**Notice:**内容', 'Notice:'],
      ['**事件中间件（waterfall）**实现', '事件中间件（waterfall）'],
      ['**事件中间件(waterfall)**实现', '事件中间件(waterfall)'],
      ['**句号。**后续', '句号。'],
      ['**Period.**后续', 'Period.'],
      ['**提醒！**继续', '提醒！'],
      ['**Warning!**继续', 'Warning!'],
    ] as const
    const source = cases.map(([markdown]) => markdown).join('\n\n')

    for (const streaming of [false, true]) {
      const rendered = render(<MarkdownText text={source} streaming={streaming} />)
      expect([...rendered.container.querySelectorAll('strong')].map(node => node.textContent))
        .toEqual(cases.map(([, strong]) => strong))
      rendered.unmount()
    }
  })

  it('keeps the CJK strong extension out of escaped, code, math, and ASCII contexts', () => {
    const source = [
      String.raw`\**注意：**内容`,
      '`**注意：**内容`',
      '**Notice:**text',
      '*提醒！*继续',
      '$**注意：**内容$',
      '```md',
      '**注意：**内容',
      '```',
      '**普通**内容',
      '*普通*内容',
      'word**“引号”**word',
      '词*“引号”*继续',
    ].join('\n\n')
    const { container } = render(<MarkdownText text={source} />)

    expect([...container.querySelectorAll('strong')].map(node => node.textContent)).toEqual(['普通'])
    expect([...container.querySelectorAll('em')].map(node => node.textContent)).toEqual(['普通'])
    expect(container.querySelector('code')?.textContent).toBe('**注意：**内容')
    expect(container.querySelector('.katex annotation')?.textContent).toBe('**注意：**内容')
    expect(container.querySelector('pre code')?.textContent).toContain('**注意：**内容')
    expect(container.textContent).toContain('**Notice:**text')
    expect(container.textContent).toContain('*提醒！*继续')
    expect(container.textContent).toContain('**注意：**内容')
    expect(container.textContent).toContain('word**“引号”**word')
    expect(container.textContent).toContain('词*“引号”*继续')
  })

  it('opens strong emphasis after CJK text when the span starts with punctuation', () => {
    const cases = [
      ['针对**“当键盘已经进入深睡眠（彻底断连）时的重连速度”**，继续', ['“当键盘已经进入深睡眠（彻底断连）时的重连速度”']],
      ['一条**“N 小、D 大”**的路', ['“N 小、D 大”']],
      ['是**“用大模型少训”与“用小模型多训”之间的抉择**。', ['“用大模型少训”与“用小模型多训”之间的抉择']],
      ['采用**（实验性）**方案', ['（实验性）']],
      ['导致了**“Wi-Fi 下收不到推送”**的现象，以及包含**（内容）**的列表。', ['“Wi-Fi 下收不到推送”', '（内容）']],
      ['用户判定**「还是有点现代」**，根因是**走错了一代**，不是配色', ['「还是有点现代」', '走错了一代']],
      ['执行**`bluetoothd`**进程，以及**“深睡眠”**测试', ['bluetoothd', '“深睡眠”']],
    ] as const
    const source = cases.map(([markdown]) => markdown).join('\n\n')

    for (const streaming of [false, true]) {
      const rendered = render(<MarkdownText text={source} streaming={streaming} />)
      expect([...rendered.container.querySelectorAll('strong')].map(node => node.textContent))
        .toEqual(cases.flatMap(([, strong]) => strong))
      expect(rendered.container.textContent).not.toContain('**')
      rendered.unmount()
    }
  })

  it('links complete HTTP(S) inline code without promoting commands, unsafe schemes, or fences', () => {
    const localUrl = 'http://127.0.0.1:3199/?demo=1'
    const remoteUrl = 'https://example.com/preview?q=one%20two#result'
    const source = [
      `\`${localUrl}\``,
      `\`${remoteUrl}\``,
      '`curl http://127.0.0.1:3199/?demo=1`',
      '`javascript:alert(1)`',
      '`mailto:dev@example.com`',
      `\`  ${localUrl}  \``,
      '```',
      localUrl,
      '```',
    ].join('\n\n')
    const { container } = render(<MarkdownText text={source} />)

    const links = screen.getAllByRole('link')
    expect(links.map(link => link.getAttribute('href'))).toEqual([localUrl, remoteUrl])
    for (const link of links) {
      expect(link.closest('code')).not.toBeNull()
      expect(link.getAttribute('target')).toBe('_blank')
      expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    }
    links[0]?.focus()
    expect(document.activeElement).toBe(links[0])
    expect(screen.getByText('curl http://127.0.0.1:3199/?demo=1').closest('a')).toBeNull()
    expect(screen.getByText('javascript:alert(1)').closest('a')).toBeNull()
    expect(screen.getByText('mailto:dev@example.com').closest('a')).toBeNull()
    const paddedCode = [...container.querySelectorAll('code')]
      .find(code => code.textContent === ` ${localUrl} `)
    expect(paddedCode?.querySelector('a')).toBeNull()
    expect(container.querySelector('pre code a')).toBeNull()
  })

  it('delegates ordinary HTTP(S) clicks while preserving modified-click behavior', () => {
    const openExternalLink = vi.fn<(href: string) => void>()
    render(
      <MarkdownDelegateProvider openExternalLink={openExternalLink}>
        <MarkdownText text={'[secure](https://example.com/a) [plain](http://example.com/b) `https://example.com/code` [mail](mailto:dev@example.com)'} />
      </MarkdownDelegateProvider>,
    )

    const secure = screen.getByRole('link', { name: 'secure' })
    const plain = screen.getByRole('link', { name: 'plain' })
    const code = screen.getByRole('link', { name: 'https://example.com/code' })
    expect(fireEvent.click(secure)).toBe(false)
    expect(fireEvent.click(plain)).toBe(false)
    expect(fireEvent.click(code)).toBe(false)
    expect(openExternalLink.mock.calls).toEqual([
      ['https://example.com/a'],
      ['http://example.com/b'],
      ['https://example.com/code'],
    ])

    for (const modified of [
      { button: 1 },
      { metaKey: true },
      { ctrlKey: true },
      { shiftKey: true },
      { altKey: true },
    ]) expect(fireEvent.click(secure, modified)).toBe(true)
    expect(openExternalLink).toHaveBeenCalledTimes(3)
    expect(screen.getByRole('link', { name: 'mail' }).getAttribute('target')).toBeNull()
  })

  it('updates the delegated link handler while Markdown is streaming', () => {
    const first = vi.fn<(href: string) => void>()
    const second = vi.fn<(href: string) => void>()
    const source = '[web](https://example.com/)'
    const view = render(
      <MarkdownDelegateProvider openExternalLink={first}>
        <MarkdownText text={source} streaming />
      </MarkdownDelegateProvider>,
    )
    fireEvent.click(screen.getByRole('link', { name: 'web' }))
    view.rerender(
      <MarkdownDelegateProvider openExternalLink={second}>
        <MarkdownText text={source} streaming />
      </MarkdownDelegateProvider>,
    )
    fireEvent.click(screen.getByRole('link', { name: 'web' }))
    expect(first).toHaveBeenCalledOnce()
    expect(second).toHaveBeenCalledOnce()
  })

  it('links inline code through the file-mention resolver: URL first, settled only, never inside links', () => {
    const opened: string[] = []
    const fileMentions = {
      resolve: (value: string) => value === 'index.html' || value === 'out/index.html'
        ? { open: () => { opened.push(value) }, label: 'Open out/index.html', title: 'out/index.html' }
        : undefined,
    }
    const source = [
      '`index.html`',
      '`other.css`',
      '`https://example.com/`',
      // Inside an anchor the mention stays inert code: a button cannot nest there.
      '[see `out/index.html`](https://example.com/doc)',
      '[ref `out/index.html`][target]',
      '[target]: https://example.com/ref',
      '```',
      'index.html',
      '```',
    ].join('\n\n')
    const { container } = render(<MarkdownText text={source} fileMentions={fileMentions} />)

    const mention = screen.getByRole('button', { name: 'Open out/index.html' })
    expect(mention.closest('code')).not.toBeNull()
    // The full path rides title, the same disambiguator the row's chips carry.
    expect(mention.getAttribute('title')).toBe('out/index.html')
    fireEvent.click(mention)
    expect(opened).toEqual(['index.html'])
    // Exactly one live mention: the two inside anchors declined, and an
    // unresolved token plus fenced code stay inert.
    expect(container.querySelectorAll('code button')).toHaveLength(1)
    expect(container.querySelectorAll('a code button, a button')).toHaveLength(0)
    expect(screen.getByText('other.css').closest('button')).toBeNull()
    // URL promotion wins before the resolver sees a token.
    expect(screen.getByText('https://example.com/').closest('a')).not.toBeNull()

    // Streaming renders keep mentions off — the one gate lives here: cached
    // frozen elements must not bake in handlers that could go stale.
    const streamed = render(
      <MarkdownText text={'`index.html`\n\nmore\n\n'} streaming fileMentions={fileMentions} />,
    )
    expect(streamed.container.querySelector('button')).toBeNull()
  })

  it('exposes the CJK strong syntax as a micromark extension needing CommonMark attention markers', () => {
    const extension = cjkFriendlyStrong()
    expect(cjkFriendlyStrong()).toBe(extension)
    const construct = extension.text?.[42]
    const tokenizer = Array.isArray(construct) ? construct[0]?.tokenize : construct?.tokenize
    expect(tokenizer).toBeTypeOf('function')
    expect(() => tokenizer?.call({
      parser: { constructs: { attentionMarkers: {} } },
      previous: null,
    } as never, {} as never, () => undefined, () => undefined)).toThrow(
      'micromark CommonMark attention markers are unavailable',
    )
  })

  it('a fence labeled with an inherited object key renders plain, never crashing shiki', () => {
    for (const label of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      const { container, unmount } = render(<MarkdownText text={'```' + label + '\ncode body\n```'} />)
      expect(container.querySelector('pre.shiki')).toBeNull()
      expect(container.querySelector('pre code')?.textContent).toContain('code body')
      unmount()
    }
  })

  it('an empty fence keeps the stock pre; a language-less fence renders the plain CodeBlock arm', () => {
    const empty = render(<MarkdownText text={'```\n```'} />)
    expect(empty.container.querySelector('pre')?.outerHTML).toBe('<pre><code></code></pre>')

    const plain = render(<MarkdownText text={'```\nno language here\n```'} />)
    expect(plain.container.querySelector('pre.shiki')).toBeNull()
    expect(plain.container.querySelector('pre code')?.textContent).toContain('no language here')
  })

  it('streaming highlights a registered-grammar fence; the finalize swap keeps it highlighted', () => {
    const fence = '```ts\nconst answer = 42\n```'
    const live = render(<MarkdownText text={fence} streaming />)
    const pre = live.container.querySelector('pre.shiki')
    expect(pre).not.toBeNull()
    expect(pre?.textContent).toContain('const answer = 42')
    expect(pre?.querySelectorAll('span[style]').length).toBeGreaterThan(1)
    live.rerender(<MarkdownText text={fence} />)
    expect(live.container.querySelector('pre.shiki')).not.toBeNull()
  })

  it('a growing unclosed fence extends highlighting; completed lines keep their DOM nodes', () => {
    const live = render(<MarkdownText text={'```ts\nconst a = 1\nlet partial'} streaming />)
    const lines = live.container.querySelectorAll('pre.shiki .line')
    expect(lines).toHaveLength(2)
    const firstLine = lines[0]
    live.rerender(<MarkdownText text={'```ts\nconst a = 1\nlet partial = 2\n// tail\n```'} streaming />)
    const grown = live.container.querySelectorAll('pre.shiki .line')
    expect(grown).toHaveLength(3)
    expect(grown[0]).toBe(firstLine)
    expect(grown[2]?.textContent).toBe('// tail')
    expect(live.container.querySelector('pre.shiki')?.textContent).toBe('const a = 1\nlet partial = 2\n// tail')
  })

  it('a fence whose info string is still mid-chunk has no content to color, so no wrong grammar ever paints', () => {
    // '```t' could complete to ts, toml, … — but until its line ends, the
    // fence has no content and keeps the stock empty pre.
    const live = render(<MarkdownText text={'```t'} streaming />)
    expect(live.container.querySelector('pre')?.outerHTML).toBe('<pre><code class="language-t"></code></pre>')
    live.rerender(<MarkdownText text={'```ts\nconst answer = 42'} streaming />)
    expect(live.container.querySelector('pre.shiki')?.textContent).toBe('const answer = 42')
  })

  it('streaming keeps unknown and language-less fences on the plain arm, and ```math literal until settle', () => {
    const live = render(
      <MarkdownText text={'```cobol\nDISPLAY "X".\n```\n\n```\nno language\n```\n\n```math\n\\sqrt{2}\n```'} streaming />,
    )
    expect(live.container.querySelector('pre.shiki')).toBeNull()
    expect(live.container.querySelector('.katex')).toBeNull()
    expect(live.container.textContent).toContain('\\sqrt{2}')
  })

  it('forwards localized labels to fenced code blocks', () => {
    render(<MarkdownText text={'```ts\nconst answer = 42\n```'} codeLabels={{ copyLabel: 'Copy code', copiedLabel: 'Copied' }} />)
    expect(screen.getByRole('button', { name: 'Copy code' })).toBeTruthy()
  })

  it('renders absolute HTTP(S) images with bounded presentation', () => {
    const markdown = [
      '![secure diagram](https://example.com/secure.png)',
      '![plain diagram](http://example.com/plain.png)',
    ].join('\n\n')
    const { container } = render(<MarkdownText text={markdown} />)
    const images = [...container.querySelectorAll('img')]
    expect(images.map(image => image.getAttribute('src'))).toEqual([
      'https://example.com/secure.png',
      'http://example.com/plain.png',
    ])
    for (const image of images) {
      expect(image.getAttribute('loading')).toBe('lazy')
      expect(image.getAttribute('decoding')).toBe('async')
      expect(image.getAttribute('referrerpolicy')).toBe('no-referrer')
    }
  })

  it('omits raw HTML when asked, in settled and streaming renders, and rebuilds the stream when the choice changes', () => {
    const text = 'Before <b>bold</b> after\n\n<div align="center">block</div>\n\nTail'
    const view = render(<MarkdownText text={text} omitHtml />)
    expect(view.container.textContent).toBe('Before bold after\nTail')
    expect(view.container.querySelector('div[align]')).toBeNull()
    view.rerender(<MarkdownText text={text} streaming omitHtml />)
    expect(view.container.textContent).toBe('Before bold after\nTail')
    view.rerender(<MarkdownText text={text} streaming />)
    expect(view.container.textContent).toContain('<div align="center">block</div>')
  })

  it('neutralizes raw HTML, unsafe or relative links, and unsupported images', () => {
    const markdown = [
      '<script>globalThis.compromised = true</script>',
      '<img src="x" onerror="globalThis.compromised = true">',
      '[script](javascript:alert(1)) [relative](/settings)',
      '[mail](mailto:dev@example.com) [web](http://example.com) [upper](HTTPS://example.com)',
      '![relative diagram](private.png)',
      '![absolute diagram](/workspace/private.png)',
      '![file diagram](file:///workspace/private.png)',
      '![script diagram](javascript:alert(1))',
      '![mail diagram](mailto:dev@example.com)',
    ].join('\n\n')
    const { container } = render(<MarkdownText text={markdown} />)

    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
    const neutralized = [...container.querySelectorAll('p')]
      .find(paragraph => paragraph.textContent === 'script relative')
    expect(neutralized?.querySelector('a')).toBeNull()
    expect(screen.getByRole('link', { name: 'mail' }).getAttribute('target')).toBeNull()
    expect(screen.getByRole('link', { name: 'web' }).getAttribute('rel')).toBe('noopener noreferrer')
    expect(screen.getByRole('link', { name: 'upper' }).getAttribute('target')).toBe('_blank')
    expect(screen.getByText('relative diagram')).toBeTruthy()
    expect(screen.getByText('absolute diagram')).toBeTruthy()
    expect(screen.getByText('file diagram')).toBeTruthy()
    expect(screen.getByText('script diagram')).toBeTruthy()
    expect(screen.getByText('mail diagram')).toBeTruthy()
  })

  it('leads a known site link with its own mark and an unknown host with the globe', () => {
    const { container } = render(<MarkdownText text={'[repo](https://github.com/org/repo) [docs](https://example.com/a)'} />)
    const pathsOf = (svg: SVGSVGElement): (string | null)[] => [...svg.querySelectorAll('path')].map(path => path.getAttribute('d'))
    const marks = [...container.querySelectorAll<SVGSVGElement>('p a svg')].map(pathsOf)
    const globe = pathsOf(render(<LinkIconMedium kind="url" />).container.querySelector('svg')!)
    const github = pathsOf(render(<LinkIconMedium kind="url" href="https://github.com/a" />).container.querySelector('svg')!)
    expect(marks).toEqual([github, globe])
  })

  it('keeps incomplete streaming Markdown renderable', () => {
    const { container } = render(<MarkdownText text={'## Streaming\n\n- first\n- **unfinished'} />)
    expect(screen.getByRole('heading', { level: 2, name: 'Streaming' })).toBeTruthy()
    expect(container.querySelectorAll('li')).toHaveLength(2)
    expect(screen.getByText('**unfinished')).toBeTruthy()
  })

  it('renders inline and display TeX through KaTeX without enabling trusted commands', () => {
    const source = [
      'Einstein wrote $E = mc^2$.',
      '',
      '$$',
      '\\frac{\\partial \\mathbf{u}}{\\partial t} + (\\mathbf{u} \\cdot \\nabla)\\mathbf{u} = -\\frac{1}{\\rho}\\nabla p',
      '$$',
      '',
      '$\\href{javascript:alert(1)}{unsafe}$',
    ].join('\n')
    const { container } = render(<MarkdownText text={source} />)

    expect(container.querySelectorAll('.katex')).toHaveLength(3)
    expect(container.querySelectorAll('.katex-display')).toHaveLength(1)
    expect(container.querySelector('.katex-display annotation')?.textContent).toContain('\\frac{\\partial \\mathbf{u}}')
    expect(container.querySelector('a')).toBeNull()
  })

  it('renders dollar and backslash delimiters in prose, display blocks, and table cells', () => {
    const source = [
      'Inline dollar $\\theta$ and backslash \\(\\frac{1}{5}\\).',
      '',
      '\\[\\frac{\\pi}{4} < \\theta < \\frac{\\pi}{2}\\]',
      '',
      '$$\\theta \\in \\left(\\frac{\\pi}{4}, \\frac{\\pi}{2}\\right). \\tag{1}$$',
      '',
      '| Symbol | Value |',
      '| --- | --- |',
      '| $\\theta$ | \\(\\frac{1}{5}\\) |',
    ].join('\n')
    const { container } = render(<MarkdownText text={source} />)

    expect(container.querySelectorAll('.katex')).toHaveLength(6)
    expect(container.querySelectorAll('.katex-display')).toHaveLength(2)
    expect(container.querySelector('.katex-display annotation')?.textContent).toContain('\\frac{\\pi}{4}')
    expect([...container.querySelectorAll('.katex-display')].at(-1)?.querySelector('annotation')?.textContent)
      .toContain('\\tag{1}')
    expect(container.querySelector('.katex-error')).toBeNull()
    expect(container.querySelector('table .katex')).not.toBeNull()
  })

  it('typesets a formula alone on its line as a block and one within a line inline', () => {
    const { container } = render(<MarkdownText text={'Before\n$$a$$\nwith $$b$$ inside:\n$$\nc\n$$\n\n$$d$$ $$e$$\n\n$$f$$ starts a sentence'} />)
    const display = [...container.querySelectorAll('.katex-display annotation')].map(node => node.textContent)
    const all = [...container.querySelectorAll('annotation')].map(node => node.textContent)

    expect(display).toEqual(['a', '\nc\n'])
    expect(all).toEqual(['a', 'b', '\nc\n', 'd', 'e', 'f'])
    expect(container.querySelector('p .katex-display')).toBeNull()
    expect([...container.querySelectorAll('p')].at(-1)?.querySelector('.katex')).not.toBeNull()
  })

  it('keeps whitespace at the edges of a formula as TeX', () => {
    const { container } = render(<MarkdownText text={'$a\\ $ and $\\ b$'} />)

    expect(container.querySelector('.katex-error')).toBeNull()
    expect([...container.querySelectorAll('annotation')].map(node => node.textContent)).toEqual(['a\\ ', '\\ b'])
  })

  it('keeps Markdown markers inside a formula as TeX', () => {
    const { container } = render(<MarkdownText text={'$$`1`$$\n\nInline $$a*b*c$$ and $x_i + y_i$.\n\n$$\na\n- b\n$$'} />)

    expect(container.querySelector('code, em, li')).toBeNull()
    expect(container.querySelectorAll('.katex, .katex-error')).toHaveLength(4)
    expect(container.textContent).not.toContain('$')
  })

  it('keeps currency amounts and shell variables as text', () => {
    const source = ['预算 $2400，已用 $135。', 'US$ 12,60/mês ... US$ 18', 'Between $1-$2 dollars', 'export PATH=$HOME/bin:$PATH']
    const { container } = render(<MarkdownText text={source.join('\n\n')} />)

    expect(container.querySelector('.katex, .katex-error')).toBeNull()
    expect([...container.querySelectorAll('p')].map(node => node.textContent)).toEqual(source)
  })

  it('typesets a fenced formula whose lines are separated by blank lines', () => {
    const { container } = render(<MarkdownText text={'$$\n\\begin{aligned}\na &= b \\\\\n\nc &= d\n\\end{aligned}\n$$\n\nTail'} />)

    expect(container.querySelectorAll('.katex-display')).toHaveLength(1)
    expect(container.querySelector('.katex-error')).toBeNull()
    expect(container.querySelector('p')?.textContent).toBe('Tail')
  })

  it('leaves a display delimiter without a closing delimiter as text and renders the Markdown after it', () => {
    const { container } = render(<MarkdownText text={'$$\nx = 1\n\n- first\n- second\n\nTail \\(x and $y'} />)

    expect(container.querySelector('.katex, .katex-error')).toBeNull()
    expect(container.querySelector('p')?.textContent).toBe('$$\nx = 1')
    expect(container.querySelector('p span')).toBeNull()
    expect(container.querySelectorAll('li')).toHaveLength(2)
    expect(container.textContent).toContain('Tail (x and $y')
  })

  it('typesets a formula that is the whole content of a heading as a block inside the heading', () => {
    const { container } = render(<MarkdownText text={'## $$E = mc^2$$\n\n## Energy $$E$$'} />)
    const headings = [...container.querySelectorAll('h2')]

    expect(headings.map(heading => heading.querySelectorAll('.katex-display').length)).toEqual([1, 0])
    expect(headings.map(heading => heading.querySelectorAll('.katex').length)).toEqual([1, 1])
  })

  it('leaves TeX-looking fenced code literal', () => {
    const source = '```tex\n\\[\\frac{1}{5}\\]\n$$x \\tag{1}$$\n```'
    const { container } = render(<MarkdownText text={source} />)

    expect(container.querySelector('.katex')).toBeNull()
    expect(container.querySelector('pre code')?.textContent).toContain('\\[\\frac{1}{5}\\]')
    expect(container.querySelector('pre code')?.textContent).toContain('$$x \\tag{1}$$')
  })
  it('defers TeX rendering while streaming so incomplete formulas never flash KaTeX errors', () => {
    const partial = '$$\n\\frac{\\partial \\mathbf{u}}{\\partial'
    const complete = '$$\n\\frac{\\partial \\mathbf{u}}{\\partial t}\n$$'
    const live = render(<MarkdownText text={partial} streaming />)

    expect(live.container.querySelector('.katex')).toBeNull()
    expect(live.container.querySelector('.katex-error')).toBeNull()
    expect(live.container.textContent).toContain('\\frac{\\partial \\mathbf{u}}{\\partial')

    live.rerender(<MarkdownText text={complete} />)
    expect(live.container.querySelectorAll('.katex')).toHaveLength(1)
    expect(live.container.querySelectorAll('.katex-display')).toHaveLength(1)
    expect(live.container.querySelector('.katex-error')).toBeNull()
  })
})

describe('JsonBlock', () => {
  it('collapsed by default; toggle reveals pretty-printed payload', () => {
    render(<JsonBlock label="args" payload={{ a: 1 }} />)
    expect(screen.queryByText(/"a": 1/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /args/ }))
    expect(screen.getByText(/"a": 1/)).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: /args/ }))
    expect(screen.queryByText(/"a": 1/)).toBeNull()
  })

  it('defaultOpen renders the body immediately', () => {
    const { container } = render(<JsonBlock label="args" payload={[1, 2]} defaultOpen />)
    expect(container.querySelector('pre')?.textContent).toContain('1')
  })

  it('stringifies undefined payloads via String()', () => {
    const { container } = render(<JsonBlock label="x" payload={undefined} defaultOpen />)
    expect(container.querySelector('pre')?.textContent).toBe('undefined')
  })

  it('falls back to String() for circular payloads', () => {
    const circular: { self?: unknown } = {}
    circular.self = circular
    const { container } = render(<JsonBlock label="x" payload={circular} defaultOpen />)
    expect(container.querySelector('pre')?.textContent).toBe('[object Object]')
  })

  it('truncates beyond the size cap with a suffix note', () => {
    const big = 'x'.repeat(30_000)
    const { container } = render(<JsonBlock label="x" payload={big} defaultOpen />)
    const body = container.querySelector('pre')!.textContent
    expect(body.length).toBeLessThan(30_000)
    expect(body).toContain('截断')
  })
})
