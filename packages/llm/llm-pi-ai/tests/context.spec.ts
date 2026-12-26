import { describe, expect, it, vi } from 'vitest'
import type { AttachmentId, ImageVariantId } from '@deepseek-ai/dsh-attachment/types'
import type {
  AttachmentStore,
  ImageAttachmentRef,
  ImageRequestTarget,
  RequestImageAttachment,
} from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createDeveloperMessage, type ToolCallId, createAssistantMessage, createMessage, createToolResultMessage, createUserMessage, offloadedImageText } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, GenerateOptions, Message, RequestUserInput } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import { toPiContext } from '../src/context.ts'
import type { PiImageRequestContext } from '../src/context.ts'
import { toPiAssistant } from '../src/replay.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'test': { kind: 'test' } & ContextFormed
  }
}

const ref: ImageAttachmentRef = {
  attachmentId: brandString<AttachmentId>(`sha256:${'a'.repeat(64)}`),
  mediaType: 'image/png',
  bytes: 1,
  width: 1,
  height: 1,
}

function requestImage(value: ImageAttachmentRef, data: Uint8Array): RequestImageAttachment {
  return {
    variantId: brandString<ImageVariantId>(`sha256:${'b'.repeat(64)}`),
    attachment: value,
    data,
    mediaType: value.mediaType,
    bytes: data.byteLength,
    width: value.width,
    height: value.height,
    depth: 'uchar',
    space: 'srgb',
    hasAlpha: value.mediaType === 'image/png',
  }
}

function projectionStore(
  readImageRequest: (
    value: ImageAttachmentRef,
    target: ImageRequestTarget,
    signal?: AbortSignal,
  ) => Promise<RequestImageAttachment> = vi.fn((value: ImageAttachmentRef) => (
    Promise.resolve(requestImage(value, Uint8Array.of(1)))
  )),
): AttachmentStore {
  return { readImageRequest, imageHostPath: () => undefined } as unknown as AttachmentStore
}

const attachments = projectionStore()

function imageContext(
  store: AttachmentStore,
  overrides: Partial<Omit<PiImageRequestContext, 'attachments'>> = {},
): PiImageRequestContext {
  return { attachments: store, resolveImageAccess: () => undefined, ...overrides }
}

function request(messages: GenerateOptions['messages']): GenerateOptions {
  return {
    provider: 'openai',
    model: 'gpt-4.1',
    messages,
  }
}

function user(content: ContentBlock[]): Message {
  return createUserMessage({ content, source: { kind: 'test' } })
}

function history(role: 'system' | 'assistant', content: ContentBlock[]): Message {
  return role === 'system'
    ? createMessage({ role, content, source: { kind: 'system-prompt' } })
    : createMessage({ role, content, source: { kind: 'model', provider: 'openai', model: 'gpt-4.1' } })
}

