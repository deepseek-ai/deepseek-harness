/** Host producer check for the session-query result text the Client detail specs parse. */
import { presentation } from '@deepseek-ai/dsh-tool-session-query/src/presentation.ts'
import { describe, expect, it } from 'vitest'
import { SESSION_QUERY_OUTPUT } from './session-query-output.ts'

const sessionRecord = (id: string) => ({ header: { id, createdAt: 1_000 }, live: true, persisted: true })
const sessionHit = (field: string, snippet: string) => ({
  sessionId: 's1', title: 'Session one', createdAt: 1_000,
  match: { field, seq: 2, time: 2_000, snippet, highlights: [] },
}) as never
const eventHit = (snippet: string) => ({ seq: 2 as never, field: 'tool-call' as const, time: 2_000, snippet, highlights: [] })
const title = { text: 'Session one' }

describe('session-query producer text', () => {
  it('renders session searches with their cap and coverage notes', () => {
    const pipe = sessionHit('tool-call', 'grep needle log | head')
    expect(presentation.formatSessionSearch({ items: [sessionHit('response', 'needle')], capped: true, complete: true }, new Set()))
      .toBe(SESSION_QUERY_OUTPUT.sessionSearchCapped)
    expect(presentation.formatSessionSearch({ items: [pipe], capped: false, complete: false }, new Set()))
      .toBe(SESSION_QUERY_OUTPUT.sessionSearchIncomplete)
    expect(presentation.formatSessionSearch({ items: [pipe], capped: true, complete: false }, new Set()))
      .toBe(SESSION_QUERY_OUTPUT.sessionSearchCappedIncomplete)
    expect(presentation.formatSessionSearch({ items: [], capped: false, complete: false }, new Set()))
      .toBe(SESSION_QUERY_OUTPUT.sessionSearchEmptyIncomplete)
  })

  it('renders event searches with title hits and the coverage note', () => {
    const search = (items: Parameters<typeof presentation.formatEventSearch>[2]['items'], complete: boolean) =>
      presentation.formatEventSearch('s1' as never, title, { items, capped: false, complete })
    expect(search([eventHit('needle'), { seq: null, field: 'title', time: 1_000, snippet: 'Session one', highlights: [] }], true))
      .toBe(SESSION_QUERY_OUTPUT.eventSearch)
    expect(search([eventHit('grep needle log | head')], false)).toBe(SESSION_QUERY_OUTPUT.eventSearchIncomplete)
    expect(search([], false)).toBe(SESSION_QUERY_OUTPUT.eventSearchEmptyIncomplete)
  })

  it('renders lineage traces, event traces, and event reads', () => {
    const session = sessionRecord('s1')
    const titles = new Map([
      ['s1' as never, title], ['s2' as never, { text: 'Child' }], ['s3' as never, { text: 'Grandchild' }],
    ]) as Parameters<typeof presentation.formatSessionTrace>[4]
    expect(presentation.formatSessionTrace(
      { target: session, ancestors: [], descendants: [], complete: true, root: session } as never,
      [], false, [{ record: sessionRecord('s2') as never, descendants: [{ record: sessionRecord('s3') as never, descendants: [] }] }], titles,
    )).toBe(SESSION_QUERY_OUTPUT.sessionTrace)
    expect(presentation.formatEventTrace('s1' as never, title, {
      session: { id: 's1' as never, createdAt: 1_000 } as never,
      target: { sessionId: 's1' as never, seq: 2 as never, type: 'tool/call', time: 2_000, surface: 'current' },
      replacementChain: [], replacedEventSeqs: [], sourceEventSeqs: [], derivedEventSeqs: [],
    })).toBe(SESSION_QUERY_OUTPUT.eventTrace)
    const event = { seq: 2, time: 2_000, type: 'tool/call', data: { name: 'x' } } as never
    expect(presentation.formatEventRead('s1' as never, title, {
      session: {} as never, inheritedEventCount: 0 as never, target: event,
      events: [event], startSeq: 2 as never, endSeq: 2 as never,
    })).toBe(SESSION_QUERY_OUTPUT.eventRead)
  })
})
