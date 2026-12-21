// @vitest-environment jsdom
import { contextMenuHook, responsiveHooks, themeHooks } from '@deepseek-ai/dsh-client-test-runtime'
/**
 * QueueDock rendering and operations: authoritative rows, inline editing,
 * collapse state, removal, QueueDock Steer, failure notices, and live retirement.
 */
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import type {
  SessionListState, SessionSnapshot, UseProjection,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type { InboxState } from '@deepseek-ai/dsh-agent/types'
import type { UserMessage } from '@deepseek-ai/dsh-llm/types'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  allowAllAccess, bindSnapshotSelector, conversationSnapshot, makeTranslate,
} from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import type { InputState } from '../src/client/contract/input.ts'
import { zh } from '../src/client/locales.ts'
import { QueueDock, queueDockEntry, type QueueDockInjected, type QueueDockProps } from '../src/client/queue/QueueDock.tsx'
import type { UserTextInput } from '../src/client/index.ts'
import { createUserTextFixture } from './user-text-component-fixture.client.tsx'

// Every session-scope fixture carries the resource hook the resources plugin merges into GlobalStandardProps.
const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined })) as GlobalStandardProps['useResource']

afterEach(cleanup)


const SID = 's1' as SessionId
const iid = (id: string): MessageId => id as MessageId

function row(id: string, text: string | null, preview = text ?? '[image]'): UserMessage {
  return {
    id: iid(id), role: 'user', source: { kind: 'user' },
    content: text === null
      ? [
        ...(preview === '[image]' ? [] : [{ type: 'text' as const, text: preview.replace(/ \[image\]$/u, '') }]),
        { type: 'image', data: 'x' } as never,
      ]
      : [{ type: 'text', text }],
  }
}

interface TestSnapshot extends SessionSnapshot {
  readonly testInbox: InboxState
}

function snapshotWith(queue: UserMessage[], nextStep: UserMessage[] = []): TestSnapshot {
  return {
    sessionId: SID, running: true, removed: false, openState: 'open', openError: null,
    hasMore: false, loadingOlder: false, historyLoadStatus: 'idle', historyWasPartial: false, promptError: null, blank: false, subagent: null,
    pendingSubmissions: [],
    lastAgentError: null, promptAttempted: true, awaitingFirstTurn: false,
    testInbox: { 'next-turn': queue, 'next-step': nextStep },
  }
}

/** Minimal live source backing the Session and Inbox projection hooks. */
function liveSession(initial: TestSnapshot) {
  let snapshot = initial
  const listeners = new Set<() => void>()
  const useSession: SnapshotSelectorHook<SessionSnapshot> = selector =>
    useSyncExternalStore(
      (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      () => selector(snapshot),
    )
  const useProjection = ((
    key: string,
    selector: (value: InboxState | undefined) => unknown = value => value,
  ) => useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => selector(key === 'inbox' ? snapshot.testInbox : undefined),
  )) as UseProjection
  return {
    useSession,
    useProjection,
    push(next: TestSnapshot): void {
      snapshot = next
      for (const listener of [...listeners]) listener()
    },
  }
}

const INPUT_STATE: InputState = { draft: '', attachmentIds: [], draftRev: 0, phase: 'plain', occurrences: [], queue: [] }

const t: QueueDockProps['t'] = makeTranslate(zh, commonZh)
const usePanelInfo: GlobalStandardProps['usePanelInfo'] = selector => selector({ activePanelId: null })

function kitFor(snapshot: SessionSnapshot, injected: Partial<QueueDockInjected> = {}) {
  const renderText = createUserTextFixture()
  const renderFactorySlot: QueueDockProps['renderFactorySlot'] = (name, owner) => {
    if (name !== 'conversation.user.text') throw new Error(`Unexpected queue Factory: ${name}`)
    return renderText(owner as UserTextInput)
  }
  return {
    sessionId: SID,
    renderFactorySlot,
    t,
    usePanelInfo,
    useSessions: (() => { throw new Error('unused') }) as SnapshotSelectorHook<SessionListState>,
    useSessionRetainInfo: () => undefined,
    useResource,
    useSessionStatus: bindSnapshotSelector(
      createSnapshotStore<SessionStatusSnapshot>(new Map()),
    ),
    useWorkspaces: (() => { throw new Error('unused') }) as never,
    ...allowAllAccess,
    useContextMenu: contextMenuHook(),
    ...responsiveHooks(), ...themeHooks(),
    useProjection: (() => undefined) as never,
    useConversation: bindSnapshotSelector(createSnapshotStore(conversationSnapshot())),
    useChat: (() => { throw new Error('unused') }) as QueueDockProps['useChat'],
    useTrajectory: (() => { throw new Error('unused') }) as QueueDockProps['useTrajectory'],
    useInput: (() => { throw new Error('unused') }) as never,
    inputActions: { setDraft: () => {}, submit: () => {} } as never,
    session: snapshot,
    input: INPUT_STATE,
    updateQueue: vi.fn(() => Promise.resolve()),
    resumeQueue: vi.fn(() => Promise.resolve()),
    notify: vi.fn(),
    loadImage: vi.fn(() => Promise.resolve('blob:unused')),
    appendToDraft: vi.fn(() => true),
    ...injected,
  }
}

/** One queued row carrying a durable image reference (plus optional leading text). */
function imageRow(id: string, refId: string, text = ''): UserMessage {
  return {
    id: iid(id), role: 'user', source: { kind: 'user' },
    content: [
      ...text === '' ? [] : [{ type: 'text' as const, text }],
      {
        type: 'image',
        attachment: { attachmentId: refId, mediaType: 'image/png', bytes: 1, width: 1, height: 1 },
      } as never,
    ],
  }
}

