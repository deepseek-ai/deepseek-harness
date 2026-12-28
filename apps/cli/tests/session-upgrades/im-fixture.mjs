/** Local adapter for the released IM plugin. Loaded from the private home with that release's npm dependencies. */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { h } from '@deepseek-ai/cordis-plugin-im-core'
import { createTextMode, FakeAdapter } from '@deepseek-ai/cordis-plugin-im-core/testing'

/** Profile fixture identity. */
export const name = 'survey-account'
/** The real message host and a local platform adapter registry. */
export const inject = ['satori', 'im']

class SurveyAdapter extends FakeAdapter {
  async members() {
    return { data: [{ id: 'survey-1', name: 'Surveyor' }] }
  }
}

/**
 * Admit one local message and expose the hosted ID for the SDK's first prompt.
 * @param ctx - Cordis context in the historical CLI.
 */
export async function apply(ctx) {
  await ctx.plugin(SurveyAdapter, { modes: { text: createTextMode() }, selfId: 'bot-user' })
  const bot = ctx.bots.find(candidate => candidate instanceof SurveyAdapter)
  ctx.effect(() => ctx.im.sources.provide({ id: 'survey', bot: 'fake:bot', writable: true }))
  const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'
  const message = {
    id: 'sample', chat: { id: 'chat', type: 'group' }, sender: { id: 'survey-1', name: 'Surveyor' },
    content: h('message', h.text('Survey the south area.'), h('img', { src: image }),
      h('file', { src: 'data:text/plain;base64,c291dGgK', name: 'note.txt' })),
    mentions: { self: true, all: false, users: [] }, time: Date.now(), referrer: undefined, raw: null,
  }
  await bot.receive(bot.session({ type: 'message', id: message.id, timestamp: message.time, message }))
  const record = await ctx.im.sessions.ensure({
    key: 'fixture', owner: 'survey', chat: 'fake:bot|chat', output: 'none',
    composition: { agentPreset: 'standard', cwd: process.cwd(), provider: 'deepseek-official', model: 'deepseek-flash' },
  })
  await writeFile(join(process.env.HOME, 'im.id'), record.sessionId)
  ctx.provide('surveySeed', {})
}
