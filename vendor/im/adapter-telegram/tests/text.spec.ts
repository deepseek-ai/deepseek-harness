import { describe, expect, it } from 'vitest'
import { h } from '@deepseek-ai/satori-element'
import { markdown } from '@deepseek-ai/cordis-plugin-im-markdown'
import { runConformance } from '@deepseek-ai/cordis-plugin-im-core/src/testing.ts'
import { splitFormatted, type TgPayload } from '@deepseek-ai/cordis-plugin-im-adapter-telegram'
import { direct, group, image, mountTelegram, userSession } from './fixtures/fake.ts'

async function textBot() {
  return (await mountTelegram({ richMessages: 'off' })).bot
}

async function render(content: Parameters<Awaited<ReturnType<typeof textBot>>['render']>[1]) {
  const bot = await textBot()
  const result = await bot.render(direct, content)
  expect(result.mode).toBe('text')
  return { payloads: result.payloads as TgPayload[], report: result.report }
}

describe('text mode', () => {
  it('passes the conformance checks', async () => {
    const bot = await textBot()
    const result = await runConformance(bot, 'text')
    expect(result.problems).toEqual([])
  })

  it('places entities at UTF-16 offsets across emoji and CJK', async () => {
    const { payloads } = await render([h('p', '😀中文 ', h('b', 'bold ', h('i', 'both')), ' tail')])
    expect(payloads).toEqual([{
      kind: 'text',
      text: '😀中文 bold both tail',
      entities: [
        { _: 'messageEntityBold', offset: 5, length: 9 },
        { _: 'messageEntityItalic', offset: 10, length: 4 },
      ],
      callbacks: {},
    }])
  })

  it('renders links, mentions, code and spoilers', async () => {
    const { payloads } = await render([h('p',
      h('a', { href: 'https://t.me' }, 'link'), ' ',
      h('at', { type: 'user', id: '42', name: 'Ann' }), ' ',
      h('code', 'x\ny'), ' ',
      h('spoiler', 'secret'), ' ',
      h('at', { type: 'user', id: '@handle' }),
    )])
    const payload = payloads[0] as Extract<TgPayload, { kind: 'text' }>
    expect(payload.text).toBe('link @Ann x y secret @handle')
    expect(payload.entities).toEqual([
      { _: 'messageEntityTextUrl', offset: 0, length: 4, url: 'https://t.me' },
      { _: 'messageEntityMentionName', offset: 5, length: 4, userId: 42 },
      { _: 'messageEntityCode', offset: 10, length: 3 },
      { _: 'messageEntitySpoiler', offset: 14, length: 6 },
    ])
  })

  it('renders code blocks, quotes and collapsed details as block entities', async () => {
    const { payloads } = await render([
      h('pre', { lang: 'ts' }, 'let a = 1\n'),
      h('blockquote', h('p', 'one'), h('p', 'two')),
      h('details', h('summary', 'Title'), h('p', 'body')),
    ])
    const payload = payloads[0] as Extract<TgPayload, { kind: 'text' }>
    expect(payload.text).toBe('let a = 1\n\none\n\ntwo\n\nTitle\n\nbody')
    expect(payload.entities).toEqual([
      { _: 'messageEntityPre', offset: 0, length: 9, language: 'ts' },
      { _: 'messageEntityBlockquote', offset: 11, length: 8 },
      { _: 'messageEntityBlockquote', offset: 21, length: 11, collapsed: true },
      { _: 'messageEntityBold', offset: 21, length: 5 },
    ])
  })

  it('keeps a lowered list on consecutive lines and reports it degraded', async () => {
    const { payloads, report } = await render(markdown('Intro\n\n- one\n- two\n  - nested\n\nOutro'))
    expect((payloads[0] as { text: string }).text).toBe('Intro\n\n• one\n• two\n  ◦ nested\n\nOutro')
    expect(report.degraded.map(entry => entry.tag)).toContain('ul')
  })

  it('splits long text at paragraph boundaries and clips entities', async () => {
    const paragraph = 'word '.repeat(500).trim()
    const { payloads, report } = await render([h('p', h('b', paragraph)), h('p', paragraph)])
    expect(payloads.length).toBe(2)
    for (const payload of payloads) expect((payload as { text: string }).text.length).toBeLessThanOrEqual(4096)
    expect((payloads[0] as Extract<TgPayload, { kind: 'text' }>).entities).toEqual([{ _: 'messageEntityBold', offset: 0, length: paragraph.length }])
    expect(report.split).toBe(1)
  })

  it('splits an oversized paragraph without breaking surrogate pairs or entities', () => {
    const text = '😀'.repeat(3000)
    const parts = splitFormatted({ text, entities: [{ _: 'messageEntityBold', offset: 0, length: text.length }] }, 4096)
    expect(parts.map(part => part.text).join('')).toBe(text)
    for (const part of parts) {
      expect(part.text.length).toBeLessThanOrEqual(4096)
      expect(part.entities).toEqual([{ _: 'messageEntityBold', offset: 0, length: part.text.length }])
    }
  })

  it('turns the text before a picture into its caption above it', async () => {
    const { payloads } = await render([h('p', 'Look:'), h('img', { src: image })])
    expect(payloads).toEqual([{
      kind: 'media',
      media: { type: 'photo', file: `dryrun:image:${image}` },
      text: 'Look:',
      entities: [],
      invert: true,
      callbacks: {},
    }])
  })

  it('takes the closing text as the caption of a leading picture', async () => {
    const { payloads } = await render([h('img', { src: image }), h('p', 'below')])
    expect(payloads).toEqual([expect.objectContaining({ kind: 'media', text: 'below', invert: false })])
  })

  it('groups pictures and videos into albums of at most ten, documents apart', async () => {
    const pictures = Array.from({ length: 12 }, (_, index) => h('img', { src: `${image}#${index}` }))
    const { payloads } = await render([h('p', 'Album'), ...pictures, h('video', { src: 'https://example.com/v.mp4' }), h('file', { src: 'https://example.com/a.pdf' }), h('file', { src: 'https://example.com/b.pdf' })])
    expect(payloads.map(payload => payload.kind === 'album' ? `album:${payload.items.length}` : payload.kind)).toEqual(['album:10', 'album:3', 'album:2'])
    expect(payloads[0]).toMatchObject({ text: 'Album', invert: true })
    expect((payloads[1] as Extract<TgPayload, { kind: 'album' }>).items.map(item => item.type)).toEqual(['photo', 'photo', 'video'])
    expect((payloads[2] as Extract<TgPayload, { kind: 'album' }>).items.map(item => item.type)).toEqual(['document', 'document'])
  })

  it('sends a long text before its picture as its own message', async () => {
    const long = 'x'.repeat(1500)
    const { payloads } = await render([h('p', long), h('img', { src: image })])
    expect(payloads.map(payload => payload.kind)).toEqual(['text', 'media'])
  })

  it('lays out the keyboard: one row per group, loose buttons apart, on the last part', async () => {
    const { payloads, report } = await render([
      h('p', 'Pick one'),
      h('button-group', h('button', { type: 'action', id: 'a', data: 'x' }, 'A'), h('button', { type: 'action', id: 'b', theme: 'danger' }, 'B')),
      h('button', { type: 'link', href: 'https://t.me' }, 'Open'),
      h('button', { type: 'action', id: 'off', disabled: true }, 'Off'),
    ])
    expect(payloads).toHaveLength(1)
    expect(payloads[0]).toMatchObject({
      kind: 'text',
      text: 'Pick one',
      keyboard: {
        rows: [
          [{ type: 'callback', text: 'A', data: 'a\nx' }, { type: 'callback', text: 'B', data: 'b', style: 'danger' }],
          [{ type: 'url', text: 'Open', url: 'https://t.me' }],
          [{ type: 'disabled', text: 'Off' }],
        ],
      },
    })
    expect(report.degraded).toEqual([])
  })

  it('records a hashed callback key for a long button id', async () => {
    const id = `card:${'x'.repeat(80)}`
    const { payloads } = await render([h('p', 'x'), h('button', { type: 'action', id, data: 'd' }, 'Long')])
    const payload = payloads[0] as Extract<TgPayload, { kind: 'text' }>
    const data = (payload.keyboard!.rows[0]![0] as { data: string }).data
    expect(data).toMatch(/^~[\w-]{22}$/)
    expect(payload.callbacks).toEqual({ [data]: { id, data: 'd' } })
  })

  it('puts a keyboard after an album on a message of its own', async () => {
    const { payloads } = await render([h('img', { src: `${image}#1` }), h('img', { src: `${image}#2` }), h('button', { type: 'action', id: 'go' }, 'Go')])
    expect(payloads.map(payload => payload.kind)).toEqual(['album', 'text'])
    expect(payloads[1]).toMatchObject({ text: '\u2063', keyboard: { rows: [[{ type: 'callback', data: 'go' }]] } })
  })

  it('does not render buttons for a user account', async () => {
    const { bot } = await mountTelegram({ account: { type: 'user', session: userSession() }, richMessages: 'off' })
    const result = await bot.render(group, [h('p', 'x'), h('button', { type: 'action', id: 'go' }, 'Go')])
    expect((result.payloads[0] as { keyboard?: unknown }).keyboard).toBeUndefined()
    expect(result.report.dropped.map(entry => entry.what)).toContain('button:go')
  })

  it('refuses a draft with too many entities before any request', async () => {
    const bot = await textBot()
    const many = Array.from({ length: 101 }, (_, index) => h('b', `w${index} `))
    await expect(bot.send(direct, [h('p', ...many)])).rejects.toMatchObject({ kind: 'limit', published: 'no' })
    expect(bot.fake.of('sendText')).toEqual([])
  })
})