describe('pi-ai request context conversion', () => {
  it.each(['user', 'system', 'assistant', 'tool'] as const)('rejects tool-change blocks in %s history', (role) => {
    for (const type of ['tool-addition', 'tool-removal'] as const) {
      const message = { id: 'invalid', role, source: { kind: 'test' }, content: [{ type, toolName: 'search' }] } as unknown as Message
      expect(() => toPiContext(request([message]))).toThrow(expect.objectContaining({ code: 'UNSUPPORTED_CONTENT' }))
    }
  })

  it('preserves the exact context for request-only input after durable tool history', async () => {
    const prefix = [
      history('assistant', [{ type: 'tool-call', id: brandString<ToolCallId>('lookup'), name: 'lookup', arguments: '{}' }]),
      createToolResultMessage({ callId: brandString<ToolCallId>('lookup'), content: [{ type: 'text', text: 'result' }], isError: false }),
    ]
    const input: RequestUserInput = { role: 'user', content: [{ type: 'text', text: 'review or summarize this input' }] }
    const durable = createUserMessage({ content: input.content, source: { kind: 'test' } })
    expect(toPiContext(request([...prefix, input]))).toEqual(toPiContext(request([...prefix, durable])))
    const withImage: RequestUserInput = { role: 'user', content: [
      { type: 'text', text: 'before' }, { type: 'image', attachment: ref }, { type: 'text', text: 'after' },
    ] }
    const durableImage = createUserMessage({ content: withImage.content, source: { kind: 'test' } })
    expect(await toPiContext(request([...prefix, withImage]), imageContext(attachments)))
      .toEqual(await toPiContext(request([...prefix, durableImage]), imageContext(attachments)))
    expect(withImage).not.toHaveProperty('id')
    expect(withImage).not.toHaveProperty('source')
  })

  it('omits absent and empty request-level optional fields', () => {
    const base = { provider: 'openai', model: 'gpt-4.1', messages: [] }
    expect(toPiContext(base)).toEqual({ messages: [] })
    expect(toPiContext({ ...base, tools: [] })).toEqual({ messages: [] })
  })

  it('preserves separate user and tool text blocks on both conversion paths', async () => {
    const callId = brandString<ToolCallId>('text-blocks')
    const content: ContentBlock[] = [{ type: 'text', text: 'first ' }, { type: 'text', text: 'second' }]
    const options = request([user(content), createToolResultMessage({ callId, content, isError: false })])
    const expected = [
      { role: 'user', content, timestamp: 0 },
      { role: 'toolResult', content, toolCallId: callId, toolName: 'unknown', isError: false, timestamp: 0 },
    ]
    expect(toPiContext(options).messages).toEqual(expected)
    expect((await toPiContext(options, imageContext(attachments))).messages).toEqual(expected)
  })

  it('converts complete text-only history and rejects tool images without storage', () => {
    const callId = brandString<ToolCallId>('call-1')
    expect(toPiContext(request([
      history('system', [{ type: 'text', text: 'history system' }]),
      history('assistant', [{ type: 'tool-call', id: callId, name: 'lookup', arguments: '{}' }]),
      user([{ type: 'text', text: 'after tool' }]),
      createToolResultMessage({ callId, content: [{ type: 'text', text: '' }], isError: false }),
    ]))).toMatchObject({
      systemPrompt: 'history system',
      messages: [
        { role: 'assistant' },
        { role: 'user', content: [{ type: 'text', text: 'after tool' }] },
        {
          role: 'toolResult',
          toolCallId: 'call-1',
          toolName: 'lookup',
          content: [{ type: 'text', text: '(no output)' }],
          isError: false,
        },
      ],
    })

    expect(() => toPiContext(request([
      createToolResultMessage({ callId, content: [{ type: 'image', attachment: ref }], isError: false }),
    ]))).toThrow(/durable attachment service/)
  })

  it('resolves user and tool-result images while preserving explicit fallbacks', async () => {
    const callId = brandString<ToolCallId>('missing-call')
    const knownCallId = brandString<ToolCallId>('known-call')
    const context = await toPiContext(request([
      user([{ type: 'text', text: '' }]),
      history('assistant', [
        { type: 'text', text: 'calling' },
        { type: 'tool-call', id: knownCallId, name: 'lookup', arguments: '{}' },
      ]),
      user([
        { type: 'image', attachment: ref },
        { type: 'text', text: 'caption' },
        { type: 'reasoning', text: 'ignored' },
      ]),
      createToolResultMessage({ callId: knownCallId, content: [{ type: 'text', text: '' }], isError: false }),
      createToolResultMessage({
        callId,
        content: [{ type: 'image', attachment: ref }],
        isError: true,
      }),
    ]), imageContext(attachments))

    expect(context.messages).toEqual([
      { role: 'user', content: [], timestamp: 0 },
      expect.objectContaining({ role: 'assistant' }),
      {
        role: 'user',
        content: [
          { type: 'text', text: expect.stringContaining(`Image ${ref.attachmentId}`) as string },
          { type: 'image', data: 'AQ==', mimeType: 'image/png' },
          { type: 'text', text: 'caption' },
        ],
        timestamp: 0,
      },
      {
        role: 'toolResult',
        toolCallId: 'known-call',
        toolName: 'lookup',
        content: [{ type: 'text', text: '(no output)' }],
        isError: false,
        timestamp: 0,
      },
      {
        role: 'toolResult',
        toolCallId: 'missing-call',
        toolName: 'unknown',
        content: [
          { type: 'text', text: expect.stringContaining(`Image ${ref.attachmentId}`) as string },
          { type: 'image', data: 'AQ==', mimeType: 'image/png' },
        ],
        isError: true,
        timestamp: 0,
      },
    ])
  })

  it('uses the shared normalized-path description for retained images', async () => {
    const named = { ...ref, name: 'chart.png', width: 2048, height: 1024 }
    const store = projectionStore(value => Promise.resolve({
      ...requestImage(value, Uint8Array.of(1)),
      width: 1130,
      height: 565,
    }))
    const context = await toPiContext(request([user([{ type: 'image', attachment: named }])]), imageContext(store, {
      resolveImageAccess: () => ({ readonlyPath: '/tmp/dsh/objects/aa/object' }),
    }))
    expect(context.messages[0]).toMatchObject({
      role: 'user',
      content: [
        { type: 'text', text: expect.stringContaining('Image "chart.png"') as string },
        { type: 'image' },
      ],
    })
    expect(JSON.stringify(context.messages[0])).toContain('/tmp/dsh/objects/aa/object')
    expect(JSON.stringify(context.messages[0])).toContain('request preview 1130x565px')
  })

  it('treats a tool message without isError as a successful result', () => {
    const callId = brandString<ToolCallId>('default-success')
    const message = createMessage({
      role: 'tool',
      source: { kind: 'tool', callId },
      toolCallId: callId,
      content: [{ type: 'text', text: 'result' }],
    })
    expect(toPiContext(request([message])).messages).toEqual([{
      role: 'toolResult', toolCallId: callId, toolName: 'unknown',
      content: [{ type: 'text', text: 'result' }], isError: false, timestamp: 0,
    }])
  })

  it('converts tool text and images on the image path', async () => {
    const callId = brandString<ToolCallId>('nested-call')
    const context = await toPiContext(request([createToolResultMessage({
      callId,
      content: [
        { type: 'text', text: 'nested text' },
        { type: 'image', attachment: ref },
      ],
      isError: false,
    })]), imageContext(attachments))

    expect(context.messages).toEqual([{
      role: 'toolResult',
      toolCallId: 'nested-call',
      toolName: 'unknown',
      content: [
        { type: 'text', text: 'nested text' },
        { type: 'text', text: expect.stringContaining(`Image ${ref.attachmentId}`) as string },
        { type: 'image', data: 'AQ==', mimeType: 'image/png' },
      ],
      isError: false,
      timestamp: 0,
    }])
  })

  it('preserves tool text blocks and ignores other block types without storage', () => {
    const callId = brandString<ToolCallId>('nested-text')
    expect(toPiContext(request([
      createToolResultMessage({
        callId,
        content: [
          { type: 'chart', data: 'ignored' } as unknown as ContentBlock,
          { type: 'text', text: 'nested' },
        ],
        isError: false,
      }),
    ]))).toMatchObject({
      messages: [{
        role: 'toolResult',
        content: [{ type: 'text', text: 'nested' }],
      }],
    })
  })

  it('projects surface-offloaded occurrences to placeholders and prepares only retained ones', async () => {
    const readImageRequest = vi.fn((value: ImageAttachmentRef) => (
      Promise.resolve(requestImage(value, Uint8Array.of(1, 2, 3)))
    ))
    const store = projectionStore(readImageRequest)
    const sized: ImageAttachmentRef = { ...ref, bytes: 3 }
    const callId = brandString<ToolCallId>('shot-call')
    // The tool-result occurrence is offloaded on the surface; the two retained 3-byte images cost
    // 4 base64 characters each and fit the 8-byte bound exactly.
    const context = await toPiContext(request([
      createToolResultMessage({
        callId,
        content: [{ type: 'image', attachment: sized, offloaded: true }],
        isError: false,
      }),
      user([{ type: 'image', attachment: sized }, { type: 'text', text: 'newer' }]),
      user([{ type: 'image', attachment: sized }]),
    ]), imageContext(store, { maxRequestImageBytes: 8 }))

    expect(context.messages).toEqual([
      {
        role: 'toolResult',
        toolCallId: 'shot-call',
        toolName: 'unknown',
        content: [{ type: 'text', text: offloadedImageText(sized) }],
        isError: false,
        timestamp: 0,
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: expect.stringContaining(`Image ${sized.attachmentId}`) as string },
          { type: 'image', data: 'AQID', mimeType: 'image/png' },
          { type: 'text', text: 'newer' },
        ],
        timestamp: 0,
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: expect.stringContaining(`Image ${sized.attachmentId}`) as string },
          { type: 'image', data: 'AQID', mimeType: 'image/png' },
        ],
        timestamp: 0,
      },
    ])
    expect(readImageRequest).toHaveBeenCalledTimes(1)
  })
  it('starts distinct reads together and keeps repeated images in wire order', async () => {
    const second = { ...ref, attachmentId: brandString<AttachmentId>(`sha256:${'c'.repeat(64)}`) }
    const firstStarted = Promise.withResolvers<undefined>()
    const releaseFirst = Promise.withResolvers<undefined>()
    const read = vi.fn(async (attachment: ImageAttachmentRef) => {
      if (attachment.attachmentId === ref.attachmentId) {
        firstStarted.resolve(undefined)
        await releaseFirst.promise
      }
      return requestImage(attachment, Uint8Array.of(attachment.attachmentId === ref.attachmentId ? 1 : 2))
    })
    const pending = toPiContext(request([user([
      { type: 'image', attachment: { ...ref, name: 'first.png' } }, { type: 'image', attachment: second },
      { type: 'image', attachment: { ...ref, name: 'again.png' } },
    ])]), imageContext(projectionStore(read)))
    await firstStarted.promise
    const started = read.mock.calls.map(([attachment]) => attachment.attachmentId)
    releaseFirst.resolve(undefined)
    const context = await pending
    expect(started).toEqual([ref.attachmentId, second.attachmentId])
    expect(context.messages[0]).toMatchObject({ content: [
      { type: 'text', text: expect.stringContaining('first.png') as string }, { type: 'image', data: 'AQ==' },
      { type: 'text' }, { type: 'image', data: 'Ag==' },
      { type: 'text', text: expect.stringContaining('again.png') as string }, { type: 'image', data: 'AQ==' },
    ] })
  })

  it('does not prepare a surface-offloaded image', async () => {
    const old = { ...ref, attachmentId: brandString<AttachmentId>(`sha256:${'c'.repeat(64)}`), bytes: 3 }
    const recent = { ...ref, attachmentId: brandString<AttachmentId>(`sha256:${'d'.repeat(64)}`), bytes: 3 }
    const readImageRequest = vi.fn((value: ImageAttachmentRef) => {
      if (value.attachmentId === old.attachmentId) throw new Error('old image must not be read')
      return Promise.resolve(requestImage(value, Uint8Array.of(1, 2, 3)))
    })

    const context = await toPiContext(request([user([
      { type: 'image', attachment: old, offloaded: true },
      { type: 'image', attachment: recent },
    ])]), imageContext(projectionStore(readImageRequest), { maxRequestImageBytes: 4 }))

    expect(context.messages[0]).toMatchObject({
      role: 'user',
      content: [
        { type: 'text', text: offloadedImageText(old) },
        { type: 'text', text: expect.stringContaining(String(recent.attachmentId)) as string },
        { type: 'image' },
      ],
    })
    expect(readImageRequest).toHaveBeenCalledTimes(1)
    expect(readImageRequest.mock.calls[0]?.[0]).toEqual(recent)
  })
  it('fails with the count to offload when exact encoded bytes exceed the bound', async () => {
    const sized: ImageAttachmentRef = { ...ref, bytes: 3 }
    const readImageRequest = vi.fn((value: ImageAttachmentRef) => Promise.resolve({
      ...requestImage(value, Uint8Array.of(1, 2, 3, 4)),
    }))

    await expect(toPiContext(request([
      user([{ type: 'image', attachment: sized }]),
    ]), imageContext(projectionStore(readImageRequest), { maxRequestImageBytes: 4 })))
      .rejects.toMatchObject({ code: 'IMAGE_OFFLOAD_REQUIRED', failure: { offloadImages: 1 } })
    expect(readImageRequest).toHaveBeenCalledTimes(1)
  })

  it('fails with the count to offload when retained occurrences exceed the image-count bound', async () => {
    const sized: ImageAttachmentRef = { ...ref, bytes: 3 }
    const images = (count: number, offloaded = 0): Message[] => Array.from({ length: count }, (_, index) => (
      user([{ type: 'image', attachment: sized, ...index < offloaded ? { offloaded: true } : {} }])
    ))

    await expect(toPiContext(request(images(5)), imageContext(attachments, { maxRequestImages: 3 })))
      .rejects.toMatchObject({ code: 'IMAGE_OFFLOAD_REQUIRED', failure: { offloadImages: 2 } })
    await expect(toPiContext(request(images(5)), imageContext(attachments, { maxRequestImages: 4, imageOffloadCountQuantum: 3 })))
      .rejects.toMatchObject({ code: 'IMAGE_OFFLOAD_REQUIRED', failure: { offloadImages: 3 } })
    const fitted = await toPiContext(request(images(5, 2)), imageContext(attachments, { maxRequestImages: 3 }))
    expect(JSON.stringify(fitted.messages).match(/"type":"image"/g)).toHaveLength(3)
  })

  it('renders an offloaded occurrence with independently resolved access', async () => {
    const sized: ImageAttachmentRef = { ...ref, bytes: 3 }
    const access = { readonlyPath: '/tmp/dsh-normalized-image' }
    const readImageRequest = vi.fn()

    const context = await toPiContext(request([
      user([{ type: 'image', attachment: sized, offloaded: true }]),
    ]), imageContext(projectionStore(readImageRequest), {
      maxRequestImageBytes: 4,
      resolveImageAccess: () => access,
    }))

    expect(context.messages).toEqual([{
      role: 'user',
      content: [{ type: 'text', text: offloadedImageText(sized, access) }],
      timestamp: 0,
    }])
    expect(readImageRequest).not.toHaveBeenCalled()
  })
  it('keeps every image at exactly the payload bound and rejects a single image that cannot fit', async () => {
    const sized: ImageAttachmentRef = { ...ref, bytes: 3 }
    const exact = await toPiContext(request([
      user([{ type: 'image', attachment: sized }]),
      user([{ type: 'image', attachment: sized }]),
    ]), imageContext(attachments, { maxRequestImageBytes: 8 }))
    expect(exact.messages).toEqual([
      {
        role: 'user',
        content: [expect.objectContaining({ type: 'text' }), expect.objectContaining({ type: 'image' })],
        timestamp: 0,
      },
      {
        role: 'user',
        content: [expect.objectContaining({ type: 'text' }), expect.objectContaining({ type: 'image' })],
        timestamp: 0,
      },
    ])

    const readImageRequest = vi.fn((value: ImageAttachmentRef) => (
      Promise.resolve(requestImage(value, new Uint8Array(300)))
    ))
    const store = projectionStore(readImageRequest)
    await expect(toPiContext(request([
      user([{ type: 'image', attachment: { ...ref, bytes: 300 } }]),
    ]), imageContext(store, { maxRequestImageBytes: 8 })))
      .rejects.toMatchObject({ code: 'IMAGE_OFFLOAD_REQUIRED', failure: { offloadImages: 1 } })
  })
  it('projects repeated image-block occurrences by their own surface mark', async () => {
    const sized: ImageAttachmentRef = { ...ref, bytes: 3 }
    const shared: ContentBlock = { type: 'image', attachment: sized }
    const readImageRequest = vi.fn((value: ImageAttachmentRef) => (
      Promise.resolve(requestImage(value, Uint8Array.of(1, 2, 3)))
    ))
    const store = projectionStore(readImageRequest)
    const aliased = await toPiContext(
      request([user([{ ...shared, offloaded: true }, shared])]),
      imageContext(store, { maxRequestImageBytes: 4 }),
    )
    const replayed = await toPiContext(request([user([
      { type: 'image', attachment: { ...sized }, offloaded: true },
      { type: 'image', attachment: { ...sized } },
    ])]), imageContext(store, { maxRequestImageBytes: 4 }))

    const expected = [{
      role: 'user',
      content: [
        { type: 'text', text: offloadedImageText(sized) },
        { type: 'text', text: expect.stringContaining(`Image ${sized.attachmentId}`) as string },
        { type: 'image', data: 'AQID', mimeType: 'image/png' },
      ],
      timestamp: 0,
    }]
    expect(aliased.messages).toEqual(expected)
    expect(replayed.messages).toEqual(expected)
    expect(readImageRequest).toHaveBeenCalledTimes(2)
  })
  it('keeps empty text-only users while separating result-only messages', () => {
    const callId = brandString<ToolCallId>('unknown-call')
    expect(toPiContext(request([
      user([]),
      history('assistant', [
        { type: 'text', text: 'answer' },
        { type: 'tool-call', id: brandString<ToolCallId>('other-call'), name: 'lookup', arguments: '{}' },
      ]),
      createToolResultMessage({ callId, content: [{ type: 'text', text: 'result' }], isError: false }),
    ]))).toMatchObject({
      messages: [
        { role: 'user', content: [] },
        { role: 'assistant' },
        { role: 'toolResult', toolName: 'unknown' },
      ],
    })
  })

  it('handles in-history system and assistant messages explicitly on the image path', async () => {
    for (const role of ['system', 'assistant'] as const) {
      const readImageRequest = vi.fn()
      const store = projectionStore(readImageRequest)
      await expect(toPiContext(request([
        history(role, [{ type: 'image', attachment: ref }]),
      ]), imageContext(store, { maxRequestImageBytes: 1 }))).rejects.toMatchObject({ code: 'UNSUPPORTED_CONTENT' })
      expect(readImageRequest).not.toHaveBeenCalled()
    }

    await expect(toPiContext(request([
      history('system', [{ type: 'text', text: 'history system' }]),
      history('assistant', [{ type: 'text', text: 'answer' }]),
      user([{ type: 'text', text: 'plain' }]),
    ]), imageContext(attachments))).resolves.toMatchObject({
      systemPrompt: 'history system',
      messages: [
        { role: 'assistant' },
        { role: 'user', content: [{ type: 'text', text: 'plain' }] },
      ],
    })

    expect(() => toPiAssistant(
      createAssistantMessage({
        content: [{ type: 'image', attachment: ref }],
        source: { provider: 'openai', model: 'gpt-4.1' },
      }),
    )).toThrow(/assistant image output/)
  })

})

