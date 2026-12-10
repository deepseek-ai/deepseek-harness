import { describe, expect, it } from 'vitest'
import { h } from '@deepseek-ai/satori-element'
import { markdown } from '@deepseek-ai/cordis-plugin-im-markdown'
import { runConformance } from '@deepseek-ai/cordis-plugin-im-core/src/testing.ts'
import { checkRich, type TgPayload } from '@deepseek-ai/cordis-plugin-im-adapter-telegram'
import { direct, image, mountTelegram, toPlain, userSession } from './fixtures/fake.ts'

async function render(content: Parameters<Awaited<ReturnType<typeof mountTelegram>>['bot']['render']>[1]) {
  const { bot } = await mountTelegram()
  const result = await bot.render(direct, content)
  return { mode: result.mode, payloads: result.payloads as TgPayload[], report: result.report }
}

const p = (text: unknown) => ({ _: 'pageBlockParagraph', text })
const plain = (text: string) => ({ _: 'textPlain', text })

describe('rich mode', () => {
  it('passes the conformance checks', async () => {
    const { bot } = await mountTelegram()
    const result = await runConformance(bot, 'rich')
    expect(result.problems).toEqual([])
  })

  it('is chosen for content the text mode would degrade, and not for plain text', async () => {
    expect((await render([h('p', 'hello ', h('b', 'there'))])).mode).toBe('text')
    expect((await render(markdown('# Title\n\n- a\n- b'))).mode).toBe('rich')
    expect((await render(markdown('| a | b |\n|---|---|\n| 1 | 2 |'))).mode).toBe('rich')
  })

  it('is not declared when rich messages are off, and off by default for a user account', async () => {
    const off = (await mountTelegram({ richMessages: 'off' })).bot
    expect(off.modeOrder).toEqual(['text'])
    const user = (await mountTelegram({ account: { type: 'user', session: userSession() } })).bot
    expect(user.modeOrder).toEqual(['text'])
    const on = (await mountTelegram({ account: { type: 'user', session: userSession() }, richMessages: 'on' })).bot
    expect(on.modeOrder).toEqual(['text', 'rich'])
    const rendered = await on.render(direct, [h('h2', 'Title'), h('button', { type: 'action', id: 'x' }, 'Click')])
    expect(rendered.mode).toBe('rich')
    expect(JSON.stringify(toPlain(rendered.payloads))).not.toContain('pageBlockButtonRow')
    expect(JSON.stringify(toPlain(rendered.payloads))).not.toContain('textButton')
    expect(rendered.report.degraded).toContainEqual(expect.objectContaining({ tag: 'button' }))
  })

  it('renders headings, lists, task items, quotes, code and dividers as page blocks', async () => {
    const { payloads } = await render(markdown([
      '## Heading',
      'Text with **bold** and `code`.',
      '',
      '- one',
      '- two',
      '  - nested',
      '',
      '3. third',
      '4. fourth',
      '',
      '- [x] done',
      '',
      '> quoted',
      '',
      '```js',
      'run()',
      '```',
      '',
      '---',
    ].join('\n')))
    expect(payloads).toHaveLength(1)
    const blocks = toPlain((payloads[0] as Extract<TgPayload, { kind: 'rich' }>).blocks)
    expect(blocks).toEqual([
      { _: 'pageBlockHeading2', text: plain('Heading') },
      p({ _: 'textConcat', texts: [plain('Text with '), { _: 'textBold', text: plain('bold') }, plain(' and '), { _: 'textFixed', text: plain('code') }, plain('.')] }),
      {
        _: 'pageBlockList',
        items: [
          { _: 'pageListItemText', text: plain('one') },
          { _: 'pageListItemBlocks', blocks: [p(plain('two')), { _: 'pageBlockList', items: [{ _: 'pageListItemText', text: plain('nested') }] }] },
        ],
      },
      { _: 'pageBlockOrderedList', start: 3, items: [{ _: 'pageListOrderedItemText', text: plain('third') }, { _: 'pageListOrderedItemText', text: plain('fourth') }] },
      { _: 'pageBlockList', items: [{ _: 'pageListItemText', checkbox: true, checked: true, text: plain('done') }] },
      { _: 'pageBlockBlockquoteBlocks', blocks: [p(plain('quoted'))], caption: { _: 'textEmpty' } },
      { _: 'pageBlockPreformatted', text: plain('run()'), language: 'js' },
      { _: 'pageBlockDivider' },
    ])
  })

  it('renders tables with header cells and alignment', async () => {
    const { payloads } = await render(markdown('| A | B |\n|:--|--:|\n| 1 | **2** |'))
    const blocks = toPlain((payloads[0] as Extract<TgPayload, { kind: 'rich' }>).blocks)
    expect(blocks).toEqual([{
      _: 'pageBlockTable',
      bordered: true,
      title: { _: 'textEmpty' },
      rows: [
        { _: 'pageTableRow', cells: [{ _: 'pageTableCell', header: true, text: plain('A') }, { _: 'pageTableCell', header: true, alignRight: true, text: plain('B') }] },
        { _: 'pageTableRow', cells: [{ _: 'pageTableCell', text: plain('1') }, { _: 'pageTableCell', alignRight: true, text: { _: 'textBold', text: plain('2') } }] },
      ],
    }])
  })

  it('renders the title envelope, details, mentions and links', async () => {
    const { payloads } = await render([
      h('title', { subtitle: 'sub' }, 'The title'),
      h('details', { open: true }, h('summary', 'More'), h('p', 'inside')),
      h('p', h('at', { type: 'user', id: '42', name: 'Ann' }), ' ', h('a', { href: 'https://t.me' }, 'link')),
    ])
    const blocks = toPlain((payloads[0] as Extract<TgPayload, { kind: 'rich' }>).blocks)
    expect(blocks).toEqual([
      { _: 'pageBlockTitle', text: plain('The title') },
      { _: 'pageBlockSubtitle', text: plain('sub') },
      { _: 'pageBlockDetails', open: true, title: plain('More'), blocks: [p(plain('inside'))] },
      p({ _: 'textConcat', texts: [{ _: 'textMentionName', text: plain('@Ann'), userId: 42 }, plain(' '), { _: 'textUrl', text: plain('link'), url: 'https://t.me', webpageId: 'long:0' }] }),
    ])
  })

  it('places media as blocks with the uploaded file and moves a picture out of a sentence', async () => {
    const { payloads, report } = await render([h('h2', 'Media'), h('p', 'before ', h('img', { src: image, alt: 'pic' }), ' after'), h('file', { src: 'https://example.com/a.pdf', name: 'a.pdf' })])
    const blocks = toPlain((payloads[0] as Extract<TgPayload, { kind: 'rich' }>).blocks) as unknown[]
    expect(blocks.slice(1)).toEqual([
      p(plain('before')),
      { block: { _: 'pageBlockPhoto', photoId: 'long:0', caption: { _: 'pageCaption', text: plain('pic'), credit: { _: 'textEmpty' } } }, file: `dryrun:image:${image}` },
      p(plain('after')),
      { block: { _: 'pageBlockDocument', documentId: 'long:0', caption: { _: 'pageCaption', text: plain('a.pdf'), credit: { _: 'textEmpty' } } }, file: 'dryrun:file:https://example.com/a.pdf' },
    ])
    expect(report.moved).toEqual([expect.objectContaining({ tag: 'img', reason: 'telegram-media-block' })])
  })

  it('renders button rows in place, inline buttons inside text, and styles', async () => {
    const longId = `card:${'y'.repeat(80)}`
    const { payloads } = await render([
      h('h3', 'Choose'),
      h('p', 'Inline ', h('button', { type: 'action', id: 'in' }, 'here'), '.'),
      h('button-group', { align: 'center' },
        h('button', { type: 'action', id: 'a', variant: 'primary' }, 'A'),
        h('button', { type: 'link', href: 'https://t.me', variant: 'text' }, 'Link'),
        h('button', { type: 'action', id: longId, data: 'z' }, 'Long'),
      ),
    ])
    const payload = payloads[0] as Extract<TgPayload, { kind: 'rich' }>
    const blocks = toPlain(payload.blocks) as unknown[]
    const longKey = Object.keys(payload.callbacks)[0]!
    expect(payload.callbacks).toEqual({ [longKey]: { id: longId, data: 'z' } })
    expect(blocks.slice(1)).toEqual([
      p({ _: 'textConcat', texts: [plain('Inline '), { _: 'textButton', text: plain('here'), type: { _: 'inlineButtonTypeCallback', data: 'bytes:in' } }, plain('.')] }),
      {
        _: 'pageBlockButtonRow',
        alignCenter: true,
        buttons: [
          { _: 'pageButton', text: plain('A'), type: { _: 'inlineButtonTypeCallback', data: 'bytes:a' }, style: { _: 'richButtonStyle', bgPrimary: true } },
          { _: 'pageButton', text: plain('Link'), type: { _: 'inlineButtonTypeUrl', url: 'https://t.me' }, style: { _: 'richButtonStyle', link: true } },
          { _: 'pageButton', text: plain('Long'), type: { _: 'inlineButtonTypeCallback', data: `bytes:${longKey}` } },
        ],
      },
    ])
  })

  it('reports an empty or oversized draft', () => {
    expect(checkRich({ kind: 'rich', blocks: [], callbacks: {} })).toEqual([expect.objectContaining({ kind: 'shape' })])
    const blocks = Array.from({ length: 501 }, () => ({ _: 'pageBlockDivider' as const }))
    expect(checkRich({ kind: 'rich', blocks, callbacks: {} })).toEqual([expect.objectContaining({ kind: 'size', key: 'limit.elements' })])
  })
})
