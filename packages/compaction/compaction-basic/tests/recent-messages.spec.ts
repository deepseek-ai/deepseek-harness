import { describe, expect, it } from 'vitest'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import { compactCheckpointSource } from '@deepseek-ai/dsh-compaction'
import type { CompactionId } from '@deepseek-ai/dsh-compaction/types'
import { recentMessages } from '@deepseek-ai/dsh-compaction-basic/src/recent-messages.ts'
import type { FileText } from '@deepseek-ai/dsh-compaction-basic/src/recent-messages.ts'
import { createMessage, createSystemMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, Message, ToolCallId, UserMessage } from '@deepseek-ai/dsh-llm'

const MODEL = 'test-model'
const UNLIMITED = Number.MAX_SAFE_INTEGER

/** Prices a recorded message at its character count, so budgets in these tests are exact. */
function price(message: Message): number {
  return message.content.reduce((total, block) => total + (block.type === 'text' ? block.text.length : 0), 0)
}

const fileText: FileText = ref => `<file ${ref.name}>`

function user(...content: ContentBlock[]): UserMessage {
  return createUserMessage({ content, source: { kind: 'user' } })
}

/** A user-role message whose source kind is declared by a package this one does not depend on. */
function sourced(kind: string, text: string): UserMessage {
  const message = user({ type: 'text', text })
  return { ...message, source: { ...message.source, kind } as UserMessage['source'] }
}

function assistant(...content: ContentBlock[]): Message {
  return createMessage({ role: 'assistant', content, source: { kind: 'model', provider: MODEL, model: MODEL } })
}

function text(value: string): ContentBlock {
  return { type: 'text', text: value }
}

function callId(name: string): ToolCallId {
  return brandString<ToolCallId>(name)
}

function call(id: string, name: string, args = '{}'): ContentBlock {
  return { type: 'tool-call', id: callId(id), name, arguments: args }
}

function result(id: string, value: string, isError = false): Message {
  return createToolResultMessage({ callId: callId(id), content: [text(value)], isError })
}

/** Records every message without a token budget. */
function record(messages: readonly Message[]): string | undefined {
  return recentMessages(messages, UNLIMITED, price, fileText)
}

