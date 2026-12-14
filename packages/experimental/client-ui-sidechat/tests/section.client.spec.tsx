// @vitest-environment jsdom
/** Side conversation activity projection and island icon tests. */
import { describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { sidechatActivities, SidechatActivityIcon, sidechatDotState } from '../src/client/section.tsx'

function side(id: string, updatedAt: number, extra: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: id as SessionId,
    displayTitle: `Title ${id}`,
    running: false,
    retainedBy: {},
    blank: false,
    updatedAt,
    ...extra,
  }
}

describe('sidechatActivities', () => {
  it('resolves warning, ongoing, and idle dot states across live status and summary fallbacks', () => {
    expect(sidechatDotState(undefined, false)).toBe('idle')
    expect(sidechatDotState(undefined, true)).toBe('ongoing')
    expect(sidechatDotState({ running: false, pendingInteraction: { kind: 'approval' } } as never, false)).toBe('warning')
    expect(sidechatDotState({ running: false, pendingInteraction: { kind: 'custom-other' } } as never, true)).toBe('idle')
  })

  it('renders the 16px activity icon for the Session island', () => {
    const iconView = render(<SidechatActivityIcon />)
    const svg = iconView.container.querySelector('svg')!
    expect(svg.getAttribute('data-icon')).toBe('dsw-icon-queue-outline-regular')
    expect(svg.getAttribute('width')).toBe('16')
    iconView.unmount()
  })

  it('returns empty without side conversations or without a projection', () => {
    const openHandler = vi.fn(() => () => {})
    expect(sidechatActivities({}, {}, new Map(), 'unprojected' as SessionId, openHandler)).toEqual([])
    expect(sidechatActivities(
      { ['main' as SessionId]: { state: 'ready', error: null, values: {} } },
      {},
      new Map(),
      'main' as SessionId,
      openHandler,
    )).toEqual([])
  })

  it('projects resolved unarchived side conversations with live status override, pending attention, details, and goto action', () => {
    const open = vi.fn()
    const openHandler = (id: SessionId) => () => { open(id) }
    const s1 = 's1' as SessionId
    const s2 = 's2' as SessionId
    const s3 = 's3' as SessionId
    const archived = 'archived' as SessionId
    const missing = 'missing' as SessionId
    const byId: SessionListState['byId'] = {
      [s1]: side('s1', 10, { running: false, title: 'Stored s1' }),
      [s2]: side('s2', 20, { running: true }),
      [s3]: side('s3', 30, { running: true }),
      [archived]: side('archived', 40, { running: false }),
    }
    const projections: SessionListState['projectionsBySession'] = {
      ['main' as SessionId]: { state: 'ready', error: null, values: { sideConversations: [s1, missing, s2, s3, archived] } },
    }
    const statuses: SessionStatusSnapshot = new Map([
      [s1, { running: true } as never],
      [s2, { running: false } as never],
      [s3, { running: true, pendingInteraction: { kind: 'approval' } } as never],
    ])
    const rows = sidechatActivities(projections, byId, statuses, 'main' as SessionId, openHandler, [archived])
    expect(rows).toHaveLength(3)
    expect(rows[0]).toMatchObject({
      id: 's1',
      status: 'running',
      text: 'Title s1',
      time: 10,
      action: { kind: 'goto' },
      contextMenu: { kind: 'sidechat', value: { sessionId: s1, title: 'Stored s1', displayTitle: 'Title s1' } },
      details: { title: 'Title s1' },
    })
    expect(rows[1]).toMatchObject({
      id: 's2',
      status: 'done',
      text: 'Title s2',
      time: 20,
      action: { kind: 'goto' },
      contextMenu: { kind: 'sidechat', value: { sessionId: s2, title: '', displayTitle: 'Title s2' } },
      details: { title: 'Title s2' },
    })
    expect(rows[2]).toMatchObject({
      id: 's3',
      status: 'attention',
      text: 'Title s3',
      time: 30,
      action: { kind: 'goto' },
      details: { title: 'Title s3' },
    })
    if (rows[0]!.action?.kind === 'goto') rows[0]!.action.onClick()
    expect(open).toHaveBeenCalledExactlyOnceWith('s1')
  })
})