describe('QueueDock', () => {
  it('keeps the same quote preview when a queued echo hands off to Host content', () => {
    const requestId = 'quote-handoff' as SessionSnapshot['pendingSubmissions'][number]['requestId']
    const content = [{ type: 'text' as const, text: '> @literal /review' }]
    const initial = { ...snapshotWith([]), pendingSubmissions: [{ requestId, placement: 'queued' as const,
      time: 1000, text: content[0]!.text, attachments: [] }] }
    const source = liveSession(initial)
    const view = render(<QueueDock {...kitFor(initial)} useSession={source.useSession} useProjection={source.useProjection} />)
    expect(view.container.querySelector('[data-quote-preview-text]')?.textContent).toBe('@literal /review')
    const queued: UserMessage = { ...row('accepted-quote', ''), content, source: { kind: 'user', rpcId: requestId } }
    act(() => { source.push(snapshotWith([queued])) })
    expect(view.container.querySelectorAll('[data-quote-preview]')).toHaveLength(1)
    expect(view.container.querySelector('[data-quote-preview-text]')?.textContent).toBe('@literal /review')
    expect(view.container.querySelector('[data-ref-chip]')).toBeNull()
  })

  it.each(['ABC', 'ACB', 'BAC', 'BCA', 'CAB', 'CBA'])(
    'keeps repeated queued submissions in Dock through acceptance and FIFO claims (%s)', (hostOrder) => {
      const pending: SessionSnapshot['pendingSubmissions'] = ['A', 'B', 'C'].map(id => ({
        requestId: id as never, placement: 'queued', time: 1_000,
        text: `input ${id}`, attachments: [],
      }))
      const initial = { ...snapshotWith([]), pendingSubmissions: pending }
      const source = liveSession(initial)
      const view = render(<QueueDock {...kitFor(initial)} useSession={source.useSession} useProjection={source.useProjection} />)
      fireEvent.click(view.getByRole('button', { name: /3 条排队消息/ }))
      const order = () => [...view.container.querySelectorAll('[data-queue-dock] li')]
        .map(element => pending.find(input => element.textContent?.includes(input.text))!.requestId)
      expect(order()).toEqual(['A', 'B', 'C'])
      const queued: UserMessage[] = []
      for (const id of hostOrder) {
        const submission = pending.find(input => input.requestId === id)!
        queued.push({ ...row(id, submission.text), source: { kind: 'user', rpcId: submission.requestId } })
        const remaining = pending.filter(input => !hostOrder.slice(0, queued.length).includes(input.requestId))
        act(() => { source.push({ ...snapshotWith([...queued]), pendingSubmissions: remaining }) })
        expect(order()).toEqual([...queued.map(item => item.id), ...remaining.map(input => input.requestId)])
      }
      for (let claimed = 1; claimed <= queued.length; claimed++) {
        act(() => { source.push(snapshotWith(queued.slice(claimed))) })
        expect(order()).toEqual(hostOrder.slice(claimed).split(''))
      }
      expect(view.container.querySelector('[data-queue-dock]')).toBeNull()
    },
  )

  it('renders null while the queue is empty', () => {
    const snap = snapshotWith([])
    const source = liveSession(snap)
    const { container } = render(<QueueDock {...kitFor(snap)} useSession={source.useSession} useProjection={source.useProjection} />)
    expect(container.innerHTML).toBe('')
  })

  it('renders a queued local echo in the dock and hands off by rpcId', () => {
    const pending = {
      ...snapshotWith([]),
      pendingSubmissions: [{
        requestId: 'req-local-queue' as never,
        placement: 'queued' as const,
        time: 1,
        text: '等待上传',
        attachments: [
          {
            type: 'image' as const,
            value: { previewUrl: 'blob:queue-preview', name: 'queue.png' },
          },
          {
            type: 'file' as const,
            value: {
              attachmentId: 'file-local' as never,
              name: 'notes.txt',
              bytes: 2447 * 1024 * 1024,
            },
          },
        ],
      }],
    }
    const source = liveSession(pending)
    const props = kitFor(pending)
    const view = render(<QueueDock {...props} useSession={source.useSession} useProjection={source.useProjection} />)
    expect(view.getByText('等待上传').closest('[data-submission-echo]')).not.toBeNull()
    expect(view.getByRole('img', { name: '排队消息图片' }).getAttribute('src')).toBe('blob:queue-preview')
    expect(view.getByLabelText('排队文件 notes.txt').textContent).toContain('2.4GB')
    expect(view.getByRole('status').textContent).toBe('发送中…')
    for (const name of ['编辑排队消息', '删除排队消息', '插话发送']) {
      const button = view.getByRole('button', { name }) as HTMLButtonElement
      expect(button.disabled).toBe(true)
      fireEvent.click(button)
    }
    expect(props.updateQueue).not.toHaveBeenCalled()
    expect(view.queryByRole('textbox')).toBeNull()

    act(() => {
      source.push({
        ...pending,
        testInbox: { 'next-turn': [{ ...row('accepted', '等待上传'), source: { kind: 'user', rpcId: 'req-local-queue' as never } }], 'next-step': [] },
      })
    })
    expect(view.getAllByText('等待上传')).toHaveLength(1)
    expect(view.container.querySelector('[data-submission-echo]')).toBeNull()
    expect(view.queryByRole('status')).toBeNull()
    for (const name of ['编辑排队消息', '删除排队消息', '插话发送']) {
      expect((view.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(false)
    }
    fireEvent.click(view.getByRole('button', { name: '编辑排队消息' }))
    expect((view.getByRole('textbox') as HTMLTextAreaElement).value).toBe('等待上传')
  })

  it('omits a local Chat submission while keeping other queued rows and queued echoes', () => {
    const local = { ...row('idle', '留在正文'), source: { kind: 'user' as const, rpcId: 'idle-request' as never } }
    const pending: TestSnapshot = {
      ...snapshotWith([local, row('older', '原有排队')]),
      pendingSubmissions: [{
        requestId: 'idle-request' as never, placement: 'transcript', time: 1, text: '留在正文', attachments: [],
      }],
    }
    const source = liveSession(pending)
    const view = render(<QueueDock {...kitFor(pending)} useSession={source.useSession} useProjection={source.useProjection} />)
    expect(view.queryByText('留在正文')).toBeNull()
    expect(view.getByText('原有排队')).toBeTruthy()
    expect((view.getByRole('button', { name: '编辑排队消息' }) as HTMLButtonElement).disabled).toBe(false)
    act(() => { source.push({ ...pending, pendingSubmissions: [...pending.pendingSubmissions, {
      requestId: 'queued-request' as never, placement: 'queued', time: 2, text: '新排队回显', attachments: [],
    }] }) })
    fireEvent.click(view.getByRole('button', { name: '2 条排队消息发送中…' }))
    expect(view.queryByText('留在正文')).toBeNull()
    expect(view.getByText('原有排队')).toBeTruthy()
    expect(view.getByText('新排队回显').closest('[data-submission-echo]')).not.toBeNull()
  })

  it('loads the durable thumbnail after replacing a local image echo', async () => {
    const pending: TestSnapshot = {
      ...snapshotWith([]),
      pendingSubmissions: [{
        requestId: 'req-image' as never, placement: 'queued', time: 1,
        text: 'queued image',
        attachments: [{
          type: 'image', value: { previewUrl: 'blob:local-preview', name: 'queue.png' },
        }],
      }],
    }
    const image = Promise.withResolvers<string>()
    const loadImage = vi.fn(() => image.promise)
    const source = liveSession(pending)
    const view = render(
      <QueueDock {...kitFor(pending, { loadImage })} useSession={source.useSession} useProjection={source.useProjection} />,
    )
    expect(view.getByRole('img', { name: '排队消息图片' }).getAttribute('src')).toBe('blob:local-preview')
    expect(loadImage).not.toHaveBeenCalled()

    act(() => {
      source.push({
        ...pending,
        testInbox: { 'next-turn': [{ ...imageRow('accepted-image', 'durable-image', 'queued image'), source: { kind: 'user', rpcId: 'req-image' as never } }], 'next-step': [] },
      })
    })
    expect(view.container.querySelector('[data-submission-echo]')).toBeNull()
    expect(view.getByText('queued image')).toBeTruthy()
    expect(view.getByRole('button', { name: '删除排队消息' })).toHaveProperty('disabled', false)
    expect(view.queryByRole('img', { name: '排队消息图片' })).toBeNull()
    expect(loadImage).toHaveBeenCalledOnce()

    await act(async () => { image.resolve('blob:durable-image'); await image.promise })
    const thumbnail = view.getByRole('img', { name: '排队消息图片' })
    expect(thumbnail.getAttribute('src')).toBe('blob:durable-image')
    expect(thumbnail.closest('li')?.hasAttribute('data-submission-echo')).toBe(false)
  })

  it('keeps sending status visible while a queue containing local submissions is collapsed', () => {
    const pending: TestSnapshot = {
      ...snapshotWith([row('accepted', '已排队')]),
      pendingSubmissions: [{
        requestId: 'req-waiting' as never, placement: 'queued', time: 1,
        text: '等待发送', attachments: [],
      }],
    }
    const source = liveSession(pending)
    const view = render(<QueueDock {...kitFor(pending)} useSession={source.useSession} useProjection={source.useProjection} />)
    expect(view.getByRole('status').textContent).toBe('发送中…')
    const header = view.getByRole('button', { name: /2 条排队消息\s*发送中…/ })
    expect(header.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(header)
    expect(view.getAllByRole('status')).toHaveLength(1)
    expect(view.getByRole('status').closest('[data-submission-echo]')).not.toBeNull()
    act(() => { source.push(snapshotWith([row('accepted', '已排队')])) })
    expect(view.queryByRole('status')).toBeNull()
  })

  it('leaves pending steering to the conversation flow', () => {
    const snap = snapshotWith([], [row('s-1', 'interrupt')])
    const source = liveSession(snap)
    const { container } = render(<QueueDock {...kitFor(snap)} useSession={source.useSession} useProjection={source.useProjection} />)
    expect(container.innerHTML).toBe('')
  })

  it('renders one row directly and defaults multiple rows to a collapsible count header', () => {
    const single = snapshotWith([row('i-1', 'one')])
    const source = liveSession(single)
    const view = render(<QueueDock {...kitFor(single)} useSession={source.useSession} useProjection={source.useProjection} />)
    expect(view.queryByRole('button', { name: '1 条排队消息' })).toBeNull()
    expect(view.getByText('one')).toBeTruthy()

    act(() => { source.push(snapshotWith([row('i-1', 'one'), row('i-2', 'two')])) })
    const header = view.getByRole('button', { name: '2 条排队消息' })
    expect(header.getAttribute('aria-expanded')).toBe('false')
    expect(document.getElementById(header.getAttribute('aria-controls')!)).toBeTruthy()
    // Collapsed exposes the count header only: the row actions are not rendered.
    expect(view.getAllByRole('button')).toEqual([header])
    expect(view.queryByText('one')).toBeNull()
    expect(view.queryByText('two')).toBeNull()

    fireEvent.click(header)
    expect(header.getAttribute('aria-expanded')).toBe('true')
    // Expanded renders one Edit/Remove/Steer group per row, plus the header.
    expect(view.getAllByRole('button')).toHaveLength(1 + 2 * 3)
    expect(view.getByText('one')).toBeTruthy()
    expect(view.getByText('two')).toBeTruthy()

    fireEvent.click(header)
    expect(header.getAttribute('aria-expanded')).toBe('false')
    expect(view.getAllByRole('button')).toEqual([header])
    expect(view.queryByText('one')).toBeNull()
  })

  it('keeps an active single-row editor visible when another item arrives', () => {
    const single = snapshotWith([row('i-edit', 'before')])
    const source = liveSession(single)
    const view = render(<QueueDock {...kitFor(single)} useSession={source.useSession} useProjection={source.useProjection} />)

    fireEvent.click(view.getByLabelText('编辑排队消息'))
    fireEvent.change(view.getByLabelText('编辑排队消息'), { target: { value: 'draft' } })
    act(() => {
      source.push(snapshotWith([row('i-edit', 'before'), row('i-2', 'second')]))
    })

    const header = view.getByRole('button', { name: '2 条排队消息' })
    expect(header).toHaveProperty('disabled', true)
    expect(header.getAttribute('aria-expanded')).toBe('true')
    expect(view.getByRole('textbox', { name: '编辑排队消息' })).toHaveProperty('value', 'draft')
    expect(view.getByText('second')).toBeTruthy()

    fireEvent.click(view.getByLabelText('取消编辑'))
    expect(header).toHaveProperty('disabled', false)
    expect(header.getAttribute('aria-expanded')).toBe('false')
    expect(view.queryByText('second')).toBeNull()
  })

  it('portals a row action tooltip out of the panel, where the input card cannot cover it', () => {
    vi.useFakeTimers()
    try {
      const single = snapshotWith([row('i-tip', 'queued draft')])
      const source = liveSession(single)
      const view = render(<QueueDock {...kitFor(single)} useSession={source.useSession} useProjection={source.useProjection} />)
      fireEvent.pointerEnter(view.getByLabelText('删除排队消息'))
      act(() => { vi.advanceTimersByTime(500) })
      const tooltip = view.getByRole('tooltip')
      expect(tooltip.textContent).toBe('删除排队消息')
      expect(tooltip.parentElement).toBe(document.body)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps an in-flight row action visible when another item arrives', async () => {
    const single = snapshotWith([row('i-remove', 'remove me')])
    const source = liveSession(single)
    let finishUpdate: (() => void) | undefined
    const updateQueue = vi.fn(() => new Promise<void>((resolve) => { finishUpdate = resolve }))
    const view = render(
      <QueueDock {...kitFor(single, { updateQueue })} useSession={source.useSession} useProjection={source.useProjection} />,
    )

    fireEvent.click(view.getByLabelText('删除排队消息'))
    act(() => {
      source.push(snapshotWith([row('i-remove', 'remove me'), row('i-2', 'second')]))
    })

    const header = view.getByRole('button', { name: '2 条排队消息' })
    expect(header).toHaveProperty('disabled', true)
    expect(header.getAttribute('aria-expanded')).toBe('true')
    expect(view.getByText('remove me')).toBeTruthy()
    expect(view.getByText('second')).toBeTruthy()

    expect(updateQueue).toHaveBeenCalledOnce()
    await act(async () => {
      finishUpdate?.()
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(header).toHaveProperty('disabled', false)
      expect(header.getAttribute('aria-expanded')).toBe('false')
    })
  })

  it('defaults a new multi-row queue to collapsed after the prior queue empties', () => {
    const first = snapshotWith([row('i-1', 'one'), row('i-2', 'two')])
    const source = liveSession(first)
    const view = render(<QueueDock {...kitFor(first)} useSession={source.useSession} useProjection={source.useProjection} />)
    fireEvent.click(view.getByRole('button', { name: '2 条排队消息' }))
    expect(view.getByText('one')).toBeTruthy()

    act(() => { source.push(snapshotWith([])) })
    expect(view.container.innerHTML).toBe('')
    act(() => {
      source.push(snapshotWith([row('i-3', 'three'), row('i-4', 'four')]))
    })

    const header = view.getByRole('button', { name: '2 条排队消息' })
    expect(header.getAttribute('aria-expanded')).toBe('false')
    expect(view.queryByText('three')).toBeNull()
  })

  it('displays complete previews with compressed whitespace and CSS ellipsis while preserving editable text', () => {
    const text = `  before \n  ${'🙂'.repeat(201)}  after`
    const snap = snapshotWith([row('long-preview', text)])
    const source = liveSession(snap)
    const props = kitFor(snap)
    const renderFactory = vi.spyOn(props, 'renderFactorySlot')
    const view = render(<QueueDock {...props} useSession={source.useSession} useProjection={source.useProjection} />)
    expect(renderFactory).toHaveBeenCalledWith('conversation.user.text', {
      text, facts: { collapseWhitespace: true, trimWhitespace: true }, interactive: false, ellipsis: true,
    })
    expect(view.getByRole('listitem').textContent).toBe(`before ${'🙂'.repeat(201)} after`)
    fireEvent.click(view.getByLabelText('编辑排队消息'))
    expect((view.getByRole('textbox') as HTMLTextAreaElement).value).toBe(text)
  })

  it('keeps line breaks while re-editing a multiline queued message', async () => {
    const text = 'line one\n  line two\n\nline four'
    const snap = snapshotWith([row('i-lines', text)])
    const source = liveSession(snap)
    const updateQueue = vi.fn(() => Promise.resolve())
    const { getByLabelText } = render(
      <QueueDock {...kitFor(snap, { updateQueue })} useSession={source.useSession} useProjection={source.useProjection} />,
    )

    fireEvent.click(getByLabelText('编辑排队消息'))
    const editor = getByLabelText('编辑排队消息') as HTMLTextAreaElement
    expect(editor.value).toBe(text)

    // Shift+Enter keeps the native line break: the handler must not consume it.
    expect(fireEvent.keyDown(editor, { key: 'Enter', shiftKey: true })).toBe(true)
    expect(updateQueue).not.toHaveBeenCalled()

    fireEvent.change(editor, { target: { value: `${text}\nline five` } })
    fireEvent.keyDown(editor, { key: 'Enter' })

    await waitFor(() => {
      expect(updateQueue).toHaveBeenCalledWith(iid('i-lines'), {
        kind: 'edit',
        content: [{ type: 'text', text: `${text}\nline five` }],
      })
    })
  })

  it('renders active actions and disables editing for mixed-content rows', () => {
    const snap = snapshotWith([
      row('i-1', '第一条排队消息'),
      row('i-2', null, 'image [image]'),
    ])
    const source = liveSession(snap)
    const { container, getByRole } = render(
      <QueueDock {...kitFor(snap)} useSession={source.useSession} useProjection={source.useProjection} />,
    )
    fireEvent.click(getByRole('button', { name: '2 条排队消息' }))
    expect([...container.querySelectorAll('li')].map(item => item.textContent))
      .toEqual(['第一条排队消息', 'image'])
    expect(container.querySelectorAll('button')).toHaveLength(7)
    expect(container.querySelectorAll('[aria-label="编辑排队消息"]')).toHaveLength(2)
    expect(container.querySelectorAll('[aria-label="删除排队消息"]')).toHaveLength(2)
    expect(container.querySelectorAll('[aria-label="插话发送"]')).toHaveLength(2)
    expect((container.querySelectorAll('[aria-label="编辑排队消息"]')[0] as HTMLButtonElement).disabled).toBe(false)
    expect((container.querySelectorAll('[aria-label="编辑排队消息"]')[1] as HTMLButtonElement).disabled).toBe(true)
    expect(container.querySelectorAll('[aria-label="编辑排队消息"]')[1]?.getAttribute('title'))
      .toBe('包含非文本内容，暂不支持编辑')
  })

  it('renders queued image thumbnails from durable references beside the text preview', async () => {
    const loadImage = vi.fn(() => Promise.resolve('blob:thumb-1'))
    const snap = snapshotWith([imageRow('i-img', 'att-9', '带图消息')])
    const source = liveSession(snap)
    const { container } = render(
      <QueueDock {...kitFor(snap, { loadImage })} useSession={source.useSession} useProjection={source.useProjection} />,
    )

    await waitFor(() => {
      expect(container.querySelector('img')?.getAttribute('src')).toBe('blob:thumb-1')
    })
    expect(loadImage).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: 'att-9' }))
    expect(container.querySelector('img')?.getAttribute('alt')).toBe('排队消息图片')
    expect(container.querySelector('li')?.textContent).toBe('带图消息')
  })

  it('renders durable files and images in their original queue order', async () => {
    const loadImage = vi.fn(() => Promise.resolve('blob:mixed'))
    const mixed: UserMessage = {
      id: iid('i-mixed'), role: 'user', source: { kind: 'user' },
      content: [
        {
          type: 'file',
          attachment: { attachmentId: 'file-durable' as never, name: 'report.csv', bytes: 427 },
        },
        {
          type: 'image',
          attachment: {
            attachmentId: 'image-durable' as never,
            mediaType: 'image/png', bytes: 1, width: 1, height: 1,
          },
        },
      ],
    }
    const snap = snapshotWith([mixed])
    const source = liveSession(snap)
    const view = render(<QueueDock {...kitFor(snap, { loadImage })} useSession={source.useSession} useProjection={source.useProjection} />)
    await waitFor(() => { expect(view.container.querySelector('img')).not.toBeNull() })
    const group = view.getByLabelText('排队文件 report.csv').parentElement
    expect(group?.children).toHaveLength(2)
    expect(group?.children[0]?.getAttribute('aria-label')).toBe('排队文件 report.csv')
    expect(group?.children[1]?.tagName).toBe('IMG')
  })

  it('keeps the empty thumbnail placeholder when the image read fails', async () => {
    const loadImage = vi.fn(() => Promise.reject(new Error('read denied')))
    const snap = snapshotWith([imageRow('i-broken', 'att-x')])
    const source = liveSession(snap)
    const { container } = render(
      <QueueDock {...kitFor(snap, { loadImage })} useSession={source.useSession} useProjection={source.useProjection} />,
    )

    await act(async () => { await Promise.resolve() })
    expect(loadImage).toHaveBeenCalled()
    expect(container.querySelector('img')).toBeNull()
  })

  it('ignores a thumbnail resolution landing after unmount', async () => {
    let resolveUrl: ((url: string) => void) | undefined
    const loadImage = vi.fn(() => new Promise<string>((resolve) => { resolveUrl = resolve }))
    const snap = snapshotWith([imageRow('i-late', 'att-late')])
    const source = liveSession(snap)
    const { unmount } = render(
      <QueueDock {...kitFor(snap, { loadImage })} useSession={source.useSession} useProjection={source.useProjection} />,
    )

    unmount()
    await act(async () => {
      resolveUrl?.('blob:late')
      await Promise.resolve()
    })
    expect(loadImage).toHaveBeenCalledTimes(1)
  })

  it('edits text inline with save and cancel controls, then saves with the same item identity', async () => {
    const snap = snapshotWith([row('i-edit', 'before')])
    const source = liveSession(snap)
    const updateQueue = vi.fn(() => Promise.resolve())
    const { getByLabelText, queryByLabelText } = render(
      <QueueDock {...kitFor(snap, { updateQueue })} useSession={source.useSession} useProjection={source.useProjection} />,
    )

    fireEvent.click(getByLabelText('编辑排队消息'))
    const editor = getByLabelText('编辑排队消息') as HTMLTextAreaElement
    expect(getByLabelText('保存排队消息')).toBeTruthy()
    expect(getByLabelText('取消编辑')).toBeTruthy()
    expect(queryByLabelText('删除排队消息')).toBeNull()
    fireEvent.change(editor, { target: { value: 'after' } })
    fireEvent.keyDown(editor, { key: 'Enter' })

    await waitFor(() => {
      expect(updateQueue).toHaveBeenCalledWith(iid('i-edit'), {
        kind: 'edit',
        content: [{ type: 'text', text: 'after' }],
      })
    })
  })

  it('cancels an edit by button or Escape without mutating the queue', () => {
    const snap = snapshotWith([row('i-edit', 'before')])
    const source = liveSession(snap)
    const updateQueue = vi.fn(() => Promise.resolve())
    const { getByLabelText, getByText } = render(
      <QueueDock {...kitFor(snap, { updateQueue })} useSession={source.useSession} useProjection={source.useProjection} />,
    )

    fireEvent.click(getByLabelText('编辑排队消息'))
    fireEvent.change(getByLabelText('编辑排队消息'), { target: { value: 'abandoned' } })
    fireEvent.click(getByLabelText('取消编辑'))
    expect(getByText('before')).toBeTruthy()

    fireEvent.click(getByLabelText('编辑排队消息'))
    fireEvent.keyDown(getByLabelText('编辑排队消息'), { key: 'Escape' })
    expect(getByText('before')).toBeTruthy()
    expect(updateQueue).not.toHaveBeenCalled()
  })

  it('keeps editing during IME composition and disables a blank save', () => {
    const snap = snapshotWith([row('i-edit', 'before')])
    const source = liveSession(snap)
    const updateQueue = vi.fn(() => Promise.resolve())
    const { getByLabelText } = render(
      <QueueDock {...kitFor(snap, { updateQueue })} useSession={source.useSession} useProjection={source.useProjection} />,
    )

    fireEvent.click(getByLabelText('编辑排队消息'))
    const editor = getByLabelText('编辑排队消息')
    fireEvent.change(editor, { target: { value: '   ' } })
    expect(getByLabelText('保存排队消息')).toHaveProperty('disabled', true)
    fireEvent.change(editor, { target: { value: '输入中' } })
    fireEvent.keyDown(editor, { key: 'Enter', isComposing: true })
    expect(updateQueue).not.toHaveBeenCalled()
    expect(getByLabelText('编辑排队消息')).toBeTruthy()
  })

  it('moves a changed edit into the composer when the row leaves the queue before it is saved', () => {
    const snap = snapshotWith([row('i-edit', 'before'), row('i-next', 'next')])
    const source = liveSession(snap)
    const appendToDraft = vi.fn(() => true)
    const notify = vi.fn()
    const view = render(
      <QueueDock {...kitFor(snap, { appendToDraft, notify })} useSession={source.useSession} useProjection={source.useProjection} />,
    )

    fireEvent.click(view.getByRole('button', { name: '2 条排队消息' }))
    fireEvent.click(view.getAllByLabelText('编辑排队消息')[0]!)
    fireEvent.change(view.getByRole('textbox', { name: '编辑排队消息' }), { target: { value: 'after\nsecond line' } })
    act(() => { source.push(snapshotWith([row('i-next', 'next')])) })

    expect(appendToDraft).toHaveBeenCalledExactlyOnceWith('after\nsecond line')
    expect(notify).not.toHaveBeenCalled()
    expect(view.queryByRole('textbox')).toBeNull()
    expect(view.getByText('next')).toBeTruthy()
  })

  it.each([
    ['unchanged', 'before'],
    ['blank', '  \n '],
  ])('drops an %s edit when its row leaves the queue', (_name, value) => {
    const snap = snapshotWith([row('i-edit', 'before')])
    const source = liveSession(snap)
    const appendToDraft = vi.fn(() => true)
    const view = render(
      <QueueDock {...kitFor(snap, { appendToDraft })} useSession={source.useSession} useProjection={source.useProjection} />,
    )

    fireEvent.click(view.getByLabelText('编辑排队消息'))
    fireEvent.change(view.getByRole('textbox', { name: '编辑排队消息' }), { target: { value } })
    act(() => { source.push(snapshotWith([])) })

    expect(appendToDraft).not.toHaveBeenCalled()
    expect(view.container.innerHTML).toBe('')
  })

  it('reports an edit the composer refuses once its row leaves the queue', () => {
    const snap = snapshotWith([row('i-edit', 'before')])
    const source = liveSession(snap)
    const appendToDraft = vi.fn(() => false)
    const notify = vi.fn()
    const view = render(
      <QueueDock {...kitFor(snap, { appendToDraft, notify })} useSession={source.useSession} useProjection={source.useProjection} />,
    )

    fireEvent.click(view.getByLabelText('编辑排队消息'))
    fireEvent.change(view.getByRole('textbox', { name: '编辑排队消息' }), { target: { value: 'after' } })
    act(() => { source.push(snapshotWith([])) })

    expect(appendToDraft).toHaveBeenCalledExactlyOnceWith('after')
    expect(notify).toHaveBeenCalledExactlyOnceWith('error', '编辑失败：这条消息可能已经开始发送。')
  })

  it.each([
    ['moves the text once a save that lost the race fails', false],
    ['keeps nothing extra once a racing save succeeds', true],
  ])('%s', async (_name, saved) => {
    const snap = snapshotWith([row('i-edit', 'before')])
    const source = liveSession(snap)
    const save = Promise.withResolvers<undefined>()
    const updateQueue = vi.fn(() => save.promise)
    const appendToDraft = vi.fn(() => true)
    const notify = vi.fn()
    const view = render(
      <QueueDock
        {...kitFor(snap, { updateQueue, appendToDraft, notify })}
        useSession={source.useSession}
        useProjection={source.useProjection}
      />,
    )

    fireEvent.click(view.getByLabelText('编辑排队消息'))
    fireEvent.change(view.getByRole('textbox', { name: '编辑排队消息' }), { target: { value: 'after' } })
    fireEvent.click(view.getByLabelText('保存排队消息'))
    act(() => { source.push(snapshotWith([])) })
    expect(appendToDraft).not.toHaveBeenCalled()

    await act(async () => {
      if (saved) save.resolve(undefined)
      else save.reject(new Error('session/queue-item-not-found'))
      await Promise.resolve()
    })

    await waitFor(() => { expect(view.container.innerHTML).toBe('') })
    if (saved) {
      expect(appendToDraft).not.toHaveBeenCalled()
      expect(notify).not.toHaveBeenCalled()
    } else {
      expect(notify).toHaveBeenCalledExactlyOnceWith('error', '编辑失败：这条消息可能已经开始发送。')
      expect(appendToDraft).toHaveBeenCalledExactlyOnceWith('after')
    }
  })

  it('removes the addressed row', async () => {
    const snap = snapshotWith([row('i-1', 'one'), row('i-2', 'two')])
    const source = liveSession(snap)
    const updateQueue = vi.fn(() => Promise.resolve())
    const { getAllByLabelText, getByRole } = render(
      <QueueDock {...kitFor(snap, { updateQueue })} useSession={source.useSession} useProjection={source.useProjection} />,
    )

    fireEvent.click(getByRole('button', { name: '2 条排队消息' }))
    fireEvent.click(getAllByLabelText('删除排队消息')[0]!)
    await waitFor(() => {
      expect(updateQueue).toHaveBeenCalledWith(iid('i-1'), { kind: 'remove' })
    })
  })

  it('strictly steers complete row content only while the agent is running', async () => {
    const running = snapshotWith([row('i-steer', null, 'image [image]')])
    const source = liveSession(running)
    const updateQueue = vi.fn(() => Promise.resolve())
    const rendered = render(
      <QueueDock {...kitFor(running, { updateQueue })} useSession={source.useSession} useProjection={source.useProjection} />,
    )

    const button = rendered.getByLabelText('插话发送')
    expect(button).toHaveProperty('disabled', false)
    fireEvent.click(button)
    await waitFor(() => {
      expect(updateQueue).toHaveBeenCalledWith(iid('i-steer'), { kind: 'steer' })
    })

    act(() => { source.push({ ...running, running: false }) })
    expect(rendered.queryByLabelText('插话发送')).toBeNull()
    const resumeButton = rendered.getByLabelText('继续发送队列')
    expect(resumeButton).toHaveProperty('disabled', false)
  })

  it('resumes an idle single-item or multi-item queue in order and disables row steer while idle', async () => {
    const single = { ...snapshotWith([row('i-1', 'first queued')]), running: false }
    const source = liveSession(single)
    let finishResume!: () => void
    const resumeQueue = vi.fn(() => new Promise<void>((resolve) => { finishResume = resolve }))
    const notify = vi.fn()
    const view = render(
      <QueueDock {...kitFor(single, { resumeQueue, notify })} useSession={source.useSession} useProjection={source.useProjection} />,
    )

    fireEvent.click(view.getByLabelText('继续发送队列'))
    expect(resumeQueue).toHaveBeenCalledOnce()
    expect((view.getByLabelText('继续发送队列') as HTMLButtonElement).disabled).toBe(true)
    expect((view.getByLabelText('删除排队消息') as HTMLButtonElement).disabled).toBe(true)
    await act(async () => { finishResume() })
    expect((view.getByLabelText('继续发送队列') as HTMLButtonElement).disabled).toBe(false)

    // Multi-item dock shows the Resume button in the header even while collapsed, and keeps row steer disabled.
    const multi = { ...snapshotWith([row('i-1', 'first queued'), row('i-2', 'second queued')]), running: false }
    act(() => { source.push(multi) })
    const headerResume = view.getByLabelText('继续发送队列') as HTMLButtonElement
    expect(headerResume.disabled).toBe(false)
    fireEvent.click(view.getByRole('button', { name: '2 条排队消息' }))
    expect(view.getAllByLabelText('插话发送').every(el => (el as HTMLButtonElement).disabled)).toBe(true)
    expect(view.getAllByLabelText('插话发送')[0]?.getAttribute('title')).toBe('仅运行中可插话发送')

    // Editing disables the header Resume button until edit closes.
    fireEvent.click(view.getAllByLabelText('编辑排队消息')[0]!)
    expect((view.getByLabelText('继续发送队列') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(view.getByLabelText('取消编辑'))
    expect((view.getByLabelText('继续发送队列') as HTMLButtonElement).disabled).toBe(false)

    // Genuine failure surfaces a localized error notice and keeps rows visible.
    resumeQueue.mockRejectedValueOnce(new Error('transport failed'))
    fireEvent.click(view.getByLabelText('继续发送队列'))
    await waitFor(() => {
      expect(notify).toHaveBeenCalledWith('error', '继续发送失败，请重试')
    })
    expect(view.getByText('first queued')).toBeTruthy()

    // Clicking the chevron icon beside Resume also toggles the list.
    const chevronToggle = headerResume.nextElementSibling as HTMLButtonElement
    fireEvent.click(chevronToggle)
    expect(view.getByRole('button', { name: '2 条排队消息' }).getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(chevronToggle)
    expect(view.getByRole('button', { name: '2 条排队消息' }).getAttribute('aria-expanded')).toBe('true')

    // Withholding session/resumeQueue access hides the Resume control.
    view.unmount()
    const deniedSource = liveSession(single)
    const denied = render(
      <QueueDock
        {...kitFor(single, { resumeQueue })}
        useAccess={((endpoint: string) => endpoint !== 'session/resumeQueue') as never}
        useSession={deniedSource.useSession}
        useProjection={deniedSource.useProjection}
      />,
    )
    expect(denied.queryByLabelText('继续发送队列')).toBeNull()
    expect(denied.getByLabelText('插话发送')).toHaveProperty('disabled', true)
  })

  it('renders ordinary queue actions for a continuable child', () => {
    const snap = {
      ...snapshotWith([row('i-subagent', 'pending child follow-up')]),
      subagent: {
        address: {
          parentSessionId: 'parent' as SessionId,
          childSessionId: SID,
          mode: 'continuable' as const,
        },
      },
    }
    const source = liveSession(snap)
    const view = render(
      <QueueDock {...kitFor(snap)} useSession={source.useSession} useProjection={source.useProjection} />,
    )

    expect(view.getByText('pending child follow-up')).toBeTruthy()
    expect(view.getByLabelText('编辑排队消息')).toBeTruthy()
    expect(view.getByLabelText('删除排队消息')).toBeTruthy()
    expect(view.getByLabelText('插话发送')).toBeTruthy()
  })

  it('keeps a one-shot child Queue read-only', () => {
    const snap = {
      ...snapshotWith([row('i-subagent', 'pending child follow-up')]),
      subagent: {
        address: {
          parentSessionId: 'parent' as SessionId,
          childSessionId: SID,
          mode: 'one-shot' as const,
        },
      },
    }
    const source = liveSession(snap)
    const view = render(
      <QueueDock {...kitFor(snap)} useSession={source.useSession} useProjection={source.useProjection} />,
    )

    expect(view.getByText('pending child follow-up')).toBeTruthy()
    expect(view.queryByLabelText('编辑排队消息')).toBeNull()
    expect(view.queryByLabelText('删除排队消息')).toBeNull()
    expect(view.queryByLabelText('插话发送')).toBeNull()
  })

  it('keeps the row and reports a genuine steer failure', async () => {
    const snap = snapshotWith([row('i-steer-race', 'pending steer')])
    const source = liveSession(snap)
    const notify = vi.fn()
    const updateQueue = vi.fn(() => Promise.reject(new Error('transport failed')))
    const { getByLabelText, getByText } = render(
      <QueueDock {...kitFor(snap, { updateQueue, notify })} useSession={source.useSession} useProjection={source.useProjection} />,
    )

    fireEvent.click(getByLabelText('插话发送'))
    await waitFor(() => {
      expect(notify).toHaveBeenCalledWith(
        'error',
        '插话发送失败，请重试。',
      )
    })
    expect(getByText('pending steer')).toBeTruthy()
  })

  it('keeps the row and surfaces a notice when an operation loses the claim race', async () => {
    const snap = snapshotWith([row('i-race', 'pending')])
    const source = liveSession(snap)
    const notify = vi.fn()
    const updateQueue = vi.fn(() => Promise.reject(new Error('not found')))
    const { getByLabelText, getByText } = render(
      <QueueDock {...kitFor(snap, { updateQueue, notify })} useSession={source.useSession} useProjection={source.useProjection} />,
    )

    fireEvent.click(getByLabelText('删除排队消息'))
    await waitFor(() => {
      expect(notify).toHaveBeenCalledWith('error', '删除失败：这条消息可能已经开始发送。')
    })
    expect(getByText('pending')).toBeTruthy()
  })

  it('follows authoritative retirement back to null', () => {
    const snap = snapshotWith([row('i-1', '在场')])
    const source = liveSession(snap)
    const { container } = render(<QueueDock {...kitFor(snap)} useSession={source.useSession} useProjection={source.useProjection} />)
    expect(container.textContent).toContain('在场')
    act(() => { source.push(snapshotWith([])) })
    expect(container.innerHTML).toBe('')
  })

  it('registers as the terminal composer-context entry', () => {
    expect(queueDockEntry.name).toBe('conversation-queue-dock')
    expect(queueDockEntry.inject).toEqual(['slots', 'conversation', 'sessions', 'uiConversation'])
    const register = vi.fn(() => () => undefined)
    const inject = vi.fn((_name: string, callback: () => () => void) => callback())
    queueDockEntry.apply({ slots: { inject, register } } as never)
    expect(inject).toHaveBeenCalledWith('conversation.input.dock', expect.any(Function))
    expect(register).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'conversation.input.dock', id: 'queue', order: 20 }),
      QueueDock,
    )
  })

  it('appends an unsaved edit after the draft of its own retained Session', () => {
    const binding = { sessionId: SID }
    const requestDraftInitialization = vi.fn((_binding: unknown, _options: unknown) => 'applied')
    const conversation = { input: { requestDraftInitialization } }
    const sessions = {
      scope: vi.fn(() => ({ get: (name: string) => name === 'conversation' ? conversation : undefined })),
      binding: vi.fn((sessionId: SessionId) => sessionId === SID ? binding : undefined),
    }
    const register = vi.fn((_options: { inject: (sessionId: SessionId) => QueueDockInjected }, _component: unknown) => () => undefined)
    queueDockEntry.apply({ slots: { inject: (_name: string, callback: () => unknown) => callback(), register }, sessions } as never)
    const { appendToDraft } = register.mock.calls[0]![0].inject(SID)

    expect(appendToDraft('kept edit')).toBe(true)
    expect(requestDraftInitialization).toHaveBeenCalledExactlyOnceWith(binding, { prompt: 'kept edit', whenDraftExists: 'append' })
    requestDraftInitialization.mockReturnValueOnce('blocked')
    expect(appendToDraft('kept edit')).toBe(false)
    sessions.binding.mockReturnValueOnce(undefined)
    expect(appendToDraft('kept edit')).toBe(false)
    expect(requestDraftInitialization).toHaveBeenCalledTimes(2)
  })
})