describe('recent messages recorded in a checkpoint', () => {
  it('records user input, assistant text and tool steps in conversation order', () => {
    const messages: Message[] = [
      createSystemMessage('SYSTEM HEAD'),
      user(text('first question')),
      assistant(text('reading the file'), call('read-1', 'read', '{"path":"a.ts"}')),
      result('read-1', 'file body'),
      createUserMessage({
        content: [text('earlier checkpoint')],
        source: compactCheckpointSource(brandString<CompactionId>('earlier')),
      }),
      assistant(text('first answer'), text('second paragraph')),
      user(text('second question')),
    ]

    expect(record(messages)).toBe([
      '[User] first question',
      '[Assistant] reading the file\n[Tool call] read({"path":"a.ts"})\n[Tool result] file body',
      '[Assistant] first answer\nsecond paragraph',
      '[User] second question',
    ].join('\n\n'))
  })

  it.each([
    'user', 'user-question-reply', 'im', 'agent-message', 'team-message', 'goal', 'schedule', 'webhook',
  ])('records a user-role message from the %s source', (kind) => {
    expect(record([sourced(kind, 'input')])).toBe('[User] input')
  })

  it.each(['agent-instructions', 'runtime-context', 'tool-skill', 'action-cards'])(
    'leaves a user-role message from the %s source out',
    (kind) => {
      expect(record([sourced(kind, 'injected context')])).toBeUndefined()
    },
  )

  it('renders an image by its name and a file by its request handle text', () => {
    const image: Extract<ContentBlock, { type: 'image' }>['attachment'] = {
      attachmentId: brandString<AttachmentId>(`sha256:${'a'.repeat(64)}`), mediaType: 'image/png', bytes: 1, width: 1, height: 1,
    }
    const file: ContentBlock = {
      type: 'file',
      attachment: { attachmentId: brandString<AttachmentId>(`sha256:${'b'.repeat(64)}`), name: 'notes.md', bytes: 12 },
    }
    const message = user(
      text('compare these'),
      { type: 'image', attachment: { ...image, name: 'before.png' } },
      { type: 'image', attachment: image },
      file,
      { type: 'reasoning', text: 'not dialogue text' },
    )
    const shot = createToolResultMessage({
      callId: callId('shot'),
      content: [text('captured'), { type: 'image', attachment: { ...image, name: 'after.png' } }, file],
      isError: false,
    })

    expect(record([message])).toBe('[User] compare these\n[image: before.png]\n[image]\n<file notes.md>')
    expect(record([assistant(call('shot', 'screenshot')), shot])).toBe(
      '[Tool call] screenshot({})\n[Tool result] captured\n[image: after.png]\n<file notes.md>',
    )
  })

  it('leaves out messages that carry neither text nor a tool call', () => {
    const messages: Message[] = [
      user(text('   ')),
      assistant({ type: 'reasoning', text: 'private' }),
    ]

    expect(record(messages)).toBeUndefined()
  })

  it('leaves reasoning out of a recorded tool step', () => {
    const messages: Message[] = [
      assistant({ type: 'reasoning', text: 'private' }, call('read-1', 'read')),
      result('read-1', 'file body'),
    ]

    expect(record(messages)).toBe('[Tool call] read({})\n[Tool result] file body')
  })

  it('records each tool call of one message with its own result, in call order', () => {
    const messages: Message[] = [
      assistant(call('a', 'read', '{"path":"a.ts"}'), call('b', 'grep', '{"pattern":"x"}')),
      result('b', 'grep output'),
      result('a', 'read output'),
    ]

    expect(record(messages)).toBe([
      '[Tool call] read({"path":"a.ts"})',
      '[Tool result] read output',
      '[Tool call] grep({"pattern":"x"})',
      '[Tool result] grep output',
    ].join('\n'))
  })

  it('leaves a failed tool call out with its result', () => {
    const messages: Message[] = [
      assistant(text('editing'), call('bad', 'edit', '{"path":"a.ts"}'), call('good', 'read')),
      result('bad', 'old_string not found', true),
      result('good', 'file body'),
      assistant(call('only', 'edit')),
      result('only', 'stale version', true),
    ]

    // The second assistant message carried nothing but its failed call.
    expect(record(messages)).toBe('[Assistant] editing\n[Tool call] read({})\n[Tool result] file body')
  })

  it('records a failed tool call with its result marked as an error when asked to', () => {
    const messages: Message[] = [
      assistant(text('editing'), call('bad', 'edit', '{"path":"a.ts"}'), call('good', 'read')),
      result('bad', 'old_string not found', true),
      result('good', 'file body'),
    ]

    expect(recentMessages(messages, UNLIMITED, price, fileText, true)).toBe([
      '[Assistant] editing',
      '[Tool call] edit({"path":"a.ts"})',
      '[Tool error] old_string not found',
      '[Tool call] read({})',
      '[Tool result] file body',
    ].join('\n'))
  })

  it('records a successful call whose id a later step reuses for a failed call', () => {
    const messages: Message[] = [
      assistant(call('call_0', 'read')),
      result('call_0', 'file body'),
      assistant(call('call_0', 'edit')),
      result('call_0', 'old_string not found', true),
      assistant(call('call_0', 'grep')),
      result('call_0', 'grep output'),
    ]

    expect(record(messages)).toBe([
      '[Tool call] read({})\n[Tool result] file body',
      '[Tool call] grep({})\n[Tool result] grep output',
    ].join('\n\n'))
  })

  it('records a successful result that reports a failing command', () => {
    const messages: Message[] = [
      assistant(call('test', 'bash', '{"command":"pnpm test"}')),
      result('test', 'FAIL parser.spec.ts\n[exit code: 1]'),
    ]

    expect(record(messages)).toBe(
      '[Tool call] bash({"command":"pnpm test"})\n[Tool result] FAIL parser.spec.ts\n[exit code: 1]',
    )
  })

  it('records a call alone when the span holds no result for it, and an empty result as its label', () => {
    const messages: Message[] = [
      assistant(call('pending', 'bash'), call('silent', 'bash')),
      result('silent', '  '),
    ]

    expect(record(messages)).toBe('[Tool call] bash({})\n[Tool call] bash({})\n[Tool result]')
  })

  it('leaves out a result whose call is not in the span', () => {
    expect(record([result('earlier', 'orphan'), user(text('next'))])).toBe('[User] next')
  })

  it('keeps whole newest messages and stops at the first one that does not fit', () => {
    const messages: Message[] = [
      user(text('ok')),
      assistant(text('a'.repeat(40))),
      user(text('newest')),
    ]
    const newest = '[User] newest'
    const middle = `[Assistant] ${'a'.repeat(40)}`

    // The oldest message would fit the remaining budget, but recording stops at the first miss.
    expect(recentMessages(messages, newest.length + 10, price, fileText)).toBe(newest)
    expect(recentMessages(messages, newest.length + middle.length, price, fileText)).toBe(`${middle}\n\n${newest}`)
  })

  it('takes or leaves an assistant message together with the results of its tool calls', () => {
    const messages: Message[] = [
      user(text('go')),
      assistant(text('checking'), call('a', 'read')),
      result('a', 'file body'),
      user(text('newest')),
    ]
    const newest = '[User] newest'
    const step = '[Assistant] checking\n[Tool call] read({})\n[Tool result] file body'

    // One token short of the whole step records neither its text nor its result.
    expect(recentMessages(messages, newest.length + step.length - 1, price, fileText)).toBe(newest)
    expect(recentMessages(messages, newest.length + step.length, price, fileText)).toBe(`${step}\n\n${newest}`)
  })

  it('admits a message that exactly spends the budget and none below it', () => {
    const messages = [user(text('exact'))]
    const cost = '[User] exact'.length

    expect(recentMessages(messages, cost, price, fileText)).toBe('[User] exact')
    expect(recentMessages(messages, cost - 1, price, fileText)).toBeUndefined()
    expect(recentMessages(messages, 0, price, fileText)).toBeUndefined()
  })

  it('prices each message as the labelled text it records, a tool step as one message', () => {
    const message = user(text('see'), { type: 'file', attachment: { attachmentId: brandString<AttachmentId>(`sha256:${'c'.repeat(64)}`), name: 'a.txt', bytes: 1 } })
    const step = assistant(call('a', 'read'))
    const priced: Message[] = []

    recentMessages([message, step, result('a', 'file body')], UNLIMITED, (candidate) => {
      priced.push(candidate)
      return 1
    }, fileText)

    expect(priced).toEqual([
      { ...step, content: [{ type: 'text', text: '[Tool call] read({})\n[Tool result] file body' }] },
      { ...message, content: [{ type: 'text', text: '[User] see\n<file a.txt>' }] },
    ])
  })
})
