/** Render detection uses recorded tool names, not JSON spelling or quoted skill instructions. */
import type { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { createToolResultMessage, createUserMessage, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ImageBlock } from '@deepseek-ai/dsh-llm'
import { type SessionId } from '@deepseek-ai/dsh-session'
import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished } from 'vitest'
import { MemorySessionDataService, createUnpublishedSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { expectNoRenderContext, officeCalls, officeImages } from './fixtures/real-office.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

it('collects displayed images from native results, inspect output and PTC additional context', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(MemorySessionDataService)
  const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('displayed-images') })
  const image: ImageBlock = { type: 'image', attachment: {
    attachmentId: brandString<AttachmentId>(`sha256:${'a'.repeat(64)}`), mediaType: 'image/png', bytes: 64, width: 8, height: 4,
  } }
  session.append('tool/ptc-dispatch', {
    rootCallId: brandString<ToolCallId>('program'), parentCallId: brandString<ToolCallId>('program'), subCallId: brandString<ToolCallId>('program:1'),
    name: 'document_render', arguments: {}, isError: false, content: [image],
  })
  session.append('user/message', createUserMessage({ content: [image], source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('tool/result', { turn: 1, step: 1,
    message: createToolResultMessage({ callId: brandString<ToolCallId>('failed'), content: [image], isError: true }),
  }, { surfaceOp: 'append' })
  expect(officeImages(session.snapshotEvents())).toEqual([])
  for (const callId of ['render', 'program']) {
    session.append('tool/result', { turn: 1, step: 1,
      message: createToolResultMessage({ callId: brandString<ToolCallId>(callId), content: [image], isError: false }),
    }, { surfaceOp: 'append' })
  }
  session.append('user/message', createUserMessage({ content: [image], source: { kind: 'ptc-mode' } }), { surfaceOp: 'append' })
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'image omitted' }], source: { kind: 'ptc-mode' } }), { surfaceOp: 'append' })
  expect(officeImages(session.snapshotEvents())).toEqual([image, image, image])
})

it.each([undefined, 2])('rejects a native render with JSON indentation %s', async (indent) => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(MemorySessionDataService)
  const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('native-render') })
  session.append('tool/call', {
    turn: 1, step: 1, callId: brandString<ToolCallId>('render'), name: 'document_render',
    arguments: JSON.stringify({ input: 'input.docx' }, null, indent),
  })
  expect(officeCalls(session.snapshotEvents())).toEqual([
    { callId: 'render', name: 'document_render', args: { input: 'input.docx' } },
  ])
  await expect(expectNoRenderContext(ctx, session.snapshotEvents())).rejects.toThrow()
})

it('rejects a PTC render even without a model-visible PTC result', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(MemorySessionDataService)
  const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('ptc-render') })
  session.append('tool/ptc-dispatch', {
    rootCallId: brandString<ToolCallId>('program'), parentCallId: brandString<ToolCallId>('program'), subCallId: brandString<ToolCallId>('program:1'),
    name: 'document_render', arguments: { input: 'input.docx' }, isError: false, content: [],
  })
  expect(session.deriveMessages()).toEqual([])
  expect(officeCalls(session.snapshotEvents())).toEqual([
    { callId: 'program:1', name: 'document_render', args: { input: 'input.docx' } },
  ])
  await expect(expectNoRenderContext(ctx, session.snapshotEvents())).rejects.toThrow()
})

it.each(['document_convert', 'document_recalculate'])('accepts %s and quoted render instructions without a render call', async (name) => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(MemorySessionDataService)
  const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('pdf-conversion') })
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'For visual inspection use document_render.' }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  session.append('tool/call', {
    turn: 1, step: 1, callId: brandString<ToolCallId>('output'), name,
    arguments: JSON.stringify({ input: 'input.xlsx', format: 'xlsx' }),
  })
  expect(officeCalls(session.snapshotEvents())).toEqual([
    { callId: 'output', name, args: { input: 'input.xlsx', format: 'xlsx' } },
  ])
  await expectNoRenderContext(ctx, session.snapshotEvents())
})
