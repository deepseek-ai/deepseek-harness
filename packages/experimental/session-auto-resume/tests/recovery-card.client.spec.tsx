// @vitest-environment jsdom
/** The recovery card asks for decisions, waits for the next frame after one, and reports progress and earlier restarts. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { LocaleSnapshot } from '@deepseek-ai/dsh-client-locale/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { RecoveryCard } from '../src/client/RecoveryCard.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import type { SessionAutoResumeItem, SessionAutoResumeRunId, SessionAutoResumeView } from '../src/types.ts'

afterEach(cleanup)

const sid = (id: string): SessionId => brandString<SessionId>(id)
const item = (id: string, status: SessionAutoResumeItem['status'], extra: Partial<SessionAutoResumeItem> = {}): SessionAutoResumeItem =>
  ({ sessionId: sid(id), status, ...extra })
const view = (items: SessionAutoResumeItem[], extra: Partial<SessionAutoResumeView> = {}): SessionAutoResumeView =>
  ({ previousRun: 'settled', selectionLimit: 10, items, earlierRuns: [], ...extra })

function show(initial: SessionAutoResumeView | null, dictionary: Record<string, string> = en, active = 'en') {
  const store = createSnapshotStore<SessionAutoResumeView | null>(initial)
  const locale = createSnapshotStore<LocaleSnapshot>({ active, locales: [], revision: 0 })
  const accepted = { value: true }
  const decide = vi.fn(() => Promise.resolve(accepted.value))
  const openSession = vi.fn()
  render(<RecoveryCard useAutoResume={bindSnapshotSelector(store)} useLocale={bindSnapshotSelector(locale)}
    decide={decide} openSession={openSession} t={makeTranslate(dictionary)} />)
  return { store, decide, openSession, accepted }
}

const checkbox = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name })
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const status = () => screen.getByRole('status').textContent

describe('nothing to show', () => {
  it.each([null, view([])])('renders nothing for %j', (value) => {
    show(value)
    expect(screen.queryByRole('region')).toBeNull()
  })
})

describe('decisions', () => {
  it('submits selected and deselected Sessions, waits for the next frame, then focuses the card', async () => {
    const value = view([item('a', 'awaiting-decision', { title: 'Alpha' }), item('b', 'awaiting-decision')], { previousRun: 'unsettled' })
    const run = show(value)
    expect(screen.getByRole('heading').textContent).toBe('2 sessions were interrupted by a restart')
    expect(status()).toBe('2 sessions were interrupted by a restart')
    expect(screen.getByText('The app quit soon after it last started, so sessions were not continued automatically. Choose which to continue.')).not.toBeNull()
    expect(checkbox('Select all').checked).toBe(true)
    fireEvent.click(checkbox('Untitled session'))
    expect(checkbox('Select all').checked).toBe(false)
    expect(checkbox('Select all').indeterminate).toBe(true)
    fireEvent.click(checkbox('Select all'))
    expect(checkbox('Untitled session').checked).toBe(true)
    fireEvent.click(checkbox('Select all'))
    expect(button('Continue selected (0)').disabled).toBe(true)
    fireEvent.click(checkbox('Alpha'))
    await act(async () => { fireEvent.click(button('Continue selected (1)')) })
    expect(run.decide).toHaveBeenLastCalledWith({ resume: ['a'], dismiss: ['b'] })
    expect(button('Continue selected (1)').disabled).toBe(true)
    expect(button("Don't continue").disabled).toBe(true)
    // The selection survives until the Host's next frame replaces the question.
    expect(checkbox('Untitled session').checked).toBe(false)
    act(() => { run.store.set({ ...value }) })
    expect(button("Don't continue").disabled).toBe(false)
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Session recovery' }))
    await act(async () => { fireEvent.click(button("Don't continue")) })
    expect(run.decide).toHaveBeenLastCalledWith({ resume: [], dismiss: ['a', 'b'] })
  })

  it('enables its controls again and keeps the selection when the Host refuses a decision', async () => {
    const run = show(view([item('a', 'awaiting-decision', { title: 'Alpha' }), item('b', 'awaiting-decision', { title: 'Beta' })]))
    run.accepted.value = false
    fireEvent.click(checkbox('Beta'))
    await act(async () => { fireEvent.click(button('Continue selected (1)')) })
    expect(run.decide).toHaveBeenCalledWith({ resume: ['a'], dismiss: ['b'] })
    expect(button('Continue selected (1)').disabled).toBe(false)
    expect(button("Don't continue").disabled).toBe(false)
    expect(checkbox('Beta').checked).toBe(false)
    await act(async () => { fireEvent.click(button('Continue selected (1)')) })
    expect(run.decide).toHaveBeenLastCalledWith({ resume: ['a'], dismiss: ['b'] })
  })

  it('omits Select all for a single Session and disables continuing when it is unchecked', () => {
    show(view([item('a', 'awaiting-decision', { title: 'Alpha' })]))
    expect(screen.getByRole('heading').textContent).toBe('1 session was interrupted by a restart')
    expect(screen.getByText('The model in each continued session is told about the restart.')).not.toBeNull()
    expect(screen.queryByRole('checkbox', { name: 'Select all' })).toBeNull()
    fireEvent.click(checkbox('Alpha'))
    expect(button('Continue selected (0)').disabled).toBe(true)
  })

  it('offers only continue-all or no-continue above the selection limit', async () => {
    const items = Array.from({ length: 200 }, (_, index) => item(`s${String(index)}`, 'awaiting-decision', { title: `Session ${String(index)}` }))
    const run = show(view(items, { previousRun: 'unsettled' }))
    expect(screen.getByRole('heading').textContent).toBe('200 sessions were interrupted by a restart')
    expect(screen.getByText('With this many sessions, you can only continue all or none.')).not.toBeNull()
    expect(screen.queryAllByRole('checkbox')).toEqual([])
    expect(screen.queryByText('Session 0')).toBeNull()
    await act(async () => { fireEvent.click(button('Continue all')) })
    expect(run.decide).toHaveBeenLastCalledWith({ resume: items.map(entry => entry.sessionId), dismiss: [] })
    expect(button('Continue all').disabled).toBe(true)
  })

  it('lists exactly the selection limit one by one', () => {
    show(view(Array.from({ length: 10 }, (_, index) => item(`s${String(index)}`, 'awaiting-decision'))))
    expect(screen.getAllByRole('checkbox')).toHaveLength(11)
    expect(screen.queryByRole('button', { name: 'Continue all' })).toBeNull()
  })
})

describe('progress', () => {
  it('shows running progress and opens a listed Session', () => {
    const run = show(view([item('b', 'queued'), item('c', 'resuming', { title: 'Gamma' }), item('d', 'resumed')]))
    expect(screen.getByRole('heading').textContent).toBe('Continuing sessions 1/3')
    expect(status()).toBe('Continuing sessions 1/3')
    const bar = screen.getByRole('progressbar')
    expect(bar.getAttribute('aria-valuenow')).toBe('1')
    expect(bar.getAttribute('aria-valuemax')).toBe('3')
    expect(screen.getAllByText(/^(Waiting|Continuing|Continued)$/u).map(node => node.textContent)).toEqual(['Waiting', 'Continuing', 'Continued'])
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
    fireEvent.click(button('Open session: Gamma'))
    expect(run.openSession).toHaveBeenCalledWith('c')
  })

  it.each([
    [[item('a', 'resumed')], 'Continued 1 session'],
    [[item('a', 'resumed'), item('b', 'resumed')], 'Continued 2 sessions'],
    [[item('a', 'resumed'), item('b', 'failed', { error: 'not found' })], '1 of 2 sessions continued, 1 failed'],
  ])('summarizes settled progress without a bar and closes it', async (items, heading) => {
    const run = show(view(items))
    expect(screen.getByRole('heading').textContent).toBe(heading)
    expect(screen.queryByRole('progressbar')).toBeNull()
    await act(async () => { fireEvent.click(button('Close')) })
    expect(run.decide).toHaveBeenCalledWith({ resume: [], dismiss: items.map(entry => entry.sessionId) })
  })

  it('focuses the progress heading once a decision moves Sessions into progress', async () => {
    const run = show(view([item('a', 'awaiting-decision', { title: 'Alpha' })]))
    await act(async () => { fireEvent.click(button('Continue selected (1)')) })
    act(() => { run.store.set(view([item('a', 'queued', { title: 'Alpha' })])) })
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Continuing sessions 0/1' }))
  })

  it.each([
    [{ error: 'busy', errorCode: 'session/agent-busy' }, 'The session is busy. Try continuing it later.'],
    [{ error: 'held', errorCode: 'session/writer-held' }, 'Another instance of the app is using this session.'],
    [{ error: 'internal failure', errorCode: 'gateway/internal' }, 'Could not continue: internal failure'],
    [{ error: 'restore exploded' }, 'Could not continue: restore exploded'],
    [{}, 'Could not continue: '],
  ])('describes a failed Session with its localized reason (%j)', (failure, reason) => {
    show(view([item('a', 'failed', failure)]))
    expect(screen.getByText('Failed')).not.toBeNull()
    const title = button('Open session: Untitled session')
    expect(document.getElementById(title.getAttribute('aria-describedby')!)?.textContent).toBe(reason)
  })

  it('notes a continued Session whose message may not have been saved', () => {
    show(view([item('a', 'resumed', { error: 'unacknowledged', errorCode: 'SESSION_AUTO_RESUME_UNFLUSHED' }), item('b', 'resumed')]))
    expect(screen.getByRole('heading').textContent).toBe('Continued 2 sessions')
    const [noted, plain] = screen.getAllByRole('button', { name: 'Open session: Untitled session' })
    expect(document.getElementById(noted!.getAttribute('aria-describedby')!)?.textContent).toBe('The continuation message may not have been saved.')
    expect(plain?.hasAttribute('aria-describedby')).toBe(false)
  })
})

describe('earlier restarts', () => {
  it('shows each unclosed earlier report with its own Close and formats its time in the active language', async () => {
    const earlierRuns = [
      { runId: brandString<SessionAutoResumeRunId>('r1'), startedAt: Date.UTC(2026, 9, 1, 10), items: [{ sessionId: sid('a'), title: 'Alpha', status: 'resumed' as const }, { sessionId: sid('b'), status: 'failed' as const, error: 'gone' }] },
      { runId: brandString<SessionAutoResumeRunId>('r2'), startedAt: Date.UTC(2026, 9, 1, 11), items: [{ sessionId: sid('c'), status: 'resumed' as const }] },
    ]
    const run = show(view([], { earlierRuns }))
    const headings = screen.getAllByRole('heading').map(node => node.textContent)
    const time = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(earlierRuns[0]!.startedAt)
    expect(headings[0]).toBe(`Restart at ${time}`)
    expect(headings).toHaveLength(2)
    expect(status()).toBe('')
    expect(screen.getByText('1 of 2 sessions continued, 1 failed')).not.toBeNull()
    expect(screen.getByText('Continued 1 session')).not.toBeNull()
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[1]!) })
    expect(run.decide).toHaveBeenLastCalledWith({ resume: [], dismiss: [], acknowledge: ['r2'] })
    act(() => { run.store.set(view([], { earlierRuns: [earlierRuns[0]!] })) })
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Session recovery' }))
    fireEvent.click(button('Open session: Alpha'))
    expect(run.openSession).toHaveBeenCalledWith('a')
  })

  it('formats a Chinese restart time with the zh-CN calendar', () => {
    const startedAt = Date.UTC(2026, 9, 1, 10)
    show(view([], { earlierRuns: [{ runId: brandString<SessionAutoResumeRunId>('r1'), startedAt, items: [{ sessionId: sid('a'), status: 'resumed' }] }] }), zh, 'zh')
    const time = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(startedAt)
    expect(screen.getByRole('heading').textContent).toBe(`${time} 重启后的恢复`)
  })
})

describe('locales', () => {
  it('renders both sections together in Chinese', () => {
    show(view([item('a', 'awaiting-decision'), item('b', 'resuming')]), zh, 'zh')
    expect(screen.getAllByRole('heading').map(node => node.textContent)).toEqual(['1 个会话因重启中断', '正在继续会话 0/1'])
  })

  it('keeps every dictionary complete and every placeholder intact', () => {
    const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/gu)].map(match => match[1]).sort()
    for (const dictionary of [en, ja, es, fr, de, ru, pt]) {
      expect(Object.keys(dictionary).sort()).toEqual(Object.keys(zh).sort())
      for (const [key, text] of Object.entries(dictionary)) {
        expect(placeholders(text), key).toEqual(placeholders(zh[key as keyof typeof zh]))
      }
    }
  })
})
