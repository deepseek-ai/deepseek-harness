// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { JobsSnapshot, JobView, ObservedJob } from '@deepseek-ai/dsh-api-job-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  jobActivities, JobHoverCommand, JobOutputPanel,
  type JobHoverCommandProps, type JobOutputPanelProps,
} from '../src/client/JobActivityViews.tsx'
import { zh } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const SESSION = 'session' as SessionId
const t = makeTranslate(zh) as JobOutputPanelProps['t']

function job(over: Partial<JobView> = {}): JobView {
  return {
    id: 'bash-1' as JobView['id'],
    kind: 'bash',
    label: 'pnpm run build',
    status: 'running',
    startedAt: 1_700_000_000_000,
    output: { total: 0, earliest: 0 },
    ...over,
  }
}

function jobsHook(rows: readonly JobView[], observed: Readonly<Record<string, ObservedJob>> = {}) {
  const state: JobsSnapshot = { rows: rows.length > 0 ? { [SESSION]: rows } : {}, observed }
  return <T,>(select: (value: JobsSnapshot) => T): T => select(state)
}

describe('jobActivities', () => {
  it('maps each job status to SessionPanelActivity status, state-change timestamp, action, and hover template details', () => {
    const stopHandler = vi.fn(() => async () => true)
    const rows = jobActivities([
      job({ id: 'j0' as JobView['id'], kind: 'bash', status: 'running' }),
      job({ id: 'j1' as JobView['id'], kind: 'pwsh', status: 'running', progress: 'compiling' }),
      job({ id: 'j1b' as JobView['id'], kind: 'pty-send', status: 'stopping' }),
      job({ id: 'j1c' as JobView['id'], kind: 'deploy', status: 'running', label: 'deploy-release' }),
      job({ id: 'j2a' as JobView['id'], status: 'completed', exitCode: 0, finishedAt: 1_700_000_003_000, output: { total: 4, earliest: 0 } }),
      job({ id: 'j2b' as JobView['id'], status: 'completed', exitCode: 2, finishedAt: 1_700_000_003_000, output: { total: 4, earliest: 0 } }),
      job({ id: 'j2c' as JobView['id'], status: 'completed', exitCode: 3, detail: 'exit code: 3', finishedAt: 1_700_000_003_000 }),
      job({ id: 'j3' as JobView['id'], status: 'killed', detail: 'by user' }),
      job({ id: 'j3b' as JobView['id'], status: 'killed' }),
      job({ id: 'j4' as JobView['id'], status: 'failed' }),
    ], { mayKill: true, stopHandler, t })
    expect(rows[0]).toMatchObject({
      id: 'j0',
      status: 'running',
      weight: undefined,
      action: { kind: 'expand' },
      details: { title: zh['hover.title.bash'], statusText: zh['status.running'], usage: undefined },
    })
    expect(rows[1]).toMatchObject({
      id: 'j1',
      status: 'running',
      weight: undefined,
      action: { kind: 'expand' },
      details: { title: zh['hover.title.pwsh'], statusText: 'compiling', usage: undefined },
    })
    expect(rows[2]).toMatchObject({
      id: 'j1b',
      status: 'running',
      weight: undefined,
      action: { kind: 'expand' },
      onStop: undefined,
      details: { title: 'pty-send 任务', statusText: zh['status.stopping'], usage: undefined },
    })
    expect(rows[3]).toMatchObject({
      id: 'j1c',
      status: 'running',
      weight: undefined,
      action: { kind: 'expand' },
      details: { title: 'deploy 任务', statusText: zh['status.running'], usage: undefined },
    })
    expect(rows[4]).toMatchObject({
      id: 'j2a',
      status: 'done',
      weight: 0,
      time: 1_700_000_003_000,
      action: { kind: 'expand' },
      details: { title: zh['hover.title.bash'], statusText: zh['status.completed'], usage: { durationMs: 3_000 } },
    })
    expect(rows[5]).toMatchObject({
      id: 'j2b',
      status: 'failed',
      weight: 0,
      time: 1_700_000_003_000,
      action: { kind: 'expand' },
      details: { title: zh['hover.title.bash'], statusText: '退出码 2', usage: { durationMs: 3_000 } },
    })
    expect(rows[6]).toMatchObject({
      id: 'j2c',
      status: 'failed',
      weight: 0,
      time: 1_700_000_003_000,
      action: undefined,
      details: { title: zh['hover.title.bash'], statusText: 'exit code: 3', usage: { durationMs: 3_000 } },
    })
    expect(rows[7]).toMatchObject({
      id: 'j3',
      status: 'canceled',
      weight: 0,
      action: undefined,
      details: { title: zh['hover.title.bash'], statusText: 'by user', usage: { durationMs: 0 } },
    })
    expect(rows[8]).toMatchObject({
      id: 'j3b',
      status: 'canceled',
      weight: 0,
      action: undefined,
      details: { title: zh['hover.title.bash'], statusText: zh['status.killed'], usage: { durationMs: 0 } },
    })
    expect(rows[9]).toMatchObject({
      id: 'j4',
      status: 'failed',
      weight: 0,
      action: undefined,
      details: { title: zh['hover.title.bash'], statusText: zh['status.failed'], usage: { durationMs: 0 } },
    })
  })

  it('uses job description as row text and hover title when present, falling back to label and kind title', () => {
    const stopHandler = vi.fn(() => async () => true)
    const rows = jobActivities([
      job({ id: 'described' as JobView['id'], label: 'pnpm run build', description: 'Build workspace packages' }),
      job({ id: 'plain' as JobView['id'], label: 'pnpm run test' }),
    ], { mayKill: false, stopHandler, t })
    expect(rows[0]).toMatchObject({
      id: 'described',
      text: 'Build workspace packages',
      details: { title: 'Build workspace packages' },
    })
    expect(rows[1]).toMatchObject({
      id: 'plain',
      text: 'pnpm run test',
      details: { title: zh['hover.title.bash'] },
    })
  })
})

