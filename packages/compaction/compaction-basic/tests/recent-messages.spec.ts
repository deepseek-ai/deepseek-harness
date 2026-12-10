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

/** Prices a quoted entry at its character count, so budgets in these tests are exact. */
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

describe('recent dialogue quoted in a checkpoint', () => {
  it('quotes user input and assistant text in conversation order, separated by blank lines', () => {
    const callId = brandString<ToolCallId>('call')
    const messages: Message[] = [
      createSystemMessage('SYSTEM HEAD'),
      user(text('first question')),
      assistant(text('reading the file'), { type: 'tool-call', id: callId, name: 'read', arguments: '{}' }),
      createToolResultMessage({ callId, content: [text('file body')], isError: false }),
      createUserMessage({
        content: [text('earlier checkpoint')],
        source: compactCheckpointSource(brandString<CompactionId>('earlier')),
      }),
      assistant(text('first answer'), text('second paragraph')),
      user(text('second question')),
    ]

    expect(recentMessages(messages, UNLIMITED, price, fileText)).toBe([
      '[User] first question',
      '[Assistant] reading the file',
      '[Assistant] first answer\nsecond paragraph',
      '[User] second question',
    ].join('\n\n'))
  })

  it.each([
    'user', 'user-question-reply', 'im', 'agent-message', 'team-message', 'goal', 'schedule', 'webhook',
  ])('quotes a user-role message from the %s source', (kind) => {
    expect(recentMessages([sourced(kind, 'input')], UNLIMITED, price, fileText)).toBe('[User] input')
  })

  it.each(['agent-instructions', 'runtime-context', 'tool-skill', 'action-cards'])(
    'leaves a user-role message from the %s source out',
    (kind) => {
      expect(recentMessages([sourced(kind, 'injected context')], UNLIMITED, price, fileText)).toBeUndefined()
    },
  )

  it('renders an image by its name and a file by its request handle text', () => {
    const image: Extract<ContentBlock, { type: 'image' }>['attachment'] = {
      attachmentId: brandString<AttachmentId>(`sha256:${'a'.repeat(64)}`), mediaType: 'image/png', bytes: 1, width: 1, height: 1,
    }
    const message = user(
      text('compare these'),
      { type: 'image', attachment: { ...image, name: 'before.png' } },
      { type: 'image', attachment: image },
      { type: 'file', attachment: { attachmentId: brandString<AttachmentId>(`sha256:${'b'.repeat(64)}`), name: 'notes.md', bytes: 12 } },
      { type: 'reasoning', text: 'not dialogue text' },
    )

    expect(recentMessages([message], UNLIMITED, price, fileText)).toBe(
      '[User] compare these\n[image: before.png]\n[image]\n<file notes.md>',
    )
  })

  it('leaves out messages that carry no dialogue text', () => {
    const callId = brandString<ToolCallId>('call')
    const messages: Message[] = [
      user(text('   ')),
      assistant({ type: 'reasoning', text: 'private' }, { type: 'tool-call', id: callId, name: 'read', arguments: '{}' }),
      createToolResultMessage({ callId, content: [text('file body')], isError: false }),
    ]

    expect(recentMessages(messages, UNLIMITED, price, fileText)).toBeUndefined()
  })

  it('keeps whole newest messages and stops at the first one that does not fit', () => {
    const messages: Message[] = [
      user(text('ok')),
      assistant(text('a'.repeat(40))),
      user(text('newest')),
    ]
    const newest = '[User] newest'
    const middle = `[Assistant] ${'a'.repeat(40)}`

    // The oldest message would fit the remaining budget, but quoting stops at the first miss.
    expect(recentMessages(messages, newest.length + 10, price, fileText)).toBe(newest)
    expect(recentMessages(messages, newest.length + middle.length, price, fileText)).toBe(`${middle}\n\n${newest}`)
  })

  it('admits a message that exactly spends the budget and none below it', () => {
    const messages = [user(text('exact'))]
    const cost = '[User] exact'.length

    expect(recentMessages(messages, cost, price, fileText)).toBe('[User] exact')
    expect(recentMessages(messages, cost - 1, price, fileText)).toBeUndefined()
    expect(recentMessages(messages, 0, price, fileText)).toBeUndefined()
  })

  it('prices each message as the labelled text it quotes', () => {
    const message = user(text('see'), { type: 'file', attachment: { attachmentId: brandString<AttachmentId>(`sha256:${'c'.repeat(64)}`), name: 'a.txt', bytes: 1 } })
    const priced: Message[] = []

    recentMessages([message], UNLIMITED, (candidate) => {
      priced.push(candidate)
      return 1
    }, fileText)

    expect(priced).toEqual([{ ...message, content: [{ type: 'text', text: '[User] see\n<file a.txt>' }] }])
  })
})
