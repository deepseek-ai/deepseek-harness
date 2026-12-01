/** Live: streaming through both drivers, in both modes, and plain edits. */
import { afterAll, describe, expect, it } from 'vitest'
import { h } from '@deepseek-ai/satori-element'
import { markdown } from '@deepseek-ai/cordis-plugin-im-markdown'
import type { Context } from '@deepseek-ai/cordis'
import type { Target } from '@deepseek-ai/cordis-plugin-im-core'
import type TelegramBot from '@deepseek-ai/cordis-plugin-im-adapter-telegram'
import { direct, group, mountLive, pngOf, sleep, token } from './harness.ts'

const ANSWER = [
  '## Streaming answer',
  'This answer is written **token by token** so the reader sees it grow.',
  '',
  '- first point with `code`',
  '- second point',
  '',
  '| a | b |',
  '|---|---|',
  '| 1 | 2 |',
  '',
  'Done. 完成。',
].join('\n')

/** Stream `ANSWER` in growing prefixes, then close with the whole answer. */
async function streamAnswer(bot: TelegramBot, target: Target, label: string) {
  const stream = bot.stream(target)
  const words = ANSWER.split(/(?<=\s)/)
  let text = `${label}\n\n`
  for (const word of words) {
    text += word
    stream.update(markdown(text))
    await sleep(60)
  }
  const result = await stream.close(markdown(text))
  return { stream, result }
}

const contexts: Context[] = []
afterAll(async () => {
  for (const ctx of contexts) await ctx.fiber.dispose()
})

async function mount(input: Parameters<typeof mountLive>[0] = {}) {
  const mounted = await mountLive(input)
  contexts.push(mounted.ctx)
  return mounted.bot
}

describe.skipIf(!token)('telegram live: stream', () => {
  it('streams a rich draft into the private chat', async () => {
    const bot = await mount()
    const { stream, result } = await streamAnswer(bot, direct, '[draft · rich]')
    expect(stream.strategy).toBe('edit')
    expect(result.handle.mode).toBe('rich')
    expect((result.handle.state as { kind: string; fallback: boolean }).fallback).toBe(false)
    expect(result.handle.parts).toHaveLength(1)
  })

  it('streams a text draft into the private chat', async () => {
    const bot = await mount({ richMessages: 'off' })
    const { result } = await streamAnswer(bot, direct, '[draft · text]')
    expect(result.handle.mode).toBe('text')
    expect((result.handle.state as { kind: string }).kind).toBe('draft')
  })

  it('streams by edits into the group (rich)', async () => {
    const bot = await mount()
    const { result } = await streamAnswer(bot, group, '[edit · rich]')
    expect(result.handle.mode).toBe('rich')
    expect(result.handle.edits).toBeGreaterThan(0)
  })

  it('streams by edits into the group (text)', async () => {
    const bot = await mount({ richMessages: 'off' })
    const { result } = await streamAnswer(bot, group, '[edit · text]')
    expect(result.handle.mode).toBe('text')
    expect(result.handle.edits).toBeGreaterThan(0)
  })

  it('streams by edits into the private chat with drafts disabled', async () => {
    const bot = await mount({ stream: { draft: false, draftIntervalMs: 300, editIntervalMs: 1000, canStop: false } })
    const { result } = await streamAnswer(bot, direct, '[edit · private]')
    expect((result.handle.state as { kind: string }).kind).toBe('edit')
  })

  it('resolves a stream whose final state gains a picture by recall and resend', async () => {
    const bot = await mount({ richMessages: 'off' })
    const stream = bot.stream(group)
    stream.update([h('p', '[edit · shape] text first')])
    await sleep(2500)
    const result = await stream.close([h('p', '[edit · shape] and now a picture'), h('img', { src: pngOf([40, 160, 90]) })])
    expect(result.handle.parts[0]!.kind).toBe('media')
  })

  it('edits a published message in place and by replacement', async () => {
    const bot = await mount()
    const sent = await bot.send(group, [h('p', '[edit] version 1')])
    const inPlace = await bot.edit(sent.handle, [h('p', '[edit] version 2 — ', h('b', 'edited in place'))], { strategy: 'in-place' })
    expect(inPlace.handle.edits).toBe(1)
    const same = await bot.edit(sent.handle, [h('p', '[edit] version 2 — ', h('b', 'edited in place'))])
    expect(same.handle.parts[0]!.id).toBe(sent.handle.parts[0]!.id)
    const replaced = await bot.edit(sent.handle, [h('p', '[edit] version 3 — replaced')], { strategy: 'replace' })
    expect(replaced.handle.parts[0]!.id).not.toBe(sent.handle.parts[0]!.id)
    const rich = await bot.send(group, markdown('## [edit] rich v1\n- a'))
    await bot.edit(rich.handle, markdown('## [edit] rich v2\n- a\n- b'))
  })

  it('deletes a message and reacts to one', async () => {
    const bot = await mount()
    const sent = await bot.send(group, [h('p', '[delete] this message disappears')])
    await sleep(1000)
    await bot.delete(sent.handle)
    const kept = await bot.send(group, [h('p', '[reaction] 👍 added and removed')])
    const ref = { id: kept.handle.parts[0]!.id, chat: group.chat }
    await bot.createReaction!(ref, '👍')
    await sleep(1500)
    await bot.deleteReaction!(ref, '👍')
    await bot.createReaction!(ref, '🔥')
  })
})
