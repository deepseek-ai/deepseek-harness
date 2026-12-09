// @vitest-environment jsdom
/** Recorded detail cards, conservative fallback, and standard row interactions. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ToolResultNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import { IconAgentsOutlineRegular, IconChecklistOutlineRegular, IconTerminalOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { en } from '@deepseek-ai/dsh-client-ui-conversation/src/client/locales.ts'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import { detailsCardModel, todosDetail } from '../src/client/tool/models/details-card-model.ts'
import { DetailsRow, detailsToolview } from '../src/client/tool/toolviews/details-row.tsx'
import { useDisclosure } from '@deepseek-ai/dsh-client-ui-chat/src/client/chat/use-disclosure.ts'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import { ToolDetails } from '../src/client/tool/components/ToolDetails.tsx'

const t = makeTranslate(en, commonEn)
const goal = { id: 'goal-1', revision: 2, objective: 'Ship compact cards', phase: 'active', roundsStarted: 2, maxGoalRounds: 8 }
const schedule = { id: 'schedule-1', prompt: 'Review the build', kind: 'every', everySeconds: 3600, scheduledAt: '2026-09-10T09:00:00.000Z', state: 'scheduled', deliveryMode: 'session-local' }
const task = {
  id: 'task-1', kind: 'rrule', title: 'Queue check', prompt: 'Check the queue', rrule: 'DTSTART:20260916T010000Z\nRRULE:FREQ=DAILY;BYHOUR=1',
  scheduledAt: '2026-09-16T01:00:00.000Z', target: { kind: 'session', sessionId: 'session-1' }, involvedSessionIds: ['session-1'],
  status: 'active', createdAt: '2026-09-15T00:00:00.000Z', updatedAt: '2026-09-15T00:00:00.000Z',
}
const page = { shown: 2, total: 2, limit: 100, offset: 0 }

function result(name: string, value: unknown, args = '{}'): ToolResultNode {
  return { kind: 'tool-result', seq: 10, time: 2000, callTime: 1000, callId: 'c1', name, args: PartialArguments.fromText(args), call: { name, argsRaw: args }, content: [{ type: 'text', text: JSON.stringify(value) }], isError: false, subCalls: [] }
}

afterEach(cleanup)

describe('detailsCardModel', () => {
  it('reads the recorded goal phase and activation, including blockers and absence', () => {
    const model = (value: unknown) => detailsCardModel(result('get_goal', value), t, 'en')
    expect(model({ goal, activation: 'disarmed' })?.items[0]).toEqual({ title: 'Ship compact cards', fields: [{ label: 'Status', value: 'Awaiting continuation' }, { label: 'Rounds', value: '2 / 8' }] })
    expect(model({ goal: { ...goal, phase: 'blocked', blockedReason: { code: 'agent_blocked', message: 'Needs credentials' } }, activation: 'disarmed' })?.items[0]?.fields).toContainEqual({ label: 'Blocker', value: 'Needs credentials' })
    expect(model({ goal: null })).toEqual({ items: [], empty: 'No goal' })
  })

  it('keeps all reminders and their recorded state, including one-shot and empty lists', () => {
    const model = detailsCardModel(result('schedule_list', [schedule, { ...schedule, id: 'schedule-2', kind: 'at', state: 'overdue' }, { ...schedule, id: 'schedule-3', kind: 'after', afterSeconds: 30 }]), t, 'en')
    expect(model?.items).toHaveLength(3)
    expect(model?.summary).toBe('3 automation tasks')
    expect(model?.items[0]?.fields).toContainEqual({ label: 'Repeat', value: 'Every 1 h' })
    expect(model?.items[1]?.fields).toContainEqual({ label: 'Status', value: 'Overdue, awaiting session resume' })
    expect(model?.items[2]?.fields).toContainEqual({ label: 'Repeat', value: 'Once' })
    expect(detailsCardModel(result('schedule_list', []), t, 'en')).toMatchObject({ summary: '0 automation tasks', empty: 'No automation tasks' })
    expect(detailsCardModel(result('schedule_delete', { id: 'schedule-1', deleted: true }), t, 'en')?.items[0]?.fields).toContainEqual({ label: 'Status', value: 'Deleted' })
  })

  it('reads a Host-delivered reminder set beside a recorded session-local result', () => {
    const host = { id: 'schedule-9', prompt: 'Ship the weekly report', kind: 'weekly', time: '09:00:00.000', timeZone: 'Asia/Shanghai', weekdays: [1, 3], scheduledAt: '2026-09-10T01:00:00.000Z', state: 'scheduled', deliveryMode: 'host' }
    const model = detailsCardModel(result('schedule_list', [
      host,
      { ...host, id: 'schedule-10', kind: 'daily', time: '23:00:00.000', weekdays: undefined },
      { ...host, id: 'schedule-11', kind: 'cron', expression: '*/15 9-17 * * 1-5', time: undefined, weekdays: undefined },
      schedule,
    ]), t, 'en')
    expect(model?.items).toHaveLength(4)
    expect(model?.items[0]?.fields).toContainEqual({ label: 'Repeat', value: 'Weekly on Mon, Wed at 09:00 (Asia/Shanghai)' })
    expect(model?.items[1]?.fields).toContainEqual({ label: 'Repeat', value: 'Every day at 23:00 (Asia/Shanghai)' })
    expect(model?.items[2]?.fields).toContainEqual({ label: 'Repeat', value: 'Cron */15 9-17 * * 1-5 (Asia/Shanghai)' })
    // A result recorded before the Host owned delivery stays readable.
    expect(model?.items[3]?.fields).toContainEqual({ label: 'Repeat', value: 'Every 1 h' })
    // A Host view states its stored title; the instruction is only the recorded fallback.
    const titled = detailsCardModel(result('schedule_list', [{ ...host, title: 'Weekly report' }]), t, 'en')
    expect(titled?.items[0]?.title).toBe('Weekly report')
    const untitled = detailsCardModel(result('schedule_list', [{ ...host, title: undefined }]), t, 'en')
    expect(untitled?.items[0]?.title).toBe('Ship the weekly report')
  })

  it('presents the Host task entries that the current tools return', () => {
    const view = detailsCardModel(result('schedule_view', task), t, 'en')
    expect(view?.items[0]?.title).toBe('Queue check')
    expect(view?.items[0]?.fields).toContainEqual({ label: 'Repeat', value: 'Custom' })
    expect(view?.items[0]?.fields).toContainEqual({ label: 'Status', value: 'Enabled' })
    expect(detailsCardModel(result('schedule_create', task), t, 'en')).toEqual(view)
    const paused = detailsCardModel(result('schedule_edit', { ...task, status: 'paused' }), t, 'en')
    expect(paused?.items[0]?.fields).toContainEqual({ label: 'Status', value: 'Paused' })
    const deleted = detailsCardModel(result('schedule_edit', { id: 'task-1', deleted: true }), t, 'en')
    expect(deleted?.items[0]).toEqual({ title: 'task-1', fields: [{ label: 'Status', value: 'Deleted' }] })
    const listed = detailsCardModel(result('schedule_list', { ...page, items: [task, { ...task, id: 'task-2', status: 'ended' }] }), t, 'en')
    expect(listed?.summary).toBe('2 automation tasks')
    expect(listed?.items[1]?.fields).toContainEqual({ label: 'Status', value: 'Ended' })
    expect(detailsCardModel(result('schedule_list', { ...page, items: [], shown: 0, total: 0 }), t, 'en'))
      .toMatchObject({ summary: '0 automation tasks', empty: 'No automation tasks' })
    const cron = detailsCardModel(result('schedule_view', { ...task, kind: 'cron', rrule: undefined, expression: '0 9 * * 1-5', timeZone: 'Asia/Shanghai' }), t, 'en')
    expect(cron?.items[0]?.fields).toContainEqual({ label: 'Repeat', value: t('detail.schedule.cron', { expression: '0 9 * * 1-5', zone: 'Asia/Shanghai' }) })
  })

  it('presents an in-place update by the reminder it committed', () => {
    const model = detailsCardModel(result('schedule_update', {
      ...schedule, deliveryMode: 'host', kind: 'daily', time: '10:30:00.000', timeZone: 'Asia/Shanghai', everySeconds: undefined,
    }), t, 'en')
    expect(model?.items[0]?.title).toBe('Review the build')
    expect(model?.items[0]?.fields).toContainEqual({ label: 'Repeat', value: 'Every day at 10:30 (Asia/Shanghai)' })
  })

  it.each([
    ['get_goal', { goal: { ...goal, phase: 'unknown' }, activation: 'armed' }],
    ['get_goal', { goal, activation: 'unknown' }],
    ['get_goal', { goal: { ...goal, blockedReason: {} }, activation: 'armed' }],
    ['schedule_create', { ...schedule, scheduledAt: 'invalid' }],
    ['schedule_create', { ...schedule, kind: 'unknown' }],
    ['schedule_create', { ...schedule, everySeconds: -1 }],
    ['schedule_create', { ...schedule, title: 'Recorded reminder', prompt: '' }],
    ['schedule_create', { ...schedule, deliveryMode: 'unknown' }],
    ['schedule_create', { ...schedule, state: 'unknown' }],
    ['schedule_list', [schedule, {}]],
    ['schedule_list', false],
    ['schedule_list', { code: 'corrupt_schedule_log', message: 'The session schedule log is corrupt.' }],
    ['schedule_delete', { id: 'schedule-1', deleted: false, code: 'schedule_not_found' }],
    ['schedule_delete', { code: 'persistence_uncertain', operation: 'delete', id: 'schedule-1', message: 'Persistence is uncertain.' }],
    ['schedule_update', { ...schedule, kind: 'weekly', weekdays: [0], time: '09:00:00.000', timeZone: 'UTC' }],
    ['schedule_update', { ...schedule, kind: 'cron', expression: '', timeZone: 'UTC' }],
    ['schedule_view', { id: 'task-1', code: 'schedule_not_found' }],
    ['schedule_view', { ...task, title: '' }],
    ['schedule_view', { ...task, title: '', prompt: '' }],
    ['schedule_view', { ...task, rrule: 1 }],
    ['schedule_view', { ...task, kind: undefined }],
    ['schedule_view', { ...task, scheduledAt: 1 }],
    ['schedule_view', { ...task, scheduledAt: '2026-09-16T01:00:00Z' }],
    ['schedule_view', { ...task, status: 'unknown' }],
    ['schedule_view', { ...task, rrule: 'DTSTART:20260916T010000Z' }],
    ['schedule_view', { ...task, kind: 'cron' }],
    ['schedule_edit', { id: 'task-1', code: 'schedule_conflict' }],
    ['schedule_list', { ...page, items: [task, {}] }],
    ['unknown_tool', { goal, activation: 'armed' }],
  ])('retains raw output for unsupported %s results (%j)', (name, value) => {
    expect(detailsCardModel(result(name, value), t, 'en')).toBeNull()
  })

  it('does not present an unsuccessful, partial, mixed-content, or window-truncated result as applied', () => {
    const block = result('create_goal', { goal, activation: 'armed' })
    expect(detailsCardModel({ ...block, isError: true }, t, 'en')).toBeNull()
    expect(detailsCardModel({ ...block, call: null }, t, 'en')).toBeNull()
    expect(detailsCardModel({ ...block, call: { name: 'create_goal', argsRaw: '{' } }, t, 'en')).toBeNull()
    expect(detailsCardModel({ ...block, content: [{ type: 'text', text: 'partial {' }] }, t, 'en')).toBeNull()
    expect(detailsCardModel({ ...block, content: [...block.content, { type: 'text', text: 'Extra result' }] }, t, 'en')).toBeNull()
    expect(detailsCardModel({ phase: 'start' as const, args: PartialArguments.fromText('{}'), callId: 'c1', name: 'create_goal', argsRaw: '{}', turn: 1, step: 1, time: 1000, subCalls: [] }, t, 'en')).toBeNull()
    expect(detailsCardModel({ ...block, parentCallId: 'parent' }, t, 'en')?.items[0]?.title).toBe(goal.objective)
  })
})