describe('pi-ai system prompt source', () => {
  const base = { provider: 'openai', model: 'gpt-4.1' }
  const leading = history('system', [{ type: 'text', text: 'lead ' }, { type: 'text', text: 'rule' }])
  const question = user([{ type: 'text', text: 'hi' }])

  it.each<{ label: string; content: ContentBlock[] }>([
    { label: 'image-only', content: [{ type: 'image', attachment: ref }] },
    { label: 'text and image', content: [{ type: 'text', text: 'rule' }, { type: 'image', attachment: ref }] },
  ])('rejects a leading system $label on both conversion paths', async ({ content }) => {
    const options: GenerateOptions = { ...base, messages: [history('system', content), question] }
    const error = {
      code: 'UNSUPPORTED_CONTENT',
      message: 'pi-ai cannot represent an image in an in-history system message',
    }
    expect(() => toPiContext(options, undefined, undefined, true)).toThrow(error.message)
    const readImageRequest = vi.fn()
    await expect(toPiContext(options, imageContext(projectionStore(readImageRequest)))).rejects.toMatchObject(error)
    expect(readImageRequest).not.toHaveBeenCalled()
  })

  it('maps a leading system message to systemPrompt on both conversion paths', async () => {
    const options: GenerateOptions = { ...base, messages: [leading, question] }
    const expected = { systemPrompt: 'lead\n\nrule', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }], timestamp: 0 },
    ] }
    expect(toPiContext(options, undefined, undefined, true)).toEqual(expected)
    await expect(toPiContext(options, imageContext(attachments), undefined, true)).resolves.toEqual(expected)
    expect(toPiContext(options, undefined, undefined, true)).toEqual(toPiContext({ ...base, system: 'lead\n\nrule', messages: [question] }))
  })

  it.each([false, true])('pre-joins system blocks with blank lines with native support=%s on both paths', async (supported) => {
    const update = createMessage({
      role: 'system',
      content: [{ type: 'text', text: ' First source. ' }, { type: 'text', text: 'Second source.' }],
      source: { kind: 'system-prompt', sections: [
        { name: 'first', order: 0, state: 'active', contentIndex: 0 },
        { name: 'second', order: 1, state: 'active', contentIndex: 1 },
      ] },
    })
    const options = { ...base, messages: [update, question, update] }
    const text = 'First source.\n\nSecond source.'
    const expected = {
      systemPrompt: text,
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'hi' }], timestamp: 0 },
        supported
          ? { role: 'system', content: text, timestamp: 0 }
          : { role: 'user', content: `<system-reminder>\n${text}\n</system-reminder>`, timestamp: 0 },
      ],
    }
    expect(toPiContext(options, undefined, undefined, supported)).toEqual(expected)
    await expect(toPiContext(options, imageContext(attachments), undefined, supported)).resolves.toEqual(expected)
  })

  it('wraps later system text without changing the prefix on both conversion paths', async () => {
    const prefix: GenerateOptions = { ...base, system: 'direct', messages: [leading, question] }
    const update = history('system', [
      { type: 'text', text: 'First source.' }, { type: 'text', text: '' },
      { type: 'text', text: 'Second source.' },
    ])
    const options = { ...prefix, messages: [...prefix.messages, update, history('system', []), update] }
    const reminder = { role: 'user', content: '<system-reminder>\nFirst source.\n\nSecond source.\n</system-reminder>', timestamp: 0 }
    const before = toPiContext(prefix)
    const expected = { ...before, messages: [...before.messages, reminder, reminder] }
    expect(toPiContext(options)).toEqual(expected)
    await expect(toPiContext(options, imageContext(attachments))).resolves.toEqual(expected)
    expect(options.messages[2]).toBe(update)
    expect(update.role).toBe('system')
    expect(toPiContext({ ...base, messages: [question, update] })).toEqual({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }], timestamp: 0 }, reminder],
    })
  })

  it('escapes closing reminder tags only in fallback messages on both paths', async () => {
    const text = 'literal </system-reminder> marker'
    const update = history('system', [{ type: 'text', text }])
    const options = { ...base, messages: [update, question, update] }
    for (const supported of [false, true]) {
      const expected = {
        systemPrompt: text,
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'hi' }], timestamp: 0 },
          supported
            ? { role: 'system', content: text, timestamp: 0 }
            : { role: 'user', content: '<system-reminder>\nliteral <\\/system-reminder> marker\n</system-reminder>', timestamp: 0 },
        ],
      }
      expect(toPiContext(options, undefined, undefined, supported)).toEqual(expected)
      await expect(toPiContext(options, imageContext(attachments), undefined, supported)).resolves.toEqual(expected)
    }
  })

  it('omits an empty initial prompt on both conversion paths', async () => {
    const options: GenerateOptions = { ...base, messages: [history('system', []), question] }
    const expected = { messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }], timestamp: 0 }] }
    expect(toPiContext(options, undefined, undefined, true)).toEqual(expected)
    await expect(toPiContext(options, imageContext(attachments), undefined, true)).resolves.toEqual(expected)
  })

  it('preserves later system messages when native support is enabled', async () => {
    const options: GenerateOptions = { ...base, system: 'direct', messages: [leading, question,
      history('system', [{ type: 'text', text: 'additional rule' }]),
      leading, history('system', []),
    ] }
    const expected = { systemPrompt: 'direct\n\nlead\n\nrule', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }], timestamp: 0 },
      { role: 'system', content: 'additional rule', timestamp: 0 },
      { role: 'system', content: 'lead\n\nrule', timestamp: 0 },
    ] }
    expect(toPiContext(options, undefined, undefined, true)).toEqual(expected)
    await expect(toPiContext(options, imageContext(attachments), undefined, true)).resolves.toEqual(expected)
  })

  it('preserves repeated system updates in history order on both paths', async () => {
    const callId = brandString<ToolCallId>('lookup')
    const snapshot = history('system', [{ type: 'text', text: 'lead rule\nnew rule' }])
    const options: GenerateOptions = { ...base, system: 'direct', messages: [leading,
      snapshot, question,
      history('assistant', [{ type: 'tool-call', id: callId, name: 'lookup', arguments: '{}' }]),
      snapshot,
      createToolResultMessage({ callId, content: [{ type: 'text', text: 'found' }], isError: false }),
      snapshot,
    ] }
    const expected = { systemPrompt: 'direct\n\nlead\n\nrule\n\nlead rule\nnew rule', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }], timestamp: 0 },
      expect.objectContaining({ role: 'assistant' }),
      { role: 'system', content: 'lead rule\nnew rule', timestamp: 0 },
      expect.objectContaining({ role: 'toolResult', content: [{ type: 'text', text: 'found' }] }),
      { role: 'system', content: 'lead rule\nnew rule', timestamp: 0 },
    ] }
    expect(toPiContext(options, undefined, undefined, true)).toEqual(expected)
    await expect(toPiContext(options, imageContext(attachments), undefined, true)).resolves.toEqual(expected)
  })

  it('preserves prompt updates before the following user message', async () => {
    const options: GenerateOptions = { ...base, messages: [leading, question,
      history('assistant', [{ type: 'text', text: 'first answer' }]),
      history('system', [{ type: 'text', text: 'replacement' }]),
      user([{ type: 'text', text: 'next question' }]),
      history('assistant', [{ type: 'text', text: 'second answer' }]),
    ] }
    const expected = { systemPrompt: 'lead\n\nrule', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }], timestamp: 0 },
      expect.objectContaining({ role: 'assistant', content: [{ type: 'text', text: 'first answer' }] }),
      { role: 'system', content: 'replacement', timestamp: 0 },
      { role: 'user', content: [{ type: 'text', text: 'next question' }], timestamp: 0 },
      expect.objectContaining({ role: 'assistant', content: [{ type: 'text', text: 'second answer' }] }),
    ] }
    expect(toPiContext(options, undefined, undefined, true)).toEqual(expected)
    await expect(toPiContext(options, imageContext(attachments), undefined, true)).resolves.toEqual(expected)
  })

  it('skips empty system messages on both paths', async () => {
    const options: GenerateOptions = { ...base, messages: [
      history('system', []), leading, question,
      history('system', [{ type: 'text', text: '' }]),
      history('assistant', [{ type: 'text', text: 'answer' }]),
      history('system', []),
    ] }
    const expected = { systemPrompt: 'lead\n\nrule', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }], timestamp: 0 },
      expect.objectContaining({ role: 'assistant' }),
    ] }
    expect(toPiContext(options, undefined, undefined, true)).toEqual(expected)
    await expect(toPiContext(options, imageContext(attachments), undefined, true)).resolves.toEqual(expected)
  })

  it('keeps a later update distinct from an absent initial prompt', async () => {
    const options: GenerateOptions = { ...base, messages: [question, leading] }
    const expected = { messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }], timestamp: 0 },
      { role: 'system', content: 'lead\n\nrule', timestamp: 0 },
    ] }
    expect(toPiContext(options, undefined, undefined, true)).toEqual(expected)
    await expect(toPiContext(options, imageContext(attachments), undefined, true)).resolves.toEqual(expected)
  })

  it('rejects non-text system content on both conversion paths', async () => {
    const options: GenerateOptions = { ...base, messages: [history('system', [{ type: 'reasoning', text: 'hidden' }])] }
    expect(() => toPiContext(options, undefined, undefined, true)).toThrow('non-text system messages')
    await expect(toPiContext(options, imageContext(attachments), undefined, true)).rejects.toThrow('non-text system messages')
  })

  it('keeps developer text and tool changes together at their recorded position', async () => {
    const lookup = { name: 'lookup', description: 'initial', parameters: { type: 'object' } }
    const search = { name: 'search', description: 'later', parameters: { type: 'object' }, deferLoading: true }
    const update = createDeveloperMessage({ source: { kind: 'test' }, content: [
      { type: 'text', text: ' first ' }, { type: 'text', text: '' },
      { type: 'tool-removal', toolName: 'lookup' },
      { type: 'text', text: 'second' }, { type: 'tool-addition', toolName: 'search' },
    ] })
    const options: GenerateOptions = { ...base, tools: [lookup, search], messages: [leading, update, question] }
    const expected = { systemPrompt: 'lead\n\nrule', tools: [lookup], messages: [
      { role: 'system', content: 'first\n\nsecond', timestamp: 0,
        toolsAdded: [{ name: 'search', description: 'later', parameters: { type: 'object' } }], toolsRemoved: [{ name: 'lookup' }] },
      { role: 'user', content: [{ type: 'text', text: 'hi' }], timestamp: 0 },
    ] }
    expect(toPiContext(options, undefined, undefined, true)).toEqual(expected)
    await expect(toPiContext(options, imageContext(attachments), undefined, true)).resolves.toEqual(expected)
  })

  it('accepts text-only developer updates and ignores empty developer events', async () => {
    const options: GenerateOptions = { ...base, messages: [question,
      createDeveloperMessage({ source: { kind: 'test' }, content: [{ type: 'text', text: '' }, { type: 'text', text: ' ' }] }),
      createDeveloperMessage({ source: { kind: 'test' }, content: [{ type: 'text', text: 'one' }, { type: 'text', text: 'two' }] }),
    ] }
    const expected = { messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }], timestamp: 0 },
      { role: 'system', content: 'one\n\ntwo', timestamp: 0 },
    ] }
    expect(toPiContext(options, undefined, undefined, true)).toEqual(expected)
    await expect(toPiContext(options, imageContext(attachments), undefined, true)).resolves.toEqual(expected)
  })

  it.each<{ content: ContentBlock[]; error: string }>([
    { content: [{ type: 'tool-addition', toolName: 'missing' }], error: 'undeclared tool "missing"' },
    { content: [{ type: 'reasoning', text: 'hidden' }], error: 'developer content reasoning' },
    { content: [{ type: 'image', attachment: ref }], error: 'image in an in-history developer message' },
  ])('rejects unsupported developer content on both paths: $error', async ({ content, error }) => {
    const options: GenerateOptions = { ...base, messages: [question, createDeveloperMessage({ source: { kind: 'test' }, content })] }
    expect(() => toPiContext(options, undefined, undefined, true)).toThrow(error)
    const read = vi.fn()
    await expect(toPiContext(options, imageContext(projectionStore(read)))).rejects.toThrow(error)
    expect(read).not.toHaveBeenCalled()
  })
})
