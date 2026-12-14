// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TeamProjection, TeamTaskId, TeamTaskView as TeamTask } from '@deepseek-ai/dsh-agent-team/client'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import {
  teamActivities, TeamTaskContent,
  type TeamTaskContentProps,
} from '../src/client/TeamBoard.tsx'
import { en, zh } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const SESSION = 'root-session-id' as SessionId
const WORKER = 'worker-id' as SessionId
const TASK_1 = 'task-1' as TeamTaskId
const TASK_2 = 'task-2' as TeamTaskId
const t = makeTranslate(zh, commonZh) as TeamTaskContentProps['t']

const baseTask: TeamTask = {
  id: TASK_1,
  revision: 1,
  subject: 'Implement runtime',
  description: 'Build the Team runtime',
  status: 'in_progress',
  ownerId: SESSION,
  ownerName: 'lead',
  blockedBy: [],
  writeScopes: ['src'],
  ready: false,
  writeScopeWarnings: ['write scopes overlap with task-2'],
}

function useProjectionOf(team: TeamProjection | undefined): TeamTaskContentProps['useProjection'] {
  return ((_key: 'agentTeam', selector?: (value: TeamProjection | undefined) => unknown) =>
    selector === undefined ? team : selector(team))
}

function enableTooltips(): void {
  class TooltipObserver implements ResizeObserver {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element): void {
      const size = { inlineSize: 160, blockSize: 30 }
      this.callback([{
        target, borderBoxSize: [size], contentBoxSize: [size], devicePixelContentBoxSize: [size], contentRect: new DOMRect(),
      }], this)
    }
    unobserve(): void {}
    disconnect(): void {}
  }
  vi.stubGlobal('ResizeObserver', TooltipObserver)
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })))
}

describe('teamActivities', () => {
  it('returns empty when team is undefined or disabled, and filters deleted tombstones', () => {
    expect(teamActivities(undefined, t)).toEqual([])
    expect(teamActivities({ enabled: false, tasks: [baseTask] }, t)).toEqual([])
    expect(teamActivities({ enabled: true, tasks: [{ ...baseTask, status: 'deleted' }] }, t)).toEqual([])
  })

  it('projects active, pending (ready and blocked), completed tasks, and board failures into SessionPanelActivity rows', () => {
    const { ownerId: _ownerId, ownerName: _ownerName, ...unowned } = baseTask
    const rows = teamActivities({
      enabled: true,
      tasks: [
        { ...unowned, id: 'blocked' as TeamTaskId, subject: 'Blocked', status: 'pending', ready: false, description: '' },
        { ...baseTask, id: 'pending' as TeamTaskId, subject: 'Pending', status: 'pending', ready: true },
        { ...baseTask, id: TASK_1, subject: 'Active', status: 'in_progress' },
        { ...baseTask, id: TASK_2, subject: 'Done', status: 'completed' },
        { ...baseTask, id: 'del' as TeamTaskId, subject: 'Deleted', status: 'deleted' },
      ],
      failure: 'revision is not contiguous',
    }, t)

    expect(rows.map(r => [r.id, r.status, r.time, r.action])).toEqual([
      ['blocked', 'waiting', null, { kind: 'expand' }],
      ['pending', 'waiting', null, { kind: 'expand' }],
      [TASK_1, 'running', null, { kind: 'expand' }],
      [TASK_2, 'done', null, { kind: 'expand' }],
      ['__team_failure__', 'attention', null, undefined],
    ])
    expect(rows[0]!.details).toEqual({
      title: 'Blocked',
      statusText: zh.blocked,
      description: [`负责人：${zh.unowned}`],
    })
    expect(rows[1]!.details).toEqual({
      title: 'Pending',
      statusText: zh['status.pending'],
      description: ['负责人：lead', baseTask.description],
    })
    expect(rows[4]!.text).toBe('任务记录无效：revision is not contiguous')
    expect(rows[4]!.details).toEqual({ title: '任务记录无效：revision is not contiguous' })
  })
})

describe('TeamTaskContent', () => {
  it('renders description before owner, omits empty description, falls back to ownerId or unowned, and returns null when absent', () => {
    const { ownerName: _ownerName, ...withoutName } = baseTask
    const { ownerId: _ownerId, ...unowned } = withoutName
    const team: TeamProjection = {
      enabled: true,
      tasks: [
        baseTask,
        { ...withoutName, id: TASK_2, description: '', ownerId: WORKER },
        { ...unowned, id: 't3' as TeamTaskId, description: '' },
      ],
    }
    const view = render(
      <TeamTaskContent
        {...{ itemId: TASK_1, useProjection: useProjectionOf(team), t } as TeamTaskContentProps}
      />,
    )
    const details = view.container.querySelector('[data-team-task-details]')!
    expect(details.querySelectorAll('p')).toHaveLength(2)
    expect(details.querySelector('p')?.textContent).toBe(baseTask.description)
    expect(details.querySelector('[data-team-task-owner]')?.textContent).toBe(`${zh.owner}: lead`)

    view.rerender(
      <TeamTaskContent
        {...{ itemId: TASK_2, useProjection: useProjectionOf(team), t: makeTranslate(en) as TeamTaskContentProps['t'] } as TeamTaskContentProps}
      />,
    )
    expect(view.container.querySelectorAll('p')).toHaveLength(1)
    expect(view.container.querySelector('[data-team-task-owner]')?.textContent).toBe(`${en.owner}: ${WORKER}`)

    view.rerender(
      <TeamTaskContent
        {...{ itemId: 't3', useProjection: useProjectionOf(team), t } as TeamTaskContentProps}
      />,
    )
    expect(view.container.querySelector('[data-team-task-owner]')?.textContent).toBe(`${zh.owner}: ${zh.unowned}`)

    view.rerender(
      <TeamTaskContent
        {...{ itemId: 'missing', useProjection: useProjectionOf(undefined), t } as TeamTaskContentProps}
      />,
    )
    expect(view.container.innerHTML).toBe('')
  })

  it('shows a tooltip when the owner value is clipped', () => {
    vi.useFakeTimers()
    enableTooltips()
    const ownerId = '8c0404a0-4c67-48ab-9513-50b4a755d6de' as SessionId
    const { ownerName: _ownerName, ...withoutName } = baseTask
    const team: TeamProjection = {
      enabled: true,
      tasks: [{ ...withoutName, ownerId }],
    }
    render(
      <TeamTaskContent
        {...{ itemId: TASK_1, useProjection: useProjectionOf(team), t } as TeamTaskContentProps}
      />,
    )
    const owner = screen.getByText(ownerId)
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(240)
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(80)
    fireEvent.pointerEnter(owner)
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.getByRole('tooltip').textContent).toBe(ownerId)
  })
})
