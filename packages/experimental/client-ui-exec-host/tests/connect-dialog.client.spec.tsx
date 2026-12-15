// @vitest-environment jsdom
/** The connection dialog's running, failed, and action states. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, expect, it, vi } from 'vitest'
import { ExecHostConnectDialog, type ExecHostConnectDialogProps } from '../src/client/ExecHostConnectDialog.tsx'
import type { Opening } from '../src/client/host-connection.ts'
import { en, type ExecHostLocaleKey } from '../src/client/locales.ts'

afterEach(cleanup)

function fill(text: string, params?: Record<string, string>): string {
  return Object.entries(params ?? {}).reduce<string>((value, [name, replacement]) => value.replaceAll(`{${name}}`, replacement), text)
}

const t = ((key: ExecHostLocaleKey, params?: Record<string, string>): string => fill(en[key], params)) as ExecHostConnectDialogProps['t']
const HOST = 'Build host'

function renderDialog(opening: Partial<Opening> = {}) {
  const onRetry = vi.fn()
  const onCancel = vi.fn()
  render(
    <ExecHostConnectDialog
      opening={{ host: { handle: 'build', displayName: HOST }, logs: [], ...opening }}
      onRetry={onRetry} onCancel={onCancel} t={t}
    />,
  )
  return { onRetry, onCancel }
}

it('waits with an empty bar and an empty log before the first report, then cancels', () => {
  const { onCancel, onRetry } = renderDialog()
  const dialog = screen.getByRole('dialog', { name: fill(en.connectTitle, { host: HOST }) })
  expect(dialog.textContent).toContain(en.connectHint)
  expect(screen.getByRole('status').textContent).toBe(en.connectWaiting)
  expect(screen.getByRole<HTMLProgressElement>('progressbar', { name: en.connectWaiting }).value).toBe(0)
  expect(within(screen.getByRole('region', { name: en.connectLogTitle })).getByText(en.connectLogTitle)).toBeTruthy()
  expect(dialog.querySelector('pre')?.textContent).toBe('')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('button', { name: en.connectRetry })).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: en.cancel }))
  fireEvent.click(screen.getByRole('button', { name: en.close }))
  expect(onCancel).toHaveBeenCalledOnce()
  expect(onRetry).not.toHaveBeenCalled()
})

it('names the entered stage on the bar and lists the log in a copyable block', () => {
  renderDialog({ stage: 'daemon', logs: ['first line', 'warn: slow line'] })
  const dialog = screen.getByRole('dialog', { name: fill(en.connectTitle, { host: HOST }) })
  expect(screen.getByRole('status').textContent).toBe(en['stage.daemon'])
  const bar = screen.getByRole<HTMLProgressElement>('progressbar', { name: en['stage.daemon'] })
  expect([bar.value, bar.max]).toEqual([3, 6])
  expect(dialog.querySelector('pre')?.textContent).toBe('first line\nwarn: slow line')
  expect(screen.getByRole('button', { name: en.logCopy })).toBeTruthy()
  expect(screen.getByRole('button', { name: en.logWrap })).toBeTruthy()
})

it.each([
  [new RemoteError('execHostOption/unavailable', 'closed', { host: 'build', reason: 'sshHostKeyUntrusted' }), en.sshHostKeyUntrusted],
  [new RemoteError('execHostOption/unavailable', 'closed', { host: 'build' }), en.connectFailedBody],
  [new RemoteError('execHostOption/unknown-host', 'unknown', { handle: 'build' }), en.invalidSelection],
  [new RemoteError('gateway/internal', 'internal', {}), en.connectFailedBody],
])('replaces the progress of a failed connection with its localized reason and keeps the log (%s)', (failure, message) => {
  const { onRetry } = renderDialog({ failure, stage: 'node', logs: ['error: diagnostic'] })
  const dialog = screen.getByRole('dialog', { name: fill(en.connectFailedTitle, { host: HOST }) })
  expect(screen.getByRole('alert').textContent).toBe(fill(message, { host: HOST }))
  expect(dialog.querySelector('pre')?.textContent).toBe('error: diagnostic')
  expect(screen.queryByRole('progressbar')).toBeNull()
  expect(screen.queryByRole('status')).toBeNull()
  expect(dialog.textContent).not.toContain(en.connectHint)
  const retry = screen.getByRole('button', { name: en.connectRetry })
  retry.focus()
  fireEvent.click(retry)
  expect(onRetry).toHaveBeenCalledOnce()
  // The running state removes Retry, so the keyboard moves to the button that stays.
  expect(document.activeElement).toBe(screen.getByRole('button', { name: en.cancel }))
})
