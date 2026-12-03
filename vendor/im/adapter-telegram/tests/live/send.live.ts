/** Live: one message of every kind into the private chat and the group. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { h } from '@deepseek-ai/satori-element'
import { markdown } from '@deepseek-ai/cordis-plugin-im-markdown'
import type { Context } from '@deepseek-ai/cordis'
import type TelegramBot from '@deepseek-ai/cordis-plugin-im-adapter-telegram'
import { direct, group, mountLive, pngOf, token } from './harness.ts'

const png = pngOf([220, 60, 60])
const png2 = pngOf([60, 120, 220])
const txt = `data:text/plain;base64,${Buffer.from('hello from the telegram adapter\n').toString('base64')}`

describe.skipIf(!token)('telegram live: send', () => {
  let ctx: Context
  let bot: TelegramBot
  beforeAll(async () => {
    ({ ctx, bot } = await mountLive())
  })
  afterAll(async () => {
    await ctx?.fiber.dispose()
  })

  it('sends formatted text', async () => {
    const result = await bot.send(direct, [
      h('p', 'Plain, ', h('b', 'bold'), ', ', h('i', 'italic'), ', ', h('u', 'under'), ', ', h('s', 'strike'), ', ', h('spoiler', 'spoiler'), ', ', h('code', 'code'), ' and ', h('a', { href: 'https://telegram.org' }, 'a link'), '.'),
      h('p', 'Mention: ', h('at', { type: 'user', id: '5192080494', name: 'you' }), ' — emoji 😀 中文 ', h('b', h('i', 'nested'))),
      h('blockquote', h('p', 'A quote'), h('p', 'second paragraph')),
      h('pre', { lang: 'ts' }, 'const x: number = 1\nconsole.log(x)'),
      h('details', h('summary', 'Collapsed section'), h('p', 'hidden body line 1'), h('p', 'line 2')),
    ])
    expect(result.handle.mode).toBe('text')
    expect(result.handle.parts).toHaveLength(1)
  })

  it('sends a rich message with headings, lists and a table', async () => {
    const result = await bot.send(direct, markdown([
      '# Heading 1',
      '## Heading 2',
      'Paragraph with **bold**, _italic_, `code` and a [link](https://t.me).',
      '',
      '- item one',
      '- item two',
      '  - nested',
      '1. first',
      '2. second',
      '- [x] done',
      '- [ ] todo',
      '',
      '| Metric | Value |',
      '|:------|------:|',
      '| Speed | 42 ms |',
      '| Status | ready |',
      '',
      '---',
      '> quoted **text**',
      '',
      '```python',
      'print("hi")',
      '```',
    ].join('\n')))
    expect(result.handle.mode).toBe('rich')
  })

  it('sends buttons in both modes', async () => {
    const plain = await bot.send(direct, [
      h('p', 'Keyboard under a text message'),
      h('button-group', h('button', { type: 'action', id: 'live:a', data: 'x' }, 'Action A'), h('button', { type: 'action', id: 'live:b', theme: 'danger' }, 'Danger B')),
      h('button', { type: 'link', href: 'https://telegram.org' }, 'Open link'),
    ])
    expect(plain.handle.mode).toBe('text')
    const rich = await bot.send(direct, [
      h('h2', 'Rich buttons'),
      h('p', 'An inline ', h('button', { type: 'action', id: 'live:inline' }, 'inline'), ' button.'),
      h('button-group', { align: 'center' }, h('button', { type: 'action', id: 'live:c', variant: 'primary' }, 'Primary'), h('button', { type: 'action', id: `live:${'long'.repeat(30)}`, data: 'payload' }, 'Long id')),
    ])
    expect(rich.handle.mode).toBe('rich')
  })

  it('sends media, an album and a file', async () => {
    const single = await bot.send(direct, [h('p', 'Caption above the photo'), h('img', { src: png })])
    expect(single.handle.parts[0]!.kind).toBe('media')
    const album = await bot.send(direct, [h('p', 'An album'), h('img', { src: png }), h('img', { src: png2 })])
    expect(album.handle.parts[0]!.kind).toBe('album')
    const file = await bot.send(direct, [h('file', { src: txt, name: 'hello.txt' })])
    expect(file.handle.parts[0]!.kind).toBe('media')
    const richMedia = await bot.send(direct, [h('h3', 'Rich with media'), h('img', { src: png, alt: 'a picture' }), h('p', 'after the picture')])
    expect(richMedia.handle.mode).toBe('rich')
  })

  it('sends into the group', async () => {
    const result = await bot.send(group, [h('p', 'Hello group, ', h('b', 'from the adapter'))])
    expect(result.handle.parts).toHaveLength(1)
  })
})