describe('JobHoverCommand', () => {
  it('renders the job command in monospace, truncating past 200 characters, and returns null when absent', () => {
    const shortJob = job({ id: 'j-short' as JobView['id'], label: 'pnpm run test' })
    const longCommand = 'x'.repeat(240)
    const longJob = job({ id: 'j-long' as JobView['id'], label: longCommand })
    const useJobs = jobsHook([shortJob, longJob])

    const shortView = render(
      <JobHoverCommand {...{ sessionId: SESSION, itemId: 'j-short', useJobs } as JobHoverCommandProps} />,
    )
    expect(shortView.container.querySelector('code[data-job-hover-command]')?.textContent).toBe('pnpm run test')
    shortView.unmount()

    const longView = render(
      <JobHoverCommand {...{ sessionId: SESSION, itemId: 'j-long', useJobs } as JobHoverCommandProps} />,
    )
    const rendered = longView.container.querySelector('code[data-job-hover-command]')?.textContent ?? ''
    expect(rendered).toBe(`${'x'.repeat(200)}…`)
    longView.unmount()

    const missingView = render(
      <JobHoverCommand {...{ sessionId: SESSION, itemId: 'missing', useJobs } as JobHoverCommandProps} />,
    )
    expect(missingView.container.innerHTML).toBe('')
  })
})

describe('JobOutputPanel', () => {
  it('opens and releases live observation on mount/unmount and renders gap, error, and terminal output', () => {
    const release = vi.fn()
    const observe = vi.fn(() => release)
    const active = job({ output: { total: 10, earliest: 0 } })
    const view = render(
      <JobOutputPanel
        {...{
          sessionId: SESSION,
          itemId: 'bash-1',
          useJobs: jobsHook([active], {
            'bash-1': { jobId: active.id, streaming: true, text: 'hello world\n', gapBefore: true, error: 'stream closed' },
          }),
          observe,
          t,
        } as JobOutputPanelProps}
      />,
    )
    expect(observe).toHaveBeenCalledExactlyOnceWith(SESSION, active.id)
    expect(screen.getByText(zh['output.gap'])).toBeTruthy()
    expect(screen.getByText(zh['output.error'].replace('{error}', 'stream closed'))).toBeTruthy()
    expect(view.container.querySelector('[data-terminal]')).not.toBeNull()
    expect(view.container.textContent).toContain('hello world')

    view.unmount()
    expect(release).toHaveBeenCalledOnce()
  })

  it('renders nothing and skips observation when the job or observed view is absent', () => {
    const observe = vi.fn(() => () => {})
    const view = render(
      <JobOutputPanel
        {...{
          sessionId: SESSION,
          itemId: 'bash-1',
          useJobs: jobsHook([job({ status: 'completed', output: { total: 0, earliest: 0 } })], {}),
          observe,
          t,
        } as JobOutputPanelProps}
      />,
    )
    expect(observe).not.toHaveBeenCalled()
    expect(view.container.innerHTML).toBe('')
  })
})
