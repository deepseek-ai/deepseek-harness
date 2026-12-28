/**
 * Local submission echoes: Inbox projection acceptance, settled-window
 * cancellation/handoff, durable admission retirement, and disposal.
 */

import { afterEach, describe, expect, vi } from 'vitest'
import type { AdmittingState, InboxSettlement, InboxState } from '@deepseek-ai/dsh-agent/types'
import { createUserMessage } from '@deepseek-ai/dsh-llm/src/message.ts'
import type { FileAttachmentRef, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment/types'
import { SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session/types'
import type { SessionId } from '@deepseek-ai/dsh-api-remotes/client'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import type { PendingSubmissionRetirement } from '../src/client/contract/session.ts'
import type { SessionRequestId } from '../src/types.ts'
import { ev, historyValue } from './event-script.client.ts'
import { sessionBench } from './remote/bench.client.ts'
import {
  FOLLOW, err, fileRef, followScript, history, imageRef, pushEvent,
} from './remote/session.client.ts'

/** A Session talks through the Gateway client; its dependency cone is the Typert registry and the Connection. */
const API_ROSTER = webApp.closure(['@deepseek-ai/dsh-api-gateway'])
const it = createClientTest({ roster: API_ROSTER })
const SID = 'fk-s1' as SessionId
/** The first client boot pays the cold module transform of the api cone. */
const COLD_BOOT_TIMEOUT_MS = 60_000

afterEach(() => {
  vi.unstubAllGlobals()
})

type AttachmentRef = ImageAttachmentRef | FileAttachmentRef

function attachmentBlock(attachment: AttachmentRef) {
  return 'mediaType' in attachment
    ? { type: 'image' as const, attachment }
    : { type: 'file' as const, attachment }
}

/** A durable browser-prompt user/message whose source echoes `rpcId`. */
function promptEvent(seq: SessionSeq, rpcId: SessionRequestId, refs: readonly AttachmentRef[] = []): SessionEvent {
  return {
    seq,
    time: 1_700_000_000_000 + seq,
    type: 'user/message',
    surfaceOp: 'append',
    data: createUserMessage({
      content: [
        ...refs.map(attachmentBlock),
        { type: 'text' as const, text: '发送' },
      ],
      source: { kind: 'user', rpcId },
    }),
  }
}

function queuedItem(rpcId: SessionRequestId, refs: readonly AttachmentRef[] = []) {
  return createUserMessage({
    source: { kind: 'user', rpcId },
    content: refs.map(attachmentBlock),
  })
}

function inboxOf(parts: {
  nextTurn?: InboxState['next-turn']
  nextStep?: InboxState['next-step']
} = {}): InboxState {
  return {
    'next-turn': parts.nextTurn ?? [],
    'next-step': parts.nextStep ?? [],
  }
}

function admittingOf(parts: {
  admitting?: AdmittingState['admitting']
  settled?: AdmittingState['settled']
} = {}): AdmittingState {
  return {
    admitting: parts.admitting ?? [],
    settled: parts.settled ?? [],
  }
}

type BenchSession = Awaited<ReturnType<typeof sessionBench>>

/** Register an echo and let the Host accept its prompt, which publishes the echo. */
async function submitAccepted(
  session: BenchSession,
  input: Parameters<BenchSession['beginSubmission']>[0],
): Promise<ReturnType<BenchSession['beginSubmission']>> {
  const handle = session.beginSubmission(input)
  const result = await session.prompt([{ type: 'text', text: input.text }], input.mode, undefined, handle.requestId)
  expect(result.ok).toBe(true)
  return handle
}

describe('beginSubmission', () => {
  it('publishes the echo and the engaging edge only once the Host accepts the prompt', async ({ mock, start }) => {
    const session = await sessionBench(mock, start, SID)
    expect(session.getSnapshot()).toMatchObject({
      inbox: { queue: [], admitting: [], steering: [], hasUnsettled: false },
      promptAttempted: false,
    })
    let snapshotInAccept: ReturnType<typeof session.getSnapshot> | undefined
    const onAccept = vi.fn(() => { snapshotInAccept = session.getSnapshot() })
    const handle = session.beginSubmission({
      mode: 'queue',
      text: '你好',
      attachments: [{
        type: 'image', value: { previewUrl: 'blob:p1', name: 'a.png', width: 4, height: 3 },
      }],
      onAccept,
    })
    expect(session.getSnapshot()).toMatchObject({
      inbox: { queue: [], admitting: [], steering: [], hasUnsettled: false },
      promptAttempted: false,
    })
    expect(mock.log.requests()).toEqual([])
    const receipt = Promise.withResolvers<{ ok: true; value: { accepted: true } }>()
    mock.remote.session.prompt.mockImplementationOnce(() => receipt.promise)
    const inFlight = session.prompt([{ type: 'text', text: '你好' }], 'queue', undefined, handle.requestId)
    await Promise.resolve()
    expect(session.getSnapshot()).toMatchObject({
      inbox: { queue: [], admitting: [], steering: [], hasUnsettled: false },
      promptAttempted: false,
    })
    expect(onAccept).not.toHaveBeenCalled()
    receipt.resolve({ ok: true, value: { accepted: true } })
    expect((await inFlight).ok).toBe(true)
    expect(onAccept).toHaveBeenCalledOnce()
    expect(snapshotInAccept).toMatchObject({
      promptAttempted: true,
      blank: false,
      inbox: { queue: [{ requestId: handle.requestId }] },
    })
    expect(session.getSnapshot().promptAttempted).toBe(true)
    expect(session.getSnapshot().inbox.queue).toMatchObject([{
      requestId: handle.requestId,
      placement: 'queued',
      text: '你好',
      attachments: [{
        type: 'image', value: { previewUrl: 'blob:p1', name: 'a.png', width: 4, height: 3 },
      }],
    }])
  }, COLD_BOOT_TIMEOUT_MS)

  it('accepts a steering prompt once the Inbox projection holds it, ahead of the Host receipt', async ({ mock, start }) => {
    const onEngaged = vi.fn()
    const session = await sessionBench(mock, start, SID, { onEngaged })
    await session.open()
    session.handleBlank(false)
    session.handleRunning(true)
    let steeringInAccept: ReturnType<typeof session.getSnapshot>['inbox']['steering'] = []
    const onAccept = vi.fn(() => { steeringInAccept = session.getSnapshot().inbox.steering })
    const handle = session.beginSubmission({ mode: 'steer', text: '先进收件箱', attachments: [], onAccept })
    const receipt = Promise.withResolvers<{ ok: true; value: { accepted: true } }>()
    mock.remote.session.prompt.mockImplementationOnce(() => receipt.promise)
    const inFlight = session.prompt([{ type: 'text', text: '先进收件箱' }], 'steer', undefined, handle.requestId)
    session.projections.apply('inbox', inboxOf({ nextStep: [queuedItem('another-request' as SessionRequestId)] }), -1)
    await Promise.resolve()
    expect(session.getSnapshot()).toMatchObject({ blank: false, promptAttempted: false })
    expect(session.getSnapshot().inbox.latestLocalChat).toBeNull()
    expect(onAccept).not.toHaveBeenCalled()
    const message = queuedItem(handle.requestId)
    session.projections.apply('inbox', inboxOf({ nextStep: [message] }), SessionSeq(0))
    await Promise.resolve()
    expect(session.getSnapshot()).toMatchObject({
      inbox: {
        steering: [{ requestId: handle.requestId, placement: 'steering', text: '先进收件箱' }],
        latestLocalChat: { requestId: handle.requestId, steers: true },
      },
      blank: false,
      promptAttempted: true,
    })
    expect(onEngaged).toHaveBeenCalledOnce()
    expect(onAccept).toHaveBeenCalledOnce()
    expect(steeringInAccept).toMatchObject([{ requestId: handle.requestId }])
    receipt.resolve({ ok: true, value: { accepted: true } })
    expect((await inFlight).ok).toBe(true)
    expect(session.getSnapshot().inbox.steering).toHaveLength(1)
    expect(onEngaged).toHaveBeenCalledOnce()
    expect(onAccept).toHaveBeenCalledOnce()
  })

  it('ignores durable inbox splices and accepts an idle queue prompt once inbox.admitting arrives ahead of receipt', async ({ mock, start }) => {
    const onEngaged = vi.fn()
    const session = await sessionBench(mock, start, SID, { onEngaged })
    await session.open()
    session.handleBlank(true)
    session.handleRunning(false)
    let admittingInAccept: ReturnType<typeof session.getSnapshot>['inbox']['admitting'] = []
    const onAccept = vi.fn(() => { admittingInAccept = session.getSnapshot().inbox.admitting })
    const handle = session.beginSubmission({ mode: 'queue', text: '先进收件箱', attachments: [], onAccept })
    const receipt = Promise.withResolvers<{ ok: true; value: { accepted: true } }>()
    mock.remote.session.prompt.mockImplementationOnce(() => receipt.promise)
    const inFlight = session.prompt([{ type: 'text', text: '先进收件箱' }], 'queue', undefined, handle.requestId)
    const message = queuedItem(handle.requestId)
    await pushEvent(mock, {
      type: 'agent/inbox/spliced', seq: SessionSeq(0), time: 1,
      data: { target: 'next-turn', start: 0, inserted: [message] },
    })
    await pushEvent(mock, {
      type: 'agent/inbox/spliced', seq: SessionSeq(1), time: 2,
      data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] },
    })
    await Promise.resolve()
    expect(session.getSnapshot()).toMatchObject({
      inbox: { queue: [], admitting: [], steering: [], hasUnsettled: false }, blank: true, promptAttempted: false,
    })
    expect(onAccept).not.toHaveBeenCalled()

    session.projections.apply('admitting', admittingOf({ admitting: [message] }), SessionSeq(1))
    await Promise.resolve()
    expect(session.getSnapshot()).toMatchObject({
      inbox: {
        admitting: [{ requestId: handle.requestId, placement: 'queued', text: '先进收件箱' }],
        queue: [],
        latestLocalChat: { requestId: handle.requestId, steers: false },
      },
      blank: false,
      promptAttempted: true,
      awaitingFirstTurn: true,
    })
    expect(onEngaged).toHaveBeenCalledOnce()
    expect(onAccept).toHaveBeenCalledOnce()
    expect(admittingInAccept).toMatchObject([{ requestId: handle.requestId }])
    receipt.resolve({ ok: true, value: { accepted: true } })
    expect((await inFlight).ok).toBe(true)
    expect(session.getSnapshot().inbox.admitting).toHaveLength(1)
  })

  it('publishes and retires a queued prompt immediately when inbox next-turn arrives ahead of receipt', async ({ mock, start }) => {
    const session = await sessionBench(mock, start, SID)
    await session.open()
    session.handleRunning(true)
    const onAccept = vi.fn()
    const onRetire = vi.fn()
    const handle = session.beginSubmission({ mode: 'queue', text: '排队确认', attachments: [], onAccept, onRetire })
    const receipt = Promise.withResolvers<{ ok: true; value: { accepted: true } }>()
    mock.remote.session.prompt.mockImplementationOnce(() => receipt.promise)
    const inFlight = session.prompt([{ type: 'text', text: '排队确认' }], 'queue', undefined, handle.requestId)
    const message = queuedItem(handle.requestId, [])
    session.projections.apply('inbox', inboxOf({ nextTurn: [message] }), SessionSeq(0))
    await Promise.resolve()
    expect(onAccept).toHaveBeenCalledOnce()
    expect(session.getSnapshot().inbox.queue).toEqual([message])
    expect(onRetire).toHaveBeenCalledExactlyOnceWith({ reason: 'observed', attachments: [] })
    receipt.resolve({ ok: true, value: { accepted: true } })
    expect((await inFlight).ok).toBe(true)
    expect(onAccept).toHaveBeenCalledOnce()
  })

  it('accepts an in-flight prompt when inbox.settled reports committed ahead of both receipt and durable user/message', async ({ mock, start }) => {
    const session = await sessionBench(mock, start, SID)
    await session.open()
    const onAccept = vi.fn()
    const onRetire = vi.fn()
    const handle = session.beginSubmission({ mode: 'queue', text: '同tick落盘', attachments: [], onAccept, onRetire })
    const receipt = Promise.withResolvers<{ ok: true; value: { accepted: true } }>()
    mock.remote.session.prompt.mockImplementationOnce(() => receipt.promise)
    const inFlight = session.prompt([{ type: 'text', text: '同tick落盘' }], 'queue', undefined, handle.requestId)
    const foreign: InboxSettlement = { id: 'foreign' as never, outcome: 'committed', seq: SessionSeq(0) }
    session.projections.apply('admitting', admittingOf({
      settled: [foreign, { id: 'msg-1' as never, rpcId: handle.requestId, outcome: 'committed', seq: SessionSeq(1) }],
    }), SessionSeq(1))
    await Promise.resolve()
    expect(onAccept).toHaveBeenCalledOnce()
    expect(onRetire).not.toHaveBeenCalled()
    expect(session.getSnapshot().inbox.queue).toEqual([])
    expect(session.getSnapshot().inbox.admitting).toMatchObject([{ requestId: handle.requestId }])
    receipt.resolve({ ok: true, value: { accepted: true } })
    expect((await inFlight).ok).toBe(true)
    await pushEvent(mock, promptEvent(SessionSeq(0), handle.requestId))
    expect(session.getSnapshot().inbox.hasUnsettled).toBe(false)
    expect(onRetire).toHaveBeenCalledExactlyOnceWith({ reason: 'observed', attachments: [] })
  })

  it('never publishes an echo whose message was observed before the Host receipt, while still firing onAccept before onRetire and engaging the Session', async ({ mock, start }) => {
    const onEngaged = vi.fn()
    const session = await sessionBench(mock, start, SID, { onEngaged })
    await session.open()
    session.handleBlank(true)
    const order: string[] = []
    const retirements: PendingSubmissionRetirement[] = []
    const handle = session.beginSubmission({
      mode: 'queue',
      text: '先到',
      attachments: [],
      onAccept: () => { order.push('accept') },
      onRetire: (retirement) => { order.push('retire'); retirements.push(retirement) },
    })
    const receipt = Promise.withResolvers<Awaited<ReturnType<typeof session.prompt>>>()
    mock.remote.session.prompt.mockImplementationOnce(() => receipt.promise)
    const inFlight = session.prompt([{ type: 'text', text: '先到' }], 'queue', undefined, handle.requestId)
    await pushEvent(mock, promptEvent(SessionSeq(0), handle.requestId))
    expect(session.getSnapshot()).toMatchObject({ inbox: { hasUnsettled: false }, blank: false, promptAttempted: true })
    expect(onEngaged).toHaveBeenCalledOnce()
    expect(order).toEqual(['accept', 'retire'])
    expect(retirements).toEqual([{ reason: 'observed', attachments: [] }])
    receipt.resolve({ ok: true, value: { accepted: true } })
    expect(await inFlight).toEqual({ ok: true, value: { accepted: true } })
    expect(session.getSnapshot()).toMatchObject({ inbox: { hasUnsettled: false }, blank: false, promptAttempted: true, promptError: null })
  })

  it('routes a prompt receipt carrying admitted: true directly to inbox.admitting ahead of control frames', async ({ mock, start }) => {
    const session = await sessionBench(mock, start, SID)
    mock.remote.session.prompt.mockResolvedValueOnce({ ok: true, value: { accepted: true, admitted: true } })
    const handle = session.beginSubmission({ mode: 'queue', text: '空闲直通', attachments: [] })
    const result = await session.prompt([{ type: 'text', text: '空闲直通' }], 'queue', undefined, handle.requestId)
    expect(result).toEqual({ ok: true, value: { accepted: true, admitted: true } })
    expect(session.getSnapshot().inbox.queue).toEqual([])
    expect(session.getSnapshot().inbox.admitting).toMatchObject([
      { requestId: handle.requestId, text: '空闲直通', placement: 'queued' },
    ])
  })

  it('derives the echo placement solely from delivery mode, independent of running state', async ({ mock, start }) => {
    const session = await sessionBench(mock, start, SID)
    await submitAccepted(session, { mode: 'queue', text: '空闲', attachments: [] })
    session.handleRunning(true)
    await submitAccepted(session, { mode: 'queue', text: '排队', attachments: [] })
    await submitAccepted(session, { mode: 'steer', text: '纠偏', attachments: [] })
    session.handleRunning(false)
    expect(session.getSnapshot().inbox.queue).toMatchObject([
      { text: '空闲', placement: 'queued' },
      { text: '排队', placement: 'queued' },
    ])
    expect(session.getSnapshot().inbox.steering).toMatchObject([
      { text: '纠偏', placement: 'steering' },
    ])
  })

  it('abandon retires the echo as failed exactly once', async ({ mock, start }) => {
    const session = await sessionBench(mock, start, SID)
    const retirements: PendingSubmissionRetirement[] = []
    const handle = session.beginSubmission({
      mode: 'queue',
      text: '放弃',
      attachments: [],
      onRetire: retirement => retirements.push(retirement),
    })
    handle.abandon()
    handle.abandon()
    expect(session.getSnapshot().inbox.hasUnsettled).toBe(false)
    expect(retirements).toEqual([{ reason: 'failed' }])
  })
})