describe('todosDetail', () => {
  it('accepts valid to-do lists and uses the tool’s trimmed text', () => {
    expect(todosDetail({ todos: [{ content: '  Build the page  ', status: 'in_progress' }] }, t)?.items[0]).toEqual({ title: 'Build the page', status: { value: 'in_progress', label: 'In progress' }, fields: [] })
    for (const todos of [[{ content: 'x', status: 'unknown' }], [{ content: '', status: 'pending' }], [null], [{ content: 'x', status: 'pending' }, { content: ' x ', status: 'completed' }]]) {
      expect(todosDetail({ todos }, t)).toBeNull()
    }
    expect(todosDetail({ todos: [] }, t)?.empty).toBe('The to-do list is empty')
  })
})

describe('DetailsRow', () => {
  it('expands a Session message acceptance receipt and retains Inspect', () => {
    const inspect = vi.fn()
    const args = JSON.stringify({ session_id: 'session-recipient', message: 'Please review the result.' })
    const block = result('session_send_message', { message_id: 'accepted-message' }, args)
    render(<DetailsRow {...{ useDisclosure, toolName: 'session_send_message', block, inspect, t } as Parameters<typeof DetailsRow>[0]} />)
    const header = screen.getByRole('button', { expanded: false })
    expect(header.textContent).toContain('Send message')
    expect(header.textContent).toContain('session-recipient · Accepted')
    expect(screen.queryByText('accepted-message')).toBeNull()
    fireEvent.keyDown(header, { key: 'Enter' })
    expect(screen.getByText('accepted-message')).toBeTruthy()
    expect(screen.getByText('Please review the result.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Inspect' }))
    expect(inspect).toHaveBeenCalledOnce()
  })

  it('shows the full agent description above its name without a disclosure', () => {
    const description = 'Verify every construction bound. '.repeat(20)
    const block = { ...result('list_agents', null), content: [{ type: 'text' as const, text: `reviewer/checker [running] — ${description}` }] }
    const model = detailsCardModel(block, t, 'en')!
    render(<ToolDetails model={model} t={t} />)
    const name = screen.getByText('reviewer/checker')
    const title = screen.getByText(description.trim())
    expect(title.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByRole('listitem').textContent).toBe(`${description}Runningreviewer/checker`)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByRole('listitem').querySelector('svg')).toBeNull()
  })

  it('expands fields with the keyboard and keeps Inspect available', () => {
    const inspect = vi.fn()
    render(<DetailsRow {...{ useDisclosure, toolName: 'get_goal', block: result('get_goal', { goal, activation: 'armed' }), inspect, t } as Parameters<typeof DetailsRow>[0]} />)
    expect(screen.queryByText('Rounds')).toBeNull()
    fireEvent.keyDown(screen.getByRole('button', { expanded: false }), { key: 'Enter' })
    expect(screen.getByText('Rounds')).toBeTruthy()
    expect(screen.getByText('2 / 8')).toBeTruthy()
    expect(screen.queryByText('Output')).toBeNull()
    expect(screen.getByRole('button', { name: 'Inspect' }).closest('[data-inspect-scope]')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Inspect' }))
    expect(inspect).toHaveBeenCalledOnce()
  })

  it.each([
    ['subagent', 'Create subagent'],
    ['subagent_fork', 'Fork subagent'],
    ['list_subagent_models', 'List models'],
    ['session_send_message', 'Send message'],
  ])('%s uses the dual-bot agents icon and its own title', (name, title) => {
    const inspect = vi.fn()
    const expectedIcon = render(<IconAgentsOutlineRegular size={14} />).container.querySelector('svg')!.outerHTML
    const props = { useDisclosure, toolName: name, block: result(name, { timedOut: true }), inspect, t } as Parameters<typeof DetailsRow>[0]
    const view = render(<DetailsRow {...props} />)
    expect(screen.getByText(title)).toBeTruthy()
    expect(view.container.querySelector('svg')?.outerHTML).toBe(expectedIcon)
  })

  it.each(['job_list', 'job_output', 'job_kill'] as const)('%s uses the framed terminal icon while team_task_list keeps the checklist', (name) => {
    const expectedJobIcon = render(<IconTerminalOutlineRegular size={14} />).container.querySelector('svg')!.outerHTML
    const jobProps = { useDisclosure, toolName: name, block: result(name, {}), t } as Parameters<typeof DetailsRow>[0]
    const jobView = render(<DetailsRow {...jobProps} />)
    expect(jobView.container.querySelector('svg')?.outerHTML).toBe(expectedJobIcon)
    jobView.unmount()

    const expectedTaskIcon = render(<IconChecklistOutlineRegular />).container.querySelector('svg')!.outerHTML
    const taskProps = { useDisclosure, toolName: 'team_task_list', block: result('team_task_list', {}), t } as Parameters<typeof DetailsRow>[0]
    const taskView = render(<DetailsRow {...taskProps} />)
    expect(taskView.container.querySelector('svg')?.outerHTML).toBe(expectedTaskIcon)
  })

  it.each([[false, 'Wait ended'], [true, 'Wait timed out']] as const)('shows one settled wait label with the team icon (%s)', (timedOut, label) => {
    const inspect = vi.fn()
    const expectedIcon = render(<IconAgentsOutlineRegular size={14} />).container.querySelector('svg')!.outerHTML
    const view = render(<DetailsRow {...{ useDisclosure, toolName: 'wait_agent', block: result('wait_agent', { timedOut }), inspect, t } as Parameters<typeof DetailsRow>[0]} />)
    const header = screen.getByRole('button', { expanded: false })
    expect(header.textContent).toBe(label)
    expect(view.container.querySelector('svg')?.outerHTML).toBe(expectedIcon)
    fireEvent.click(header)
    expect(screen.getByRole('button', { expanded: true }).textContent).toBe(label)
    fireEvent.click(screen.getByRole('button', { name: 'Inspect' }))
    expect(inspect).toHaveBeenCalledOnce()
  })

  it('shows a running wait without appending its timeout arguments', () => {
    const block = { phase: 'start' as const, args: PartialArguments.fromText('{"timeout_ms":30000}'), callId: 'wait', name: 'wait_agent', argsRaw: '{"timeout_ms":30000}', turn: 1, step: 1, time: 1000, subCalls: [] }
    render(<DetailsRow {...{ useDisclosure, toolName: 'wait_agent', block, t } as Parameters<typeof DetailsRow>[0]} />)
    const header = screen.getByRole('button', { expanded: false })
    expect(header.textContent).toBe('Waiting for messages…')
  })

  it.each([
    ['cordis_inspect_list', {}, { providers: [] }],
    ['cordis_inspect_query', { platform: 'host', provider: 'Service', method: 'listService' }, { provider: 'Service', method: 'listService', data: {} }],
  ] as const)('keeps the %s title and details for the unified tool', (legacyName, query, value) => {
    const legacy = result(legacyName, value, JSON.stringify(query))
    const current = result('cordis_inspect', value, JSON.stringify(legacyName === 'cordis_inspect_list' ? {} : { query }))
    expect(detailsCardModel(current, t, 'en')).toEqual(detailsCardModel(legacy, t, 'en'))
    const oldView = render(
      <DetailsRow {...{ useDisclosure, toolName: legacyName, block: legacy, t } as Parameters<typeof DetailsRow>[0]} />,
    )
    const title = screen.getByRole('button', { expanded: false }).textContent
    oldView.unmount()
    render(<DetailsRow {...{ useDisclosure, toolName: 'cordis_inspect', block: current, t } as Parameters<typeof DetailsRow>[0]} />)
    expect(screen.getByRole('button', { expanded: false }).textContent).toBe(title)
  })

  it('registers the supported tool names through the scoped keyed slot', () => {
    const register = vi.fn((_spec: unknown, _component: unknown) => () => undefined)
    const inject = vi.fn((_name: string, callback: () => Iterable<() => void>) => {
      for (const dispose of callback()) dispose()
    })
    detailsToolview.apply({ slots: { inject, register } } as never)
    expect(register.mock.calls).toHaveLength(42)
    const specs = register.mock.calls.map(([spec]) => spec)
    expect(specs).toContainEqual({ name: 'tool.call.toolview', key: 'subagent_fork', locale: 'conversation' })
    expect(specs).toContainEqual({ name: 'tool.call.toolview', key: 'session_send_message', locale: 'conversation' })
    expect(specs).toContainEqual({ name: 'tool.call.toolview', key: 'cordis_inspect', locale: 'conversation' })
    expect(specs).toContainEqual({ name: 'tool.call.toolview', key: 'cordis_inspect_query', locale: 'conversation' })
    for (const key of ['schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit', 'schedule_update', 'schedule_delete']) {
      expect(specs).toContainEqual({ name: 'tool.call.toolview', key, locale: 'conversation' })
    }
  })
})
