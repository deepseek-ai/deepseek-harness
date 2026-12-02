/** Live, interactive: button clicks, inbound albums and files, downloads. Needs a person in the chat. */
import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { type Element, h } from '@deepseek-ai/satori-element'
import type { MessageHandle, Session } from '@deepseek-ai/cordis-plugin-im-core'
import { direct, mountLive, token } from './harness.ts'

const LOG = join(tmpdir(), 'dsh-telegram-interactive.log')
const log = (line: string) => {
  appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`)
  console.log(line)
}

/** Every media element of an inbound message. */
function mediaOf(root: Element): Element[] {
  const out: Element[] = []
  const walk = (el: Element) => {
    if (el.type === 'img' || el.type === 'video' || el.type === 'audio' || el.type === 'file') out.push(el)
    el.children.forEach(walk)
  }
  walk(root)
  return out
}

describe.skipIf(!token || !process.env.DSH_TELEGRAM_INTERACTIVE)('telegram live: interactive', () => {
  it('handles clicks, albums and file downloads', async () => {
    const minutes = Number(process.env.DSH_TELEGRAM_INTERACTIVE_MINUTES ?? 15)
    const { ctx, bot } = await mountLive()
    const handles = new Map<string, MessageHandle>()
    const clicks: string[] = []
    const received: { id: string; files: number; album: boolean; chat: string }[] = []

    ctx.on('interaction/button', (session: Session) => {
      const button = session.button!
      clicks.push(button.id)
      log(`click ${button.id} data=${button.data ?? ''} by ${button.user.id} on ${button.message?.id}`)
      button.defer?.()
      void (async () => {
        await button.respond?.({ toast: { type: button.id.endsWith('warn') ? 'warning' : 'success', content: `clicked ${button.id}` } })
        const handle = handles.get(button.message?.id ?? '')
        if (handle) {
          await bot.edit(handle, handle.mode === 'rich'
            ? [h('h3', 'Rich buttons'), h('p', `✅ ${button.user.name ?? button.user.id} clicked `, h('code', button.id)), h('button-group', h('button', { type: 'action', id: 'rich:again' }, 'Again'))]
            : [h('p', `✅ clicked `, h('code', button.id), ` (${clicks.length})`), h('button', { type: 'action', id: 'text:again' }, 'Again')])
        }
      })().catch(error => log(`click handling failed: ${String(error)}`))
    })

    ctx.on('message', (session: Session) => {
      const message = session.message!
      const media = mediaOf(message.content)
      log(`message ${message.id} in ${message.chat.id} self=${message.mentions.self} media=${media.length}: ${message.content.toString().slice(0, 300)}`)
      void (async () => {
        if (!media.length) return
        const lines: string[] = []
        for (const el of media) {
          const src = (el.attrs as { src: string }).src
          const started = Date.now()
          const response = await ctx.http(src, { responseType: (raw: Response) => raw })
          const bytes = new Uint8Array(await response.arrayBuffer())
          const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 12)
          const name = (el.attrs as { name?: string }).name ?? el.type
          lines.push(`${name}: ${bytes.byteLength} B sha256 ${digest} (${Date.now() - started} ms)`)
        }
        received.push({ id: message.id, files: media.length, album: media.length > 1, chat: message.chat.id })
        log(`downloaded ${lines.join(' | ')}`)
        await bot.send({ chat: message.chat, referrer: message.referrer }, [h('quote', { id: message.id }), h('p', h('b', `Downloaded ${media.length} file(s):`)), h('pre', lines.join('\n'))])
      })().catch(error => log(`download failed: ${String(error)}`))
    })

    const text = await bot.send(direct, [
      h('p', '[interactive] Text-mode keyboard — press a button:'),
      h('button-group', h('button', { type: 'action', id: 'text:ok', data: 'payload' }, 'OK'), h('button', { type: 'action', id: 'text:warn', theme: 'danger' }, 'Warn')),
      h('button', { type: 'action', id: `text:${'long'.repeat(20)}` }, 'Long id (hashed)'),
    ])
    handles.set(text.handle.parts[0]!.id, text.handle)
    const rich = await bot.send(direct, [
      h('h3', 'Rich buttons'),
      h('p', 'Inline ', h('button', { type: 'action', id: 'rich:inline' }, 'inline'), ' or a row:'),
      h('button-group', { align: 'center' }, h('button', { type: 'action', id: 'rich:a', variant: 'primary' }, 'Primary'), h('button', { type: 'action', id: 'rich:warn', variant: 'danger' }, 'Danger')),
    ])
    handles.set(rich.handle.parts[0]!.id, rich.handle)
    log('ready: waiting for clicks and files')

    const deadline = Date.now() + minutes * 60_000
    while (Date.now() < deadline) {
      const done = clicks.some(id => id.startsWith('text:')) && clicks.some(id => id.startsWith('rich:'))
        && received.some(item => item.album) && received.reduce((sum, item) => sum + item.files, 0) >= 4
      if (done) break
      await new Promise(resolve => setTimeout(resolve, 1000))
    }
    log(`summary: clicks=${JSON.stringify(clicks)} received=${JSON.stringify(received)}`)
    await new Promise(resolve => setTimeout(resolve, 3000))
    await ctx.fiber.dispose()
    expect(clicks.length).toBeGreaterThan(0)
  })
})