describe('prompt-coupled retirement', () => {
  it('a rejected identified prompt retires its echo immediately alongside promptError', async ({ mock, start }) => {
    const session = await sessionBench(mock, start, SID)
    mock.remote.session.prompt.mockResolvedValue(err(new RemoteError('session/agent-busy', '忙', { reason: 'busy' })))
    const retirements: PendingSubmissionRetirement[] = []
    let errorInRetire: ReturnType<typeof session.getSnapshot>['promptError'] = null
    const handle = session.beginSubmission({
      mode: 'queue',
      text: '失败的',
      attachments: [],
      onRetire: (retirement) => {
        errorInRetire = session.getSnapshot().promptError
        retirements.push(retirement)
      },
    })
    const result = await session.prompt([{ type: 'text', text: '失败的' }], 'queue', undefined, handle.requestId)
    expect(result.ok).toBe(false)
    expect(session.getSnapshot().inbox.hasUnsettled).toBe(false)
    expect(errorInRetire).toMatchObject({ op: 'send', error: { code: 'session/agent-busy' } })
    expect(session.getSnapshot().promptError).toMatchObject({ op: 'send', error: { code: 'session/agent-busy' } })
    expect(retirements).toEqual([{ reason: 'failed' }])
  })

  it('sends the echo identity as the prompt requestId', async ({ mock, start }) => {
    const session = await sessionBench(mock, start, SID)
    const handle = session.beginSubmission({ mode: 'queue', text: '带 id', attachments: [] })
    await session.prompt([{ type: 'text', text: '带 id' }], 'queue', undefined, handle.requestId)
    expect(mock.log.requests('session/prompt')).toMatchObject([{ requestId: handle.requestId, sessionId: SID }])
  })

  it('an unidentified prompt failure leaves registered echoes alone', async ({ mock, start }) => {
    const session = await sessionBench(mock, start, SID)
    await submitAccepted(session, { mode: 'queue', text: '还在', attachments: [] })
    mock.remote.session.prompt.mockResolvedValue(err(new RemoteError('session/agent-busy', '忙', { reason: 'busy' })))
    await session.prompt([{ type: 'text', text: '另一个' }], 'queue')
    expect(session.getSnapshot().inbox.queue).toHaveLength(1)
  })

  it('a late prompt RPC failure does not retire an echo already accepted and committed via Host inbox', async ({ mock, start }) => {
    const session = await sessionBench(mock, start, SID)
    await session.open()
    const receipt = Promise.withResolvers<Awaited<ReturnType<typeof session.prompt>>>()
    mock.remote.session.prompt.mockImplementationOnce(() => receipt.promise)
    const onAccept = vi.fn()
    const onRetire = vi.fn()
    const handle = session.beginSubmission({
      mode: 'queue',
      text: '已提交但RPC晚到失败',
      attachments: [],
      onAccept,
      onRetire,
    })
    const inFlight = session.prompt([{ type: 'text', text: '已提交但RPC晚到失败' }], 'queue', undefined, handle.requestId)
    const item = queuedItem(handle.requestId)
    session.projections.apply('admitting', admittingOf({ admitting: [item] }), SessionSeq(1))
    await Promise.resolve()
    session.projections.apply('admitting', admittingOf({
      settled: [{ id: item.id, rpcId: handle.requestId, outcome: 'committed', seq: SessionSeq(2) }],
    }), SessionSeq(2))
    await Promise.resolve()
    expect(onAccept).toHaveBeenCalledOnce()

    receipt.resolve(err(new RemoteError('session/agent-busy', '超时', { reason: 'busy' })))
    expect((await inFlight).ok).toBe(false)
    expect(onRetire).not.toHaveBeenCalled()
    expect(session.getSnapshot().inbox.admitting).toMatchObject([{ requestId: handle.requestId }])

    await pushEvent(mock, promptEvent(SessionSeq(0), handle.requestId))
    expect(onRetire).toHaveBeenCalledExactlyOnceWith({ reason: 'observed', attachments: [] })
    expect(session.getSnapshot().inbox.hasUnsettled).toBe(false)
  })
})

