/** Persona prefix and suffix read from volatile configuration at each assembly. */

import { expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt, { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { liveConfig } from '../../../settings/settings/tests/live-config.ts'

async function boot(config: { personaPrefix?: string; personaSuffix?: string }) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  const live = await liveConfig(ctx, SystemPrompt, { includeHarnessIdentity: false, ...config })
  return { ctx, live }
}

it('reads the current persona at each assembly while the plugin and its registrations stay mounted', async () => {
  const { ctx, live } = await boot({ personaPrefix: 'First persona.' })
  ctx.systemPrompt.section({ name: 'kept', order: 10, text: 'Kept section.' })
  const before = live.fiber
  expect(renderPrompt(await ctx.systemPrompt.assemble())).toBe('First persona.\n\nKept section.')

  await live.update({ personaPrefix: 'Second persona.', personaSuffix: 'Closing line.' })

  expect(live.entry.fiber === before).toBe(true)
  expect(renderPrompt(await ctx.systemPrompt.assemble())).toBe('Second persona.\n\nKept section.\n\nClosing line.')
})

it('sends a changed persona to a Session as a replacement of that section and nothing for an equal value', async () => {
  const { ctx, live } = await boot({ personaPrefix: 'First persona.' })
  const session = await createUnpublishedSession(ctx, { id: SessionId('persona') })
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  const admit = async () => {
    const updates = (await ctx.systemPrompt.assemble({ session })).systemUpdates(false)
    for (const { message, intent } of updates) session.append('system/message', { turn: 1, step: 1, message }, intent)
    return updates.map(({ message }) => ({
      text: message.content.flatMap(block => block.type === 'text' ? [block.text] : []),
      sections: message.source.sections,
    }))
  }
  expect(await admit()).toEqual([{
    text: ['First persona.'],
    sections: [{ name: 'deployment:persona-prefix', order: 0, state: 'active', contentIndex: 0 }],
  }])

  await live.update({ personaPrefix: 'Second persona.' })
  expect(await admit()).toEqual([{
    text: ['The following replaces the earlier instructions from deployment:persona-prefix.', 'Second persona.'],
    sections: [{ name: 'deployment:persona-prefix', order: 0, state: 'active', contentIndex: 1, noticeIndex: [0] }],
  }])

  await live.update({ personaPrefix: 'Second persona.' })
  expect(await admit()).toEqual([])
})
