/**
 * A structural Agent whose Session answers the projection reads the sandbox-policy service and the file tools make
 * when a call carries a Session: the last `sandbox/mode` record decides the standing mode, and the header directory is
 * the Session's local workspace.
 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { type SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'

/** One record appended to the fake Session's log. */
export interface SessionRecord {
  readonly type: string
  readonly data?: Record<string, unknown>
}

/**
 * Build an Agent stub over an in-memory Session log.
 * @param cwd - the Session's local working directory.
 * @param records - records appended after the opening `turn/start`.
 * @returns an object usable wherever a tool-execution Agent is expected.
 */
export function sessionAgent(cwd: string, records: readonly SessionRecord[] = []): object {
  const id = brandString<SessionId>('sess-fs-sandbox')
  const events: Array<{ type: string; seq: ReturnType<typeof SessionSeq>; time: number; data: Record<string, unknown> }> = [
    { type: 'turn/start', seq: SessionSeq(0), time: 0, data: { turn: 1 } },
    ...records.map((record, index) => ({
      type: record.type, seq: SessionSeq(index + 1), time: index + 1, data: record.data ?? {},
    })),
  ]
  const session = {
    id,
    header: { version: 0, id, createdAt: 0, cwd, isSeeded: false },
    inheritedEventCount: SessionLogOffset(0),
    firstLiveSeq: SessionLogOffset(0),
    get seq() { return SessionLogOffset(events.length) },
    eventAt: (seq: ReturnType<typeof SessionSeq>) => events[seq],
    snapshotEvents: (fromSeq = SessionLogOffset(0), toSeqExclusive = SessionLogOffset(events.length)) =>
      events.slice(fromSeq, toSeqExclusive),
    append: (type: string, data: Record<string, unknown>) => {
      const event = { type, seq: SessionSeq(events.length), time: events.length, data }
      events.push(event)
      return event
    },
    // A projection read keys its cells by the Session's read-only data view; this log is already read-only.
    readonlyView: () => session,
  }
  return { id, session }
}