describe('observed and settled retirement', () => {
  it('a live durable event carrying the rpcId retires the echo synchronously with the admitted refs', async ({ mock, start }) => {
    const session = await sessionBench(mock, start, SID)
    await session.open()
    const retirements: PendingSubmissionRetirement[] = []
    const handle = await submitAccepted(session, {
      mode: 'queue',
      text: '发送',
      attachments: [{ type: 'image', value: { previewUrl: 'blob:p1' } }],
      onRetire: retirement => retirements.push(retirement),
    })
    const refs = [imageRef('att-1')]
    await pushEvent(mock, promptEvent(SessionSeq(0), handle.requestId, refs))
    expect(session.getSnapshot().inbox.hasUnsettled).toBe(false)
    expect(retirements).toEqual([{ reason: 'observed', attachments: refs }])
  })

  for (const mode of ['queue', 'steer'] as const) {
    it(`keeps a ${mode} echo alive across control committed settlement until durable user/message arrives`, async ({ mock, start }) => {
      const session = await sessionBench(mock, start, SID)
      await session.open()
      const onRetire = vi.fn()
      session.handleRunning(mode === 'steer')
      const handle = await submitAccepted(session, { mode, text: 'local input', attachments: [], onRetire })
      const refs = [imageRef('idle-image'), fileRef('idle-file')]
      const message = queuedItem(handle.requestId, refs)
      if (mode === 'steer') {
        session.projections.apply('inbox', inboxOf({ nextStep: [message] }), SessionSeq(0))
        await Promise.resolve()
      }
      session.projections.apply('admitting', admittingOf({ admitting: [message] }), SessionSeq(1))
      await Promise.resolve()
      // Control clears admitting with committed ahead of follow's durable user/message: admitting row stays alive.
      session.projections.apply('admitting', admittingOf({
        settled: [{ id: message.id, rpcId: handle.requestId, outcome: 'committed', seq: SessionSeq(2) }],
      }), SessionSeq(2))
      await Promise.resolve()
      expect(session.getSnapshot().inbox.admitting).toMatchObject([{ requestId: handle.requestId }])
      expect(onRetire).not.toHaveBeenCalled()

      await pushEvent(mock, promptEvent(SessionSeq(0), handle.requestId, refs))
      handle.abandon()
      expect(session.getSnapshot().inbox.hasUnsettled).toBe(false)
      expect(onRetire).toHaveBeenCalledExactlyOnceWith({ reason: 'observed', attachments: refs })
    })
  }

  it('hands an admitting echo over to QueueDock when returned to next-turn on pre-step failure', async ({ mock, start }) => {
    const session = await sessionBench(mock, start, SID)
    await session.open()
    const onRetire = vi.fn()
    const handle = await submitAccepted(session, { mode: 'queue', text: 'returned on pre-step failure', attachments: [], onRetire })
    const message = queuedItem(handle.requestId, [])
    session.projections.apply('admitting', admittingOf({ admitting: [message] }), SessionSeq(2))
    await Promise.resolve()

    await pushEvent(mock, ev.turnEnd(SessionSeq(0), 1))
    expect(session.getSnapshot().inbox.admitting).toMatchObject([{ requestId: handle.requestId }])
    expect(onRetire).not.toHaveBeenCalled()

    session.projections.apply('admitting', admittingOf(), SessionSeq(4))
    session.projections.apply('inbox', inboxOf({ nextTurn: [message] }), SessionSeq(4))
    await Promise.resolve()
    expect(session.getSnapshot().inbox.admitting).toEqual([])
    expect(session.getSnapshot().inbox.queue).toEqual([message])
    expect(onRetire).toHaveBeenCalledExactlyOnceWith({ reason: 'observed', attachments: [] })
  })

  it('retires canceled or pre-step-rejected echoes as failed via inbox.settled even when never seen in admitting', async ({ mock, start }) => {
    const session = await sessionBench(mock, start, SID)
    await session.open()
    const neverSeen = vi.fn()
    const seenSteer = vi.fn()
    const first = await submitAccepted(session, { mode: 'queue', text: 'coalesced drop', attachments: [], onRetire: neverSeen })
    const second = await submitAccepted(session, { mode: 'steer', text: 'canceled steer', attachments: [], onRetire: seenSteer })
    const third = await submitAccepted(session, { mode: 'steer', text: 'still pending', attachments: [] })
    const secondMsg = queuedItem(second.requestId)
    const thirdMsg = queuedItem(third.requestId)
    const foreign = createUserMessage({ source: { kind: 'user' }, content: [] })

    session.projections.apply('inbox', inboxOf({ nextStep: [foreign, secondMsg, thirdMsg] }), SessionSeq(1))
    await Promise.resolve()
    // First was never seen in inbox; second was seen in next-step; both settle as canceled while third stays live.
    session.projections.apply('inbox', inboxOf({
      nextStep: [foreign, thirdMsg],
    }), SessionSeq(2))
    session.projections.apply('admitting', admittingOf({
      settled: [
        { id: 'unseen-msg' as never, rpcId: first.requestId, outcome: 'canceled', seq: SessionSeq(2) },
        { id: secondMsg.id, rpcId: second.requestId, outcome: 'canceled', seq: SessionSeq(2) },
      ],
    }), SessionSeq(2))
    await Promise.resolve()
    expect(neverSeen).toHaveBeenCalledExactlyOnceWith({ reason: 'failed' })
    expect(seenSteer).toHaveBeenCalledExactlyOnceWith({ reason: 'failed' })
    expect(session.getSnapshot().inbox.steering).toMatchObject([foreign, { requestId: third.requestId }])
  })

  it('a queue occurrence carrying the rpcId retires the echo (running-turn submissions)', async ({ mock, start }) => {
    const session = await sessionBench(mock, start, SID)
    const retirements: PendingSubmissionRetirement[] = []
    session.handleRunning(true)
    const handle = session.beginSubmission({
      mode: 'queue',
      text: '排队',
      attachments: [{ type: 'image', value: { previewUrl: 'blob:p1' } }],
      onRetire: retirement => retirements.push(retirement),
    })
    const refs = [imageRef('att-q')]
    const foreign = createUserMessage({ source: { kind: 'user' }, content: [] })
    const hostRow = queuedItem(handle.requestId, refs)
    session.projections.apply('inbox', inboxOf({ nextTurn: [foreign, hostRow] }), SessionSeq(1))
    await Promise.resolve()
    expect(session.getSnapshot().inbox.queue).toEqual([foreign, hostRow])
    expect(retirements).toEqual([{ reason: 'observed', attachments: refs }])
  })

  it('retires a mixed echo with durable references in original selection order', async ({ mock, start }) => {
    const session = await sessionBench(mock, start, SID)
    await session.open()
    const retirements: PendingSubmissionRetirement[] = []
    const file = fileRef('file-1')
    const handle = session.beginSubmission({
      mode: 'queue',
      text: 'mixed',
      attachments: [
        { type: 'image', value: { previewUrl: 'blob:first' } },
        { type: 'file', value: file },
        { type: 'image', value: { previewUrl: 'blob:last' } },
      ],
      onRetire: retirement => retirements.push(retirement),
    })
    const refs = [imageRef('image-1'), file, imageRef('image-2')]
    await pushEvent(mock, promptEvent(SessionSeq(0), handle.requestId, refs))
    expect(retirements).toEqual([{ reason: 'observed', attachments: refs }])
  })

  it('a full-window install (reconnect resync) retires echoes observed in the window', async ({ mock, start }) => {
    const session = await sessionBench(mock, start, SID)
    const handle = session.beginSubmission({ mode: 'queue', text: '重连', attachments: [] })
    mock.stream(FOLLOW, followScript(history([promptEvent(SessionSeq(12), handle.requestId)])))
    await session.open()
    expect(session.getSnapshot().inbox.hasUnsettled).toBe(false)
  })

  it('retires an unconfirmed echo as observed when reconnect baseline shows it in next-turn', async ({ mock, start }) => {
    const session = await sessionBench(mock, start, SID)
    await session.open()
    const onRetire = vi.fn()
    const handle = await submitAccepted(session, { mode: 'queue', text: 'rebaselined', attachments: [], onRetire })
    const message = queuedItem(handle.requestId, [])
    const replacement = {
      ...historyValue([ev.turnEnd(SessionSeq(5), 1)], true),
      projections: { asOfSeq: 5, values: { inbox: inboxOf({ nextTurn: [message] }) } },
    }
    mock.stream(FOLLOW, followScript({ ok: true, value: replacement }))
    await session.resync()
    expect(session.getSnapshot().inbox.queue).toEqual([message])
    expect(onRetire).toHaveBeenCalledExactlyOnceWith({ reason: 'observed', attachments: [] })
  })

  for (const [slot, pending] of [
    ['next-step', false], ['next-step', true], ['admitting', false], ['admitting', true],
  ] as const) {
    it(`${pending ? 'keeps' : 'retires'} seen ${slot} input on resync when the Host input is ${pending ? 'still pending' : 'outside the history window'}`, async ({ mock, start }) => {
      const session = await sessionBench(mock, start, SID)
      await session.open()
      session.handleRunning(true)
      let unsettledInRetire: boolean | undefined
      const onRetire = vi.fn(() => {
        unsettledInRetire = session.getSnapshot().inbox.admitting.some(row => 'requestId' in row && row.requestId === handle.requestId)
          || session.getSnapshot().inbox.steering.some(row => 'requestId' in row && row.requestId === handle.requestId)
      })
      const handle = await submitAccepted(session, { mode: 'steer', text: 'accepted', attachments: [], onRetire })
      const refs = [imageRef('steer-image'), fileRef('steer-file')]
      const message = queuedItem(handle.requestId, refs)
      if (slot === 'next-step') {
        session.projections.apply('inbox', inboxOf({ nextStep: [message] }), SessionSeq(0))
      } else {
        session.projections.apply('admitting', admittingOf({ admitting: [message] }), SessionSeq(0))
      }
      await Promise.resolve()
      const unconfirmed = await submitAccepted(session, { mode: 'steer', text: 'not accepted yet', attachments: [] })
      const inbox = inboxOf(pending && slot === 'next-step' ? { nextStep: [message] } : {})
      const admitting = admittingOf(pending && slot === 'admitting' ? { admitting: [message] } : {})
      const replacement = {
        ...historyValue([ev.turnEnd(SessionSeq(10), 2)], true),
        projections: { asOfSeq: 10, values: { inbox, admitting } },
      }
      mock.stream(FOLLOW, followScript({ ok: true, value: replacement }))
      await session.resync()

      expect(session.projections.get('inbox')).toEqual(inbox)
      expect(session.getSnapshot().inbox.steering.some(row => 'requestId' in row && row.requestId === unconfirmed.requestId)).toBe(true)
      if (pending) {
        const band = slot === 'next-step' ? session.getSnapshot().inbox.steering : session.getSnapshot().inbox.admitting
        expect(band.some(row => 'requestId' in row && row.requestId === handle.requestId)).toBe(true)
        expect(onRetire).not.toHaveBeenCalled()
      } else {
        expect(onRetire).toHaveBeenCalledExactlyOnceWith({ reason: 'observed', attachments: refs })
        expect(unsettledInRetire).toBe(false)
      }
    })
  }

  it('keeps an admitting echo alive across opening and repeated same-asOfSeq resync baselines', async ({ mock, start }) => {
    const session = await sessionBench(mock, start, SID)
    const onAccept = vi.fn()
    const onRetire = vi.fn()
    const handle = session.beginSubmission({
      mode: 'queue',
      text: 'sent while opening',
      attachments: [],
      onAccept,
      onRetire,
    })
    const message = queuedItem(handle.requestId)
    const opening = {
      ...historyValue([], false),
      projections: { asOfSeq: 3, values: { inbox: inboxOf(), admitting: admittingOf({ admitting: [message] }) } },
    }
    mock.stream(FOLLOW, followScript({ ok: true, value: opening }))
    await session.open()
    mock.stream(FOLLOW, followScript({ ok: true, value: opening }))
    await session.resync()

    expect(onAccept).toHaveBeenCalledOnce()
    expect(onRetire).not.toHaveBeenCalled()
    expect(session.getSnapshot().inbox.admitting).toMatchObject([{ requestId: handle.requestId }])
  })

  it('the first observation wins: a later prompt failure or settled cancel cannot re-retire an observed echo', async ({ mock, start }) => {
    const session = await sessionBench(mock, start, SID)
    await session.open()
    const retirements: PendingSubmissionRetirement[] = []
    const handle = session.beginSubmission({
      mode: 'queue',
      text: '先观察',
      attachments: [],
      onRetire: retirement => retirements.push(retirement),
    })
    await pushEvent(mock, promptEvent(SessionSeq(0), handle.requestId))
    handle.abandon()
    session.projections.apply('admitting', admittingOf({
      settled: [{ id: 'm1' as never, rpcId: handle.requestId, outcome: 'canceled', seq: SessionSeq(1) }],
    }), SessionSeq(1))
    await Promise.resolve()
    expect(retirements).toEqual([{ reason: 'observed', attachments: [] }])
  })

  it('retires once when the queue and durable event report the same request id', async ({ mock, start }) => {
    const session = await sessionBench(mock, start, SID)
    await session.open()
    const retirements: PendingSubmissionRetirement[] = []
    const handle = session.beginSubmission({
      mode: 'queue',
      text: '同一请求',
      attachments: [],
      onRetire: retirement => retirements.push(retirement),
    })
    session.projections.apply('inbox', inboxOf({ nextTurn: [queuedItem(handle.requestId, [])] }), SessionSeq(1))
    await pushEvent(mock, promptEvent(SessionSeq(0), handle.requestId))
    await Promise.resolve()
    expect(retirements).toEqual([{ reason: 'observed', attachments: [] }])
  })

  it('engages a blank session if prompt RPC succeeds after settled canceled retired the echo early', async ({ mock, start }) => {
    const onEngaged = vi.fn()
    const session = await sessionBench(mock, start, SID, { onEngaged })
    await session.open()
    session.handleBlank(true)
    const onRetire = vi.fn()
    const handle = session.beginSubmission({ mode: 'queue', text: 'early cancel', attachments: [], onRetire })
    const receipt = Promise.withResolvers<{ ok: true; value: { accepted: true } }>()
    mock.remote.session.prompt.mockImplementationOnce(() => receipt.promise)
    const inFlight = session.prompt([{ type: 'text', text: 'early cancel' }], 'queue', undefined, handle.requestId)
    session.projections.apply('admitting', admittingOf({
      settled: [{ id: 'm-early' as never, rpcId: handle.requestId, outcome: 'canceled', seq: SessionSeq(1) }],
    }), SessionSeq(1))
    await Promise.resolve()
    expect(onRetire).toHaveBeenCalledExactlyOnceWith({ reason: 'failed' })
    receipt.resolve({ ok: true, value: { accepted: true } })
    expect((await inFlight).ok).toBe(true)
    expect(session.getSnapshot()).toMatchObject({ blank: false, promptAttempted: true })
    expect(onEngaged).toHaveBeenCalledOnce()
  })

  it('unhides a held Host next-turn row before firing onRetire when an idle prompt RPC fails', async ({ mock, start }) => {
    const session = await sessionBench(mock, start, SID)
    await session.open()
    session.handleRunning(false)
    let queueInRetire: ReturnType<typeof session.getSnapshot>['inbox']['queue'] = []
    const onRetire = vi.fn(() => { queueInRetire = session.getSnapshot().inbox.queue })
    const handle = session.beginSubmission({ mode: 'queue', text: 'held-then-failed', attachments: [], onRetire })
    const receipt = Promise.withResolvers<Awaited<ReturnType<typeof session.prompt>>>()
    mock.remote.session.prompt.mockImplementationOnce(() => receipt.promise)
    const inFlight = session.prompt([{ type: 'text', text: 'held-then-failed' }], 'queue', undefined, handle.requestId)
    const hostQueued = queuedItem(handle.requestId)
    session.projections.apply('inbox', inboxOf({ nextTurn: [hostQueued] }), SessionSeq(1))
    await Promise.resolve()
    expect(session.getSnapshot().inbox.queue).toEqual([])
    receipt.resolve(err(new RemoteError('session/agent-busy', '超时', { reason: 'busy' })))
    expect((await inFlight).ok).toBe(false)
    expect(onRetire).toHaveBeenCalledExactlyOnceWith({ reason: 'failed' })
    expect(queueInRetire).toEqual([hostQueued])
    expect(session.getSnapshot().inbox.queue).toEqual([hostQueued])
  })
})

