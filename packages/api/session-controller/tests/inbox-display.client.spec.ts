/**
 * Pure unit tests for {@link reconcileInboxDisplay}: local submission acceptance/retirement,
 * Host `inbox` and `admitting` projection reconciliation, `admitting → settled: committed`
 * cross-stream retention, reconnect baseline ordering, display reference stability, and durable indexing.
 */
import { describe, expect, it } from 'vitest'
import type { AdmittingState, InboxState } from '@deepseek-ai/dsh-agent/types'
import type { FileAttachmentRef, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment/types'
import type { MessageId, UserMessage } from '@deepseek-ai/dsh-llm/types'
import { SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session/types'
import type { SessionRequestId } from '../src/types.ts'
import type { SessionEventLikeEntry } from '../src/client/contract/events.ts'
import { EMPTY_INBOX_DISPLAY, type PendingSubmission } from '../src/client/contract/snapshot.ts'
import {
  EMPTY_DURABLE_USER_INDEX,
  indexDurableUsers,
  reconcileInboxDisplay,
  type LocalSubmissionRecord,
} from '../src/client/sessions/inbox-display.ts'

const rid = (id: string) => id as SessionRequestId
const mid = (id: string) => id as MessageId
const EMPTY_LOCAL = new Map<SessionRequestId, LocalSubmissionRecord>()

const IMG: ImageAttachmentRef = {
  attachmentId: 'img-1' as ImageAttachmentRef['attachmentId'],
  mediaType: 'image/png',
  bytes: 12,
  width: 1,
  height: 1,
}

const FILE: FileAttachmentRef = {
  attachmentId: 'file-1' as FileAttachmentRef['attachmentId'],
  bytes: 42,
  name: 'notes.txt',
}

function echo(id: string, placement: PendingSubmission['placement'] = 'queued', text = id): PendingSubmission {
  return { requestId: rid(id), placement, time: 1000, text, attachments: [] }
}

function localMap(entries: readonly LocalSubmissionRecord[]): ReadonlyMap<SessionRequestId, LocalSubmissionRecord> {
  return new Map(entries.map(record => [record.echo.requestId, record]))
}

function userMsg(
  id: string,
  text = id,
  options: {
    rpcId?: string
    attachments?: readonly (ImageAttachmentRef | FileAttachmentRef)[]
    source?: UserMessage['source']
  } = {},
): UserMessage {
  const blocks: unknown[] = [{ type: 'text', text }]
  for (const attachment of options.attachments ?? []) {
    blocks.push({ type: 'name' in attachment ? 'file' : 'image', attachment })
  }
  return {
    id: mid(id),
    role: 'user',
    source: options.source ?? (options.rpcId === undefined ? { kind: 'user' } : { kind: 'user', rpcId: rid(options.rpcId) }),
    content: blocks as UserMessage['content'],
  }
}

function inboxOf(partial: Partial<InboxState> = {}): InboxState {
  return {
    'next-turn': partial['next-turn'] ?? [],
    'next-step': partial['next-step'] ?? [],
  }
}

function admittingOf(partial: Partial<AdmittingState> = {}): AdmittingState {
  return {
    admitting: partial.admitting ?? [],
    settled: partial.settled ?? [],
  }
}

function eventEntry(seq: number, event: SessionEvent): SessionEventLikeEntry {
  return { type: 'event', event: { ...event, seq: SessionSeq(seq) } }
}

describe('reconcileInboxDisplay', () => {
  it('stays empty without change when idle and filters non-user rows out of Chat', () => {
    const idle = reconcileInboxDisplay(EMPTY_INBOX_DISPLAY, {
      local: EMPTY_LOCAL,
      inbox: undefined,
      durable: EMPTY_DURABLE_USER_INDEX,
    })
    expect(idle.display).toBe(EMPTY_INBOX_DISPLAY)
    expect(idle.changed).toBe(false)

    const queued = userMsg('q1', 'queued')
    const steer = userMsg('s1', 'steer')
    const agentMsg = userMsg('sys1', 'agent', { source: { kind: 'agent-message' } })
    const seeded = reconcileInboxDisplay(EMPTY_INBOX_DISPLAY, {
      local: EMPTY_LOCAL,
      inbox: inboxOf({
        'next-turn': [queued],
        'next-step': [steer, agentMsg],
      }),
      admitting: admittingOf({
        admitting: [agentMsg],
      }),
      durable: EMPTY_DURABLE_USER_INDEX,
    })
    expect(seeded.changed).toBe(true)
    expect(seeded.display).toEqual({
      queue: [queued],
      admitting: [],
      steering: [steer],
      latestLocalChat: null,
      steeringId: 's1',
      hasUnsettled: true,
    })
  })

  it('publishes accepted local echoes (direct-admitted to Chat, queued to QueueDock), hides unaccepted ones, and retires queued echoes on next-turn', () => {
    const unaccepted = echo('req-0', 'queued', 'wait')
    const queuedLocal = echo('req-q', 'queued', 'queued')
    const admittedLocal = echo('req-a', 'queued', 'admitted')
    const steerLocal = echo('req-s', 'steering', 'steer')

    let res = reconcileInboxDisplay(EMPTY_INBOX_DISPLAY, {
      local: localMap([
        { echo: unaccepted, accepted: false },
        { echo: queuedLocal, accepted: true },
        { echo: admittedLocal, accepted: true, admitted: true },
        { echo: steerLocal, accepted: true },
      ]),
      inbox: undefined,
      durable: EMPTY_DURABLE_USER_INDEX,
    })
    expect(res.changed).toBe(true)
    expect(res.display.queue).toEqual([queuedLocal])
    expect(res.display.admitting).toEqual([admittedLocal])
    expect(res.display.steering).toEqual([steerLocal])
    expect(res.display.latestLocalChat).toEqual({ requestId: rid('req-s'), steers: true })

    const foreign = userMsg('m-foreign', 'foreign')
    const host0 = userMsg('m-0', 'wait', { rpcId: 'req-0', attachments: [IMG, FILE] })
    const hostQ = userMsg('m-q', 'queued', { rpcId: 'req-q' })
    res = reconcileInboxDisplay(res.display, {
      local: res.local,
      inbox: inboxOf({ 'next-turn': [foreign, host0, hostQ] }),
      inboxSeq: 5,
      durable: EMPTY_DURABLE_USER_INDEX,
    })
    expect(res.accepted).toEqual([rid('req-0')])
    expect(res.retired).toEqual([
      { requestId: rid('req-0'), retirement: { reason: 'observed', attachments: [IMG, FILE] } },
      { requestId: rid('req-q'), retirement: { reason: 'observed', attachments: [] } },
    ])
    expect(res.display.queue).toEqual([foreign, host0, hostQ])
    expect(res.display.admitting).toEqual([admittedLocal])
    expect(res.display.steering).toEqual([steerLocal])

    // An idle-started submission suppresses its transient pre-claim `next-turn` frame until either `admitting`
    // or a non-admitted prompt receipt confirms actual queueing; once seen in `admitting`, a later `next-turn`
    // return (`returnClaims()` on pre-step failure) retires it to QueueDock.
    const idleEcho = echo('req-idle', 'queued', 'idle prompt')
    const idleHost = userMsg('m-idle', 'idle prompt', { rpcId: 'req-idle' })
    const preReceipt = reconcileInboxDisplay(EMPTY_INBOX_DISPLAY, {
      local: localMap([{ echo: idleEcho, accepted: false, idleAtStart: true }]),
      inbox: inboxOf({ 'next-turn': [idleHost] }),
      inboxSeq: 1,
      durable: EMPTY_DURABLE_USER_INDEX,
    })
    expect(preReceipt.accepted).toEqual([])
    expect(preReceipt.retired).toEqual([])
    expect(preReceipt.display).toBe(EMPTY_INBOX_DISPLAY)

    const postAdmittedReceipt = reconcileInboxDisplay(preReceipt.display, {
      local: localMap([{ echo: idleEcho, accepted: true, admitted: true, idleAtStart: true }]),
      inbox: inboxOf({ 'next-turn': [idleHost] }),
      inboxSeq: 1,
      durable: EMPTY_DURABLE_USER_INDEX,
    })
    expect(postAdmittedReceipt.retired).toEqual([])
    expect(postAdmittedReceipt.display.queue).toEqual([])
    expect(postAdmittedReceipt.display.admitting).toEqual([idleEcho])

    const inAdmitting = reconcileInboxDisplay(postAdmittedReceipt.display, {
      local: postAdmittedReceipt.local,
      inbox: inboxOf(),
      inboxSeq: 2,
      admitting: admittingOf({ admitting: [idleHost] }),
      admittingSeq: 2,
      durable: EMPTY_DURABLE_USER_INDEX,
    })
    expect(inAdmitting.local.get(rid('req-idle'))?.idleAtStart).toBe(true)
    expect(inAdmitting.display.admitting).toEqual([idleEcho])

    const inSettled = reconcileInboxDisplay(inAdmitting.display, {
      local: localMap([{ echo: idleEcho, accepted: false, admitted: true, idleAtStart: true }]),
      inbox: inboxOf(),
      inboxSeq: 3,
      admitting: admittingOf({
        settled: [{ id: mid('m-idle'), rpcId: rid('req-idle'), outcome: 'committed', seq: SessionSeq(3) }],
      }),
      admittingSeq: 3,
      durable: EMPTY_DURABLE_USER_INDEX,
    })
    expect(inSettled.local.get(rid('req-idle'))?.idleAtStart).toBe(true)

    const returnedToQueue = reconcileInboxDisplay(inAdmitting.display, {
      local: inAdmitting.local,
      inbox: inboxOf({ 'next-turn': [idleHost] }),
      inboxSeq: 4,
      admitting: admittingOf(),
      admittingSeq: 4,
      durable: EMPTY_DURABLE_USER_INDEX,
    })
    expect(returnedToQueue.retired).toEqual([
      { requestId: rid('req-idle'), retirement: { reason: 'observed', attachments: [] } },
    ])
    expect(returnedToQueue.display.queue).toEqual([idleHost])
    expect(returnedToQueue.display.admitting).toEqual([])

    // Even if an out-of-order summary bumped `inboxSeq` to 4 ahead of the `admitting` claim frame (leaving `seen` unset),
    // once the `admitting@3` claim frame arrives (or `admittingSeq` advances past `inboxSeq` without the message), it retires to QueueDock.
    const outOfOrderClaimReturn = reconcileInboxDisplay(postAdmittedReceipt.display, {
      local: postAdmittedReceipt.local,
      inbox: inboxOf({ 'next-turn': [idleHost] }),
      inboxSeq: 4,
      admitting: admittingOf({ admitting: [idleHost] }),
      admittingSeq: 3,
      durable: EMPTY_DURABLE_USER_INDEX,
    })
    expect(outOfOrderClaimReturn.retired).toEqual([
      { requestId: rid('req-idle'), retirement: { reason: 'observed', attachments: [] } },
    ])
    expect(outOfOrderClaimReturn.display.queue).toEqual([idleHost])
    expect(outOfOrderClaimReturn.display.admitting).toEqual([])

    const pastEnqueueWithoutClaim = reconcileInboxDisplay(postAdmittedReceipt.display, {
      local: postAdmittedReceipt.local,
      inbox: inboxOf({ 'next-turn': [idleHost] }),
      inboxSeq: 4,
      admitting: admittingOf(),
      admittingSeq: 5,
      durable: EMPTY_DURABLE_USER_INDEX,
    })
    expect(pastEnqueueWithoutClaim.retired).toEqual([
      { requestId: rid('req-idle'), retirement: { reason: 'observed', attachments: [] } },
    ])
    expect(pastEnqueueWithoutClaim.display.queue).toEqual([idleHost])
    expect(pastEnqueueWithoutClaim.display.admitting).toEqual([])
  })

  it('retains committed admitting rows for both own and remote tabs until durable user/message arrives', () => {
    const own = echo('req-own', 'queued', 'own')
    const ownHost = userMsg('m-own', 'own', { rpcId: 'req-own', attachments: [IMG] })
    const remoteHost = userMsg('m-remote', 'remote')

    let res = reconcileInboxDisplay(EMPTY_INBOX_DISPLAY, {
      local: localMap([{ echo: own, accepted: false, admitted: true }]),
      inbox: undefined,
      admitting: admittingOf({ admitting: [ownHost, remoteHost] }),
      admittingSeq: 10,
      durable: EMPTY_DURABLE_USER_INDEX,
    })
    expect(res.accepted).toEqual([rid('req-own')])
    expect(res.local.get(rid('req-own'))?.seen).toEqual({ seq: 10, attachments: [IMG] })
    expect(res.local.get(rid('req-own'))?.admitted).toBe(true)
    expect(res.display.admitting).toEqual([own, remoteHost])
    expect(res.display.latestLocalChat).toEqual({ requestId: rid('req-own'), steers: false })

    const nextAdmitting = userMsg('m-next', 'next')
    const committedAdmitting = admittingOf({
      admitting: [nextAdmitting],
      settled: [
        { id: mid('m-own'), rpcId: rid('req-own'), outcome: 'committed', seq: SessionSeq(11) },
        { id: mid('m-remote'), outcome: 'committed', seq: SessionSeq(12) },
      ],
    })
    res = reconcileInboxDisplay(res.display, {
      local: res.local,
      inbox: undefined,
      admitting: committedAdmitting,
      admittingSeq: 12,
      durable: EMPTY_DURABLE_USER_INDEX,
    })
    expect(res.retired).toEqual([])
    expect(res.local.get(rid('req-own'))?.admitted).toBe(true)
    expect(res.display.admitting).toEqual([own, remoteHost, nextAdmitting])

    // Identical rows reuse the previous display object reference.
    const same = reconcileInboxDisplay(res.display, {
      local: res.local,
      inbox: undefined,
      admitting: committedAdmitting,
      admittingSeq: 12,
      durable: EMPTY_DURABLE_USER_INDEX,
    })
    expect(same.changed).toBe(false)
    expect(same.display).toBe(res.display)

    const durable = indexDurableUsers([
      eventEntry(11, { type: 'user/message', time: 1, data: ownHost } as SessionEvent),
      eventEntry(12, { type: 'user/message', time: 2, data: remoteHost } as SessionEvent),
    ])
    res = reconcileInboxDisplay(res.display, {
      local: res.local,
      inbox: undefined,
      admitting: committedAdmitting,
      admittingSeq: 12,
      durable,
    })
    expect(res.retired).toEqual([
      { requestId: rid('req-own'), retirement: { reason: 'observed', attachments: [IMG] } },
    ])
    expect(res.display.admitting).toEqual([nextAdmitting])

    // Losing Host projections temporarily (e.g. reconnect clear or 16-entry settled eviction) preserves the
    // admitting Chat surface for already-seen local queued/steering echoes and drops remote admitting rows.
    const steerClaimed = echo('req-steer-admitting', 'steering', 'steer admitting')
    const steerClaimedHost = userMsg('m-steer-admitting', 'steer admitting', { rpcId: 'req-steer-admitting' })
    const claimed = reconcileInboxDisplay(res.display, {
      local: localMap([
        { echo: own, accepted: true },
        { echo: steerClaimed, accepted: true },
      ]),
      inbox: undefined,
      admitting: admittingOf({ admitting: [ownHost, steerClaimedHost, nextAdmitting] }),
      admittingSeq: 12,
      durable: EMPTY_DURABLE_USER_INDEX,
    })
    const disconnectedInbox = reconcileInboxDisplay(claimed.display, {
      local: claimed.local,
      inbox: undefined,
      admitting: undefined,
      durable: EMPTY_DURABLE_USER_INDEX,
    })
    expect(disconnectedInbox.display.admitting).toEqual([own, steerClaimed])
    expect(disconnectedInbox.display.queue).toEqual([])
    expect(disconnectedInbox.display.steering).toEqual([])
    expect(disconnectedInbox.display.hasUnsettled).toBe(true)
    expect(disconnectedInbox.display.latestLocalChat).toEqual({ requestId: steerClaimed.requestId, steers: true })
    expect([...disconnectedInbox.local.keys()]).toEqual([own.requestId, steerClaimed.requestId])
  })

  it('handles settled canceled, coalesced committed jump, cached seq, and follow-ahead-of-control', () => {
    const fast = echo('req-fast', 'queued', 'fast')
    const jump = echo('req-jump', 'steering', 'jump')
    const canceled = echo('req-cancel', 'steering', 'cancel')
    const liveSteer = echo('req-live', 'steering', 'live')
    const liveMsg = userMsg('m-live', 'live', { rpcId: 'req-live' })
    const remoteSteer = userMsg('m-remote-steer', 'remote', { rpcId: 'remote-rpc' })
    const fastMsg = userMsg('m-fast', 'fast', { rpcId: 'req-fast', attachments: [IMG] })

    const durable = indexDurableUsers([
      eventEntry(1, { type: 'user/message', time: 1, data: fastMsg } as SessionEvent),
    ])
    const nextAdmitting = userMsg('m-next', 'next')
    const res = reconcileInboxDisplay(EMPTY_INBOX_DISPLAY, {
      local: localMap([
        { echo: fast, accepted: false },
        { echo: jump, accepted: false },
        { echo: canceled, accepted: true },
        { echo: liveSteer, accepted: true },
      ]),
      inbox: inboxOf({
        'next-turn': [fastMsg],
        'next-step': [fastMsg, liveMsg, remoteSteer],
      }),
      inboxSeq: undefined,
      admitting: admittingOf({
        admitting: [fastMsg, nextAdmitting],
        settled: [
          { id: mid('m-jump'), rpcId: rid('req-jump'), outcome: 'committed', seq: SessionSeq(2) },
          { id: mid('m-cancel'), rpcId: rid('req-cancel'), outcome: 'canceled', seq: SessionSeq(3) },
        ],
      }),
      admittingSeq: undefined,
      durable,
    })
    expect(res.accepted).toEqual([rid('req-fast'), rid('req-jump')])
    expect(res.retired).toEqual([
      { requestId: rid('req-fast'), retirement: { reason: 'observed', attachments: [IMG] } },
      { requestId: rid('req-cancel'), retirement: { reason: 'failed' } },
    ])
    expect(res.local.get(rid('req-jump'))?.seen).toEqual({ seq: 2, attachments: [] })
    expect(res.local.get(rid('req-live'))?.seen).toBeUndefined()
    // Durable fastMsg is suppressed across queue, admitting, and steering; committed jump precedes live admitting.
    expect(res.display.queue).toEqual([])
    expect(res.display.admitting).toEqual([jump, nextAdmitting])
    expect(res.display.steering).toEqual([liveSteer, remoteSteer])
    expect(res.display.latestLocalChat).toEqual({ requestId: rid('req-live'), steers: true })
    expect(res.display.steeringId).toBe('remote-rpc')
  })

  it('preserves claim order across leftover steering and opening prompt while later steers stay pending', () => {
    const leftover = echo('req-steer', 'steering', 'leftover steering')
    const opening = echo('req-open', 'queued', 'opening prompt')
    const laterSteer = echo('req-later', 'steering', 'later steer')
    const leftoverHost = userMsg('m-steer', 'leftover steering', { rpcId: 'req-steer' })
    const openingHost = userMsg('m-open', 'opening prompt', { rpcId: 'req-open' })
    const remoteSteer = userMsg('m-remote', 'remote steer', { rpcId: 'req-remote' })
    const distinctIdSteer = userMsg('m-later-same-text', 'leftover steering')

    let res = reconcileInboxDisplay(EMPTY_INBOX_DISPLAY, {
      local: localMap([
        { echo: leftover, accepted: true },
        { echo: opening, accepted: true },
      ]),
      inbox: undefined,
      admitting: admittingOf({ admitting: [leftoverHost, openingHost] }),
      admittingSeq: 3,
      durable: EMPTY_DURABLE_USER_INDEX,
    })
    expect(res.display.admitting).toEqual([leftover, opening])
    expect(res.display.latestLocalChat).toEqual({ requestId: rid('req-open'), steers: false })

    res = reconcileInboxDisplay(res.display, {
      local: localMap([
        ...res.local.values(),
        { echo: laterSteer, accepted: true },
      ]),
      inbox: inboxOf({
        'next-step': [remoteSteer, distinctIdSteer],
      }),
      inboxSeq: 5,
      admitting: admittingOf({
        settled: [
          { id: mid('m-steer'), rpcId: rid('req-steer'), outcome: 'committed', seq: SessionSeq(4) },
          { id: mid('m-open'), rpcId: rid('req-open'), outcome: 'committed', seq: SessionSeq(5) },
        ],
      }),
      admittingSeq: 5,
      durable: indexDurableUsers([
        eventEntry(2, { type: 'user/message', time: 1, data: userMsg('m-older', 'leftover steering') } as SessionEvent),
      ]),
    })
    expect(res.display.admitting).toEqual([leftover, opening])
    expect(res.display.steering).toEqual([remoteSteer, distinctIdSteer, laterSteer])
    expect(res.display.latestLocalChat).toEqual({ requestId: rid('req-later'), steers: true })
  })

  it('orders reconnect baseline checks: durable > canceled > nextTurn/inChat > seen/settled <= baselineSeq > untouched', () => {
    const inWindow = echo('req-win', 'queued')
    const canceledOffline = echo('req-cancel', 'steering')
    const scrolledOff = echo('req-old', 'steering')
    const jumpedBeforeCut = echo('req-jumped-old', 'steering')
    const stillAdmitting = echo('req-still-admitting', 'steering')
    const committedAfterCut = echo('req-committed-after', 'queued')
    const aheadOfCut = echo('req-ahead', 'steering')
    const firstOpen = echo('req-open', 'queued')
    const untouched = echo('req-untouched', 'queued')
    const oldRemote = userMsg('m-remote-old', 'remote scrolled off')

    const prevWithRemote = reconcileInboxDisplay(EMPTY_INBOX_DISPLAY, {
      local: EMPTY_LOCAL,
      inbox: undefined,
      admitting: admittingOf({ admitting: [oldRemote] }),
      durable: EMPTY_DURABLE_USER_INDEX,
    }).display

    const durable = indexDurableUsers([
      eventEntry(8, { type: 'user/message', time: 1, data: userMsg('m-win', 'w', { rpcId: 'req-win', attachments: [FILE] }) } as SessionEvent),
    ])
    const reconnectAdmitting = admittingOf({
      admitting: [
        userMsg('m-still', 'still admitting', { rpcId: 'req-still-admitting', attachments: [IMG] }),
        userMsg('m-open', 'open', { rpcId: 'req-open' }),
      ],
      settled: [
        { id: mid('m-jumped-old'), rpcId: rid('req-jumped-old'), outcome: 'committed', seq: SessionSeq(6) },
        { id: mid('m-remote-old'), outcome: 'committed', seq: SessionSeq(7) },
        { id: mid('m-cancel'), rpcId: rid('req-cancel'), outcome: 'canceled', seq: SessionSeq(9) },
        { id: mid('m-committed-after'), rpcId: rid('req-committed-after'), outcome: 'committed', seq: SessionSeq(14) },
      ],
    })
    const res = reconcileInboxDisplay(prevWithRemote, {
      local: localMap([
        { echo: inWindow, accepted: true },
        { echo: canceledOffline, accepted: true, seen: { seq: 5, attachments: [IMG] } },
        { echo: scrolledOff, accepted: true, seen: { seq: 5, attachments: [IMG] } },
        { echo: jumpedBeforeCut, accepted: false },
        // Previously seen at seq 5 and still live in admitting at baselineSeq 10: must stay alive.
        { echo: stillAdmitting, accepted: true, seen: { seq: 5, attachments: [IMG] } },
        // Seen in admitting at seq 5, then committed at seq 14 ahead of baselineSeq 10: must stay alive.
        { echo: committedAfterCut, accepted: true, seen: { seq: 5, attachments: [IMG] } },
        { echo: aheadOfCut, accepted: true, seen: { seq: 15, attachments: [] } },
        { echo: firstOpen, accepted: false },
        { echo: untouched, accepted: false },
      ]),
      inbox: inboxOf(),
      inboxSeq: 10,
      admitting: reconnectAdmitting,
      admittingSeq: 10,
      baselineSeq: 10,
      durable,
    })
    expect(res.accepted).toEqual([rid('req-jumped-old'), rid('req-open')])
    expect(res.retired).toEqual([
      { requestId: rid('req-win'), retirement: { reason: 'observed', attachments: [FILE] } },
      { requestId: rid('req-cancel'), retirement: { reason: 'failed' } },
      { requestId: rid('req-old'), retirement: { reason: 'observed', attachments: [IMG] } },
      { requestId: rid('req-jumped-old'), retirement: { reason: 'observed', attachments: [] } },
    ])
    expect([...res.local.keys()]).toEqual([
      rid('req-still-admitting'),
      rid('req-committed-after'),
      rid('req-ahead'),
      rid('req-open'),
      rid('req-untouched'),
    ])
    expect(res.local.get(rid('req-still-admitting'))?.seen).toEqual({ seq: 10, attachments: [IMG] })
    expect(res.local.get(rid('req-committed-after'))?.seen).toEqual({ seq: 14, attachments: [IMG] })
    expect(res.local.get(rid('req-open'))?.seen).toEqual({ seq: 10, attachments: [] })
    // Remote committed row with seq <= baselineSeq is dropped; committedAfterCut (seq 14) precedes live admitting.
    expect(res.display.admitting).toEqual([committedAfterCut, stillAdmitting, firstOpen])

    // Replaying the exact same baselineSeq must be strictly idempotent without retiring newly-seen inChat echoes.
    const replay = reconcileInboxDisplay(res.display, {
      local: res.local,
      inbox: inboxOf(),
      inboxSeq: 10,
      admitting: reconnectAdmitting,
      admittingSeq: 10,
      baselineSeq: 10,
      durable,
    })
    expect(replay.changed).toBe(false)
    expect(replay.display).toBe(res.display)
    expect(replay.accepted).toEqual([])
    expect(replay.retired).toEqual([])
  })

  it('detects edited row references and indexes durable attachment refs in block order', () => {
    const v1 = userMsg('q1', 'original')
    const v2 = userMsg('q1', 'edited')
    const s1 = reconcileInboxDisplay(EMPTY_INBOX_DISPLAY, {
      local: EMPTY_LOCAL,
      inbox: inboxOf({ 'next-turn': [v1] }),
      durable: EMPTY_DURABLE_USER_INDEX,
    })
    const s2 = reconcileInboxDisplay(s1.display, {
      local: EMPTY_LOCAL,
      inbox: inboxOf({ 'next-turn': [v2] }),
      durable: EMPTY_DURABLE_USER_INDEX,
    })
    expect(s2.changed).toBe(true)
    expect(s2.display.queue).toEqual([v2])

    const idx = indexDurableUsers([
      eventEntry(1, { type: 'turn/start', time: 1, data: { turn: 1 } } as SessionEvent),
      eventEntry(2, { type: 'user/message', time: 2, data: userMsg('u-mixed', 'hi', { rpcId: 'r-mixed', attachments: [IMG, FILE] }) } as SessionEvent),
      eventEntry(3, { type: 'user/message', time: 3, data: userMsg('u-plain', 'plain') } as SessionEvent),
    ])
    expect([...idx.messageIds]).toEqual(['u-mixed', 'u-plain'])
    expect(idx.byRpc.get(rid('r-mixed'))).toEqual([IMG, FILE])
  })

  it('resolves cross-projection watermark skew between summary-cached or earlier inbox and admitting frames', () => {
    const m1 = userMsg('m-skew-1', 'first', { rpcId: 'req-skew-1' })
    const m2 = userMsg('m-skew-2', 'second')
    const localEcho = echo('req-skew-1', 'queued', 'first')

    // 1. Stale summary-cached inbox (inboxSeq = undefined) vs newer live admitting/settled (admittingSeq = 15):
    // m1 is already settled as committed @ 15 while m2 remains genuinely queued in cached inbox.
    const cachedVsSettled = reconcileInboxDisplay(EMPTY_INBOX_DISPLAY, {
      local: localMap([{ echo: localEcho, accepted: true, seen: { seq: 10, attachments: [] } }]),
      inbox: inboxOf({ 'next-turn': [m1, m2] }),
      inboxSeq: undefined,
      admitting: admittingOf({
        settled: [{ id: m1.id, rpcId: rid('req-skew-1'), outcome: 'committed', seq: SessionSeq(15) }],
      }),
      admittingSeq: 15,
      durable: EMPTY_DURABLE_USER_INDEX,
    })
    expect(cachedVsSettled.retired).toEqual([])
    expect(cachedVsSettled.display.queue).toEqual([m2])
    expect(cachedVsSettled.display.admitting).toEqual([localEcho])

    // 2. Newer inbox frame (returnClaims at inboxSeq = 12) arriving ahead of admitting update (admittingSeq = 10):
    // m1 returned to inbox['next-turn'] at seq 12 and supersedes stale admitting/settled entries from seq <= 10,
    // including retiring a local admitted echo whose claim arrived after the out-of-order inbox@12 frame.
    const returnedVsStaleAdmitting = reconcileInboxDisplay(EMPTY_INBOX_DISPLAY, {
      local: localMap([{ echo: localEcho, accepted: true, admitted: true, idleAtStart: true }]),
      inbox: inboxOf({ 'next-turn': [m1] }),
      inboxSeq: 12,
      admitting: admittingOf({
        admitting: [m1],
        settled: [{ id: m1.id, rpcId: rid('req-skew-1'), outcome: 'committed', seq: SessionSeq(9) }],
      }),
      admittingSeq: 10,
      durable: EMPTY_DURABLE_USER_INDEX,
    })
    expect(returnedVsStaleAdmitting.retired).toEqual([
      { requestId: rid('req-skew-1'), retirement: { reason: 'observed', attachments: [] } },
    ])
    expect(returnedVsStaleAdmitting.display.queue).toEqual([m1])
    expect(returnedVsStaleAdmitting.display.admitting).toEqual([])

    // 3. First-time live projection publication emits inbox and empty admitting at the same enqueue seq:
    // the pre-claim next-turn row stays suppressed in Chat instead of flashing QueueDock.
    const sameSeqPreClaim = reconcileInboxDisplay(EMPTY_INBOX_DISPLAY, {
      local: localMap([{ echo: localEcho, accepted: true, admitted: true, idleAtStart: true }]),
      inbox: inboxOf({ 'next-turn': [m1] }),
      inboxSeq: 6,
      admitting: admittingOf({ admitting: [] }),
      admittingSeq: 6,
      durable: EMPTY_DURABLE_USER_INDEX,
    })
    expect(sameSeqPreClaim.retired).toEqual([])
    expect(sameSeqPreClaim.display.queue).toEqual([])
    expect(sameSeqPreClaim.display.admitting).toEqual([localEcho])
  })
})