describe('disposal', () => {
  it('retires unsettled echoes as failed and updates snapshot before firing onRetire', async ({ mock, start }) => {
    const session = await sessionBench(mock, start, SID)
    await session.open()
    const retirements: { text: string; retirement: PendingSubmissionRetirement; unsettledInCallback: boolean }[] = []
    const observed = session.beginSubmission({
      mode: 'queue',
      text: '已观察',
      attachments: [],
      onRetire: retirement => retirements.push({
        text: '已观察',
        retirement,
        unsettledInCallback: session.getSnapshot().inbox.hasUnsettled,
      }),
    })
    await submitAccepted(session, {
      mode: 'queue',
      text: '未settle',
      attachments: [],
      onRetire: retirement => retirements.push({
        text: '未settle',
        retirement,
        unsettledInCallback: session.getSnapshot().inbox.hasUnsettled,
      }),
    })
    await pushEvent(mock, promptEvent(SessionSeq(0), observed.requestId))
    expect(session.getSnapshot().inbox.hasUnsettled).toBe(true)
    await session.dispose()
    expect(retirements).toEqual([
      { text: '已观察', retirement: { reason: 'observed', attachments: [] }, unsettledInCallback: true },
      { text: '未settle', retirement: { reason: 'failed' }, unsettledInCallback: false },
    ])
    expect(session.getSnapshot().inbox.hasUnsettled).toBe(false)
  })
})
