import { afterEach, expect, it, vi } from 'vitest'
import type { MessageBoxOptions } from 'electron'
import { CRASH_REPORT_WAIT_MS, CREDENTIALS_RESET_ARGUMENT, DesktopFatalRecovery, relaunchArguments } from '../src/fatal-recovery.ts'
import type { CrashReportSource } from '../src/crash-report.ts'
import { DesktopHostFatalError } from '../src/host-process.ts'
import { resolveDesktopLocale, type DesktopMessages } from '../src/locale.ts'
import { invalidCredentialsDocument, type CredentialsDocumentIssue } from '@deepseek-ai/dsh-credentials-local/document-recovery'

function fixture(
  locale = 'en',
  writeReport: (error: unknown, source: CrashReportSource) => Promise<string | undefined> = async () => undefined,
) {
  const choice = Promise.withResolvers<{ response: number; checkboxChecked: boolean }>()
  const stopped = Promise.withResolvers<undefined>()
  const operations = {
    messages: () => resolveDesktopLocale(locale).messages,
    show: vi.fn((_options: MessageBoxOptions) => choice.promise),
    stop: vi.fn(() => stopped.promise),
    disablePlugins: vi.fn(async () => {}),
    exit: vi.fn(),
    restart: vi.fn(),
    revealReport: vi.fn(async (_path: string) => {}),
    revealCredentialsDocument: vi.fn(async (_path: string) => {}),
    resetCredentials: vi.fn(async (path: string): Promise<string | undefined> => `${path}.bak-1797388245123`),
    writeReport: vi.fn(writeReport),
  }
  return { operations, choice, stopped, recovery: new DesktopFatalRecovery(operations) }
}

/** The dialog opens only after the report write settles, so tests wait for the first show() call. */
async function shown(operations: { show: ReturnType<typeof vi.fn> }): Promise<void> {
  await vi.waitFor(() => { expect(operations.show).toHaveBeenCalled() })
}

const REPORT_PATH = 'C:\\Users\\someone\\AppData\\Roaming\\DeepSeek Harness\\logs\\crash-2026-09-22T10-30-00-000Z-host.log'

afterEach(() => { vi.restoreAllMocks() })

it.each(['en', 'zh-CN'])('offers exit and restart for a listener conflict without a saved report in %s', async (locale) => {
  const { operations, choice, stopped, recovery } = fixture(locale)
  const pending = recovery.report(new AggregateError([
    new Error('webserver (@deepseek-ai/dsh-host-webserver): Error: listen EADDRINUSE: address already in use 127.0.0.1:19387'),
  ], 'required startup failure'), 'host')
  await shown(operations)
  const options = operations.show.mock.calls[0]![0]
  expect(options.buttons).toEqual([
    operations.messages().exitApplication, operations.messages().restartApplication,
  ])
  await expect([options.title, options.message, options.detail, ...options.buttons!].join('\n') + '\n')
    .toMatchFileSnapshot(`expected/fatal-address-in-use-${locale}.txt`)
  choice.resolve({ response: 1, checkboxChecked: false })
  stopped.resolve(undefined)
  await pending
  expect(operations.restart).toHaveBeenCalledOnce()
  expect(operations.disablePlugins).not.toHaveBeenCalled()
})

it.each(['win32', 'darwin', 'linux'] as const)('offers the same listener conflict recovery on %s', async (platform) => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
  const { operations, choice, stopped, recovery } = fixture()
  const pending = recovery.report(new Error('listen EADDRINUSE: address already in use'), 'main')
  await shown(operations)
  expect(operations.show.mock.calls[0]![0].buttons).toEqual([
    operations.messages().exitApplication, operations.messages().restartApplication,
  ])
  expect(operations.show.mock.calls[0]![0].detail).toBe(`${operations.messages().startupAddressInUse}\n${operations.messages().reportUnavailable}`)
  choice.resolve({ response: 0, checkboxChecked: false })
  stopped.resolve(undefined)
  await pending
})

it.each(['en', 'zh-CN'])('records the %s native recovery dialog', async (locale) => {
  const { operations, choice, stopped, recovery } = fixture(locale)
  const pending = recovery.report(new AggregateError([new Error('Plugin initialization failed')], 'Desktop Host failed'), 'main')
  await shown(operations)
  const options = operations.show.mock.calls[0]![0]
  await expect([options.title, options.message, options.detail, ...options.buttons!].join('\n') + '\n')
    .toMatchFileSnapshot(`expected/fatal-dialog-${locale}.txt`)
  choice.resolve({ response: 0, checkboxChecked: false })
  stopped.resolve(undefined)
  await pending
})

it('locks the first report before the dialog settles and never resets after an action', async () => {
  const { operations, choice, stopped, recovery } = fixture()
  const pending = recovery.report(new Error('first failure'), 'main')
  await shown(operations)
  await recovery.report(new Error('second failure'), 'main')
  expect(operations.show).toHaveBeenCalledOnce()
  expect(operations.show.mock.calls[0]![0].detail).toContain('first failure')
  choice.resolve({ response: 1, checkboxChecked: false })
  stopped.resolve(undefined)
  await pending
  await recovery.report(new Error('third failure'), 'main')
  expect(operations.show).toHaveBeenCalledOnce()
})

it.each([0, 1, 2])('waits for shutdown before executing choice %s', async (response) => {
  const { operations, choice, stopped, recovery } = fixture()
  const stopping = Promise.withResolvers<undefined>()
  operations.stop.mockImplementation(() => { stopping.resolve(undefined); return stopped.promise })
  const pending = recovery.report(new Error('fatal'), 'main')
  choice.resolve({ response, checkboxChecked: false })
  await stopping.promise
  expect(operations.exit).not.toHaveBeenCalled()
  expect(operations.restart).not.toHaveBeenCalled()
  expect(operations.disablePlugins).not.toHaveBeenCalled()
  stopped.resolve(undefined)
  await pending
  expect(operations.exit).toHaveBeenCalledTimes(response === 0 ? 1 : 0)
  expect(operations.restart).toHaveBeenCalledTimes(response === 0 ? 0 : 1)
  expect(operations.disablePlugins).toHaveBeenCalledTimes(response === 2 ? 1 : 0)
})

it('reports a user-requested disable failure and allows exit without restarting', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { operations, stopped, recovery } = fixture()
  operations.show.mockResolvedValueOnce({ response: 2, checkboxChecked: false })
    .mockResolvedValueOnce({ response: 0, checkboxChecked: false })
  operations.disablePlugins.mockRejectedValueOnce(new Error('profile is read-only'))
  stopped.resolve(undefined)
  await recovery.report(new Error('fatal'), 'main')
  expect(operations.show).toHaveBeenCalledTimes(2)
  expect(operations.show.mock.calls[1]![0].detail).toContain('profile is read-only')
  expect(operations.restart).not.toHaveBeenCalled()
  expect(operations.exit).toHaveBeenCalledOnce()
})

it('allows exit after shutdown cleanup fails', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { operations, choice, stopped, recovery } = fixture()
  const pending = recovery.report(new Error('fatal'), 'main')
  choice.resolve({ response: 0, checkboxChecked: false })
  stopped.reject(new Error('cleanup failed'))
  await pending
  expect(operations.exit).toHaveBeenCalledOnce()
})

it.each(['en', 'zh-CN'])('bounds long diagnostics and recovery-operation errors in %s', async (locale) => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { operations, stopped, recovery } = fixture(locale)
  operations.show.mockResolvedValueOnce({ response: 2, checkboxChecked: false })
    .mockResolvedValueOnce({ response: 0, checkboxChecked: false })
  operations.disablePlugins.mockRejectedValueOnce(new Error('read-only\n'.repeat(5000) + 'final write failure'))
  stopped.resolve(undefined)
  await recovery.report(new Error('😀'.repeat(32768) + '\nfinal backend failure'), 'main')
  for (const [options] of operations.show.mock.calls) {
    expect(options.detail!.length).toBeLessThanOrEqual(1200)
    expect(options.detail!.split('\n').length).toBeLessThanOrEqual(12)
    expect(options.detail).toContain(operations.messages().diagnosticTruncated)
    expect(options.detail).toContain(operations.messages().startupReinstallAdvice)
    expect(options.detail!.isWellFormed()).toBe(true)
  }
  expect(operations.show.mock.calls[0]![0].detail).toContain('final backend failure')
  expect(operations.show.mock.calls[1]![0].detail).toContain('final write failure')
})

it.each(['en', 'zh-CN'])('names the report file even when the error is short enough to show whole, in %s', async (locale) => {
  const { operations, choice, stopped, recovery } = fixture(locale, async () => REPORT_PATH)
  const pending = recovery.report(new Error('Desktop Host failed\nPlugin initialization failed'), 'host')
  await shown(operations)
  await vi.waitFor(() => { expect(operations.show).toHaveBeenCalledOnce() })
  expect(operations.writeReport).toHaveBeenCalledWith(expect.any(Error), 'host')
  const options = operations.show.mock.calls[0]![0]
  expect(options.detail).not.toContain(operations.messages().diagnosticTruncated)
  expect(options.detail).toContain(REPORT_PATH)
  await expect([options.title, options.message, options.detail, ...options.buttons!].join('\n') + '\n')
    .toMatchFileSnapshot(`expected/fatal-dialog-with-report-${locale}.txt`)
  choice.resolve({ response: 0, checkboxChecked: false })
  stopped.resolve(undefined)
  await pending
})

it('keeps the report line inside the detail budget when the error is long', async () => {
  const { operations, choice, stopped, recovery } = fixture('en', async () => REPORT_PATH)
  const pending = recovery.report(new Error('😀'.repeat(32768) + '\nfinal backend failure'), 'web-boot')
  await shown(operations)
  await vi.waitFor(() => { expect(operations.show).toHaveBeenCalledOnce() })
  const detail = operations.show.mock.calls[0]![0].detail!
  expect(detail.length).toBeLessThanOrEqual(1200)
  expect(detail.split('\n').length).toBeLessThanOrEqual(12)
  expect(detail.isWellFormed()).toBe(true)
  expect(detail).toContain(operations.messages().diagnosticTruncated)
  expect(detail).toContain('final backend failure')
  expect(detail).toContain(REPORT_PATH)
  expect(detail.indexOf(REPORT_PATH)).toBeLessThan(detail.indexOf(operations.messages().startupReinstallAdvice))
  choice.resolve({ response: 0, checkboxChecked: false })
  stopped.resolve(undefined)
  await pending
})

it('names the report file in the listener-conflict dialog too', async () => {
  const { operations, choice, stopped, recovery } = fixture('en', async () => REPORT_PATH)
  const pending = recovery.report(new Error('listen EADDRINUSE: address already in use 127.0.0.1:19387'), 'host')
  await shown(operations)
  await vi.waitFor(() => { expect(operations.show).toHaveBeenCalledOnce() })
  const options = operations.show.mock.calls[0]![0]
  expect(options.buttons).toHaveLength(3)
  expect(options.detail).toBe(`${operations.messages().startupAddressInUse}\n${operations.messages().reportWrittenTo.replace('{path}', REPORT_PATH)}`)
  choice.resolve({ response: 0, checkboxChecked: false })
  stopped.resolve(undefined)
  await pending
})

it('shows the dialog without a path when the report write fails or returns nothing', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  for (const writeReport of [async () => undefined, async () => { throw new Error('disk full') }]) {
    const { operations, choice, stopped, recovery } = fixture('en', writeReport)
    const pending = recovery.report(new Error('fatal'), 'main')
    await shown(operations)
    await vi.waitFor(() => { expect(operations.show).toHaveBeenCalledOnce() })
    expect(operations.show.mock.calls[0]![0].detail).toBe(`fatal\n${operations.messages().reportUnavailable}\n\n${operations.messages().startupReinstallAdvice}`)
    choice.resolve({ response: 0, checkboxChecked: false })
    stopped.resolve(undefined)
    await pending
  }
})

it('does not wait longer than the report deadline before showing the dialog', async () => {
  vi.useFakeTimers()
  try {
    const { operations, choice, stopped, recovery } = fixture('en', () => new Promise<string>(() => {}))
    const pending = recovery.report(new Error('fatal'), 'main')
    await vi.advanceTimersByTimeAsync(CRASH_REPORT_WAIT_MS - 1)
    expect(operations.show).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(operations.show).toHaveBeenCalledOnce()
    expect(operations.show.mock.calls[0]![0].detail).not.toContain('crash-')
    choice.resolve({ response: 0, checkboxChecked: false })
    stopped.resolve(undefined)
    await pending
  } finally {
    vi.useRealTimers()
  }
})

it('writes the report once for the first fatal failure and not for the recovery-failure redisplay', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { operations, stopped, recovery } = fixture('en', async () => REPORT_PATH)
  operations.show.mockResolvedValueOnce({ response: 2, checkboxChecked: false })
    .mockResolvedValueOnce({ response: 0, checkboxChecked: false })
  operations.disablePlugins.mockRejectedValueOnce(new Error('profile is read-only'))
  stopped.resolve(undefined)
  await recovery.report(new Error('fatal'), 'host')
  expect(operations.show).toHaveBeenCalledTimes(2)
  expect(operations.writeReport).toHaveBeenCalledOnce()
  expect(operations.show.mock.calls[1]![0].detail).toContain(REPORT_PATH)
})

it('reveals the saved report without stopping the Host or restarting', async () => {
  const { operations, stopped, recovery } = fixture('en', async () => REPORT_PATH)
  operations.show.mockResolvedValueOnce({ response: 3, checkboxChecked: false })
    .mockImplementationOnce(async () => {
      expect(operations.revealReport).toHaveBeenCalledWith(REPORT_PATH)
      expect(operations.stop).not.toHaveBeenCalled()
      expect(operations.restart).not.toHaveBeenCalled()
      return { response: 0, checkboxChecked: false }
    })
  stopped.resolve(undefined)
  await recovery.report(new Error('fatal'), 'host')
  expect(operations.writeReport).toHaveBeenCalledOnce()
  expect(operations.show.mock.calls[1]![0].message).toBe(operations.messages().reportShareHint)
})

it('keeps the original failure and report path when revealing the file fails', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { operations, stopped, recovery } = fixture('en', async () => REPORT_PATH)
  operations.revealReport.mockRejectedValueOnce(new Error('file removed'))
  operations.show.mockResolvedValueOnce({ response: 3, checkboxChecked: false })
    .mockResolvedValueOnce({ response: 0, checkboxChecked: false })
  stopped.resolve(undefined)
  await recovery.report(new Error('original startup failure'), 'host')
  expect(operations.show.mock.calls[1]![0]).toMatchObject({ message: operations.messages().reportRevealFailed })
  expect(operations.show.mock.calls[1]![0].detail).toContain('original startup failure')
  expect(operations.show.mock.calls[1]![0].detail).toContain(REPORT_PATH)
})

it('makes a report that finishes after the initial deadline available without rewriting it', async () => {
  vi.useFakeTimers()
  try {
    const write = Promise.withResolvers<string>()
    const { operations, choice, stopped, recovery } = fixture('en', () => write.promise)
    const pending = recovery.report(new Error('fatal'), 'host')
    await vi.advanceTimersByTimeAsync(CRASH_REPORT_WAIT_MS)
    expect(operations.show.mock.calls[0]![0].detail).toContain(operations.messages().reportPending)
    operations.show.mockResolvedValueOnce({ response: 0, checkboxChecked: false })
    write.resolve(REPORT_PATH)
    choice.resolve({ response: 3, checkboxChecked: false })
    stopped.resolve(undefined)
    await pending
    expect(operations.revealReport).toHaveBeenCalledWith(REPORT_PATH)
    expect(operations.writeReport).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
  }
})

it('does not attempt to reveal an unavailable report', async () => {
  const { operations, stopped, recovery } = fixture()
  operations.show.mockResolvedValueOnce({ response: 0, checkboxChecked: false })
  stopped.resolve(undefined)
  await recovery.report(new Error('fatal'), 'host')
  expect(operations.revealReport).not.toHaveBeenCalled()
  expect(operations.show.mock.calls[0]![0].buttons).not.toContain(operations.messages().getDiagnosticReport)
  expect(operations.show.mock.calls[0]![0].detail).toContain(operations.messages().reportUnavailable)
})

it.each(['pending', 'failed'] as const)('keeps the recovery failure visible when fetching a %s report', async (state) => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const write = Promise.withResolvers<string | undefined>()
  try {
    const { operations, stopped, recovery } = fixture('en', () => write.promise)
    stopped.resolve(undefined)
    operations.disablePlugins.mockRejectedValueOnce(new Error('profile is read-only'))
    operations.show.mockResolvedValueOnce({ response: 2, checkboxChecked: false })
      .mockImplementationOnce(async () => {
        if (state === 'failed') write.resolve(undefined)
        return { response: 3, checkboxChecked: false }
      })
      .mockResolvedValueOnce({ response: 0, checkboxChecked: false })
    const pending = recovery.report(new Error('original startup failure'), 'host')
    await vi.runAllTimersAsync()
    await pending
    expect(operations.show).toHaveBeenCalledTimes(3)
    const last = operations.show.mock.calls[2]![0]
    expect(last.message).toBe(operations.messages().recoveryOperationFailed)
    expect(last.detail).toContain('profile is read-only')
    if (state === 'failed') expect(last.buttons).not.toContain(operations.messages().getDiagnosticReport)
    expect(last.detail).toContain(state === 'pending' ? operations.messages().reportPending : operations.messages().reportUnavailable)
    expect(operations.revealReport).not.toHaveBeenCalled()
    expect(operations.writeReport).toHaveBeenCalledOnce()
  } finally {
    write.resolve(undefined)
    vi.useRealTimers()
  }
})

it.each([false, true])('keeps the original attachment when revealing after a recovery failure (reveal fails=%s)', async (revealFails) => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { operations, stopped, recovery } = fixture('en', async () => REPORT_PATH)
  const original = new Error('original startup failure')
  stopped.resolve(undefined)
  operations.disablePlugins.mockRejectedValueOnce(new Error('profile is read-only'))
  if (revealFails) operations.revealReport.mockRejectedValueOnce(new Error('file manager unavailable'))
  operations.show.mockResolvedValueOnce({ response: 2, checkboxChecked: false })
    .mockResolvedValueOnce({ response: 3, checkboxChecked: false })
    .mockResolvedValueOnce({ response: 0, checkboxChecked: false })
  await recovery.report(original, 'host')
  const last = operations.show.mock.calls[2]![0]
  expect(last.message).toBe(revealFails ? operations.messages().reportRevealFailed : operations.messages().reportShareHint)
  expect(last.detail).toContain('profile is read-only')
  expect(operations.writeReport).toHaveBeenCalledExactlyOnceWith(original, 'host')
  expect(operations.revealReport).toHaveBeenCalledExactlyOnceWith(REPORT_PATH)
})

const CREDENTIALS_PATH = 'C:\\Users\\someone\\.dsh\\.credentials.yaml'

/** The Host failure the shell receives when the credentials provider rejects its document at startup. */
function credentialsFailure(issue: CredentialsDocumentIssue = { kind: 'syntax', line: 5, column: 1 }): DesktopHostFatalError {
  const error = new DesktopHostFatalError('dsh: startup failed: 1 required plugin did not activate', undefined)
  error.cause = invalidCredentialsDocument(CREDENTIALS_PATH, issue, 'credentials-local: the Host rejected the document')
  return error
}

/** Recovery whose dialogs answer with the given button indexes in order. */
function answering(responses: readonly number[], locale = 'en') {
  const context = fixture(locale)
  for (const response of responses) context.operations.show.mockResolvedValueOnce({ response, checkboxChecked: false })
  context.stopped.resolve(undefined)
  return context
}

const dialogText = (options: MessageBoxOptions): string =>
  [options.title, options.message, options.detail, ...options.buttons!].join('\n')

/**
 * Recovery whose dialogs are answered by pressing the named buttons in order. The button is found by its
 * label, because its index depends on the platform; a dialog without that button fails the test.
 */
function pressing(labels: ReadonlyArray<keyof DesktopMessages>, locale = 'en', writeReport?: Parameters<typeof fixture>[1]) {
  const context = fixture(locale, writeReport)
  const queue = [...labels]
  context.operations.show.mockImplementation(async (options: MessageBoxOptions) => {
    const key = queue.shift()
    if (key === undefined) throw new Error(`an unexpected dialog opened: ${options.message}`)
    const response = options.buttons!.indexOf(context.operations.messages()[key])
    if (response < 0) throw new Error(`no "${key}" button among: ${options.buttons!.join(' / ')}`)
    return { response, checkboxChecked: false }
  })
  context.stopped.resolve(undefined)
  return context
}

/** The buttons of a shown dialog from the leading edge of the screen: macOS receives them reversed. */
const onScreen = (options: MessageBoxOptions): string[] =>
  process.platform === 'darwin' ? [...options.buttons!].reverse() : [...options.buttons!]

const PLATFORMS = ['win32', 'linux', 'darwin'] as const

it.each(['en', 'zh-CN'])('records the %s credentials recovery, reset confirmation, and failed reset dialogs', async (locale) => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  // The recorded button order is the order on screen, which is also what Windows receives.
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  const issues: Array<[string, CredentialsDocumentIssue]> = [
    ['syntax', { kind: 'syntax', line: 5, column: 1 }],
    ['version', { kind: 'version' }],
    ['entry with a valid name', { kind: 'entry', section: 'refs', key: 'DEEPSEEK_API_KEY' }],
    ['entry with an invalid name', { kind: 'entry', section: 'refs', line: 5, column: 3 }],
    ['content', { kind: 'content' }],
  ]
  const recorded: string[] = []
  for (const [label, issue] of issues) {
    const { operations, recovery } = pressing(['exitApplication'], locale)
    await recovery.report(credentialsFailure(issue), 'host')
    recorded.push(`--- ${label} ---`, dialogText(operations.show.mock.calls[0]![0]))
  }
  const { operations, recovery } = pressing(['resetCredentials', 'resetCredentialsConfirm', 'exitApplication'], locale)
  operations.resetCredentials.mockRejectedValueOnce(new Error('EBUSY: resource busy or locked, rename'))
  await recovery.report(credentialsFailure(), 'host')
  recorded.push('--- reset confirmation ---', dialogText(operations.show.mock.calls[1]![0]))
  recorded.push('--- failed reset ---', dialogText(operations.show.mock.calls[2]![0]))
  await expect(recorded.join('\n') + '\n').toMatchFileSnapshot(`expected/fatal-credentials-${locale}.txt`)
})

it.each(PLATFORMS)('offers the reset first and by default, and no restart, on %s', async (platform) => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
  const { operations, recovery } = pressing(['exitApplication'], 'en', async () => REPORT_PATH)
  await recovery.report(credentialsFailure(), 'host')
  const options = operations.show.mock.calls[0]![0]
  const messages = operations.messages()
  expect(onScreen(options)).toEqual([
    messages.resetCredentials, messages.showCredentialsFile, messages.getDiagnosticReport, messages.exitApplication,
  ])
  expect(options.buttons![0]).toBe(platform === 'darwin' ? messages.exitApplication : messages.resetCredentials)
  expect(options.buttons![options.defaultId!]).toBe(messages.resetCredentials)
  expect(options.buttons![options.cancelId!]).toBe(messages.exitApplication)
  expect(options.detail).not.toContain(messages.startupReinstallAdvice)
  expect(operations.resetCredentials).not.toHaveBeenCalled()
  expect(operations.restart).not.toHaveBeenCalled()
  expect(operations.exit).toHaveBeenCalledOnce()
})

it('keeps the reset first when the diagnostic report cannot be offered', async () => {
  const { operations, recovery } = pressing(['exitApplication'])
  await recovery.report(credentialsFailure(), 'host')
  const messages = operations.messages()
  expect(onScreen(operations.show.mock.calls[0]![0]))
    .toEqual([messages.resetCredentials, messages.showCredentialsFile, messages.exitApplication])
})

it('keeps the generic dialog for a Host failure that names no credentials document', async () => {
  const { operations, recovery } = answering([0])
  await recovery.report(new DesktopHostFatalError('Plugin initialization failed', undefined), 'host')
  const options = operations.show.mock.calls[0]![0]
  const messages = operations.messages()
  expect(options.buttons).toEqual([messages.exitApplication, messages.restartApplication, messages.disableThirdPartyPlugins])
  expect([options.defaultId, options.cancelId]).toEqual([1, 0])
  expect(options.message).toBe(messages.fatalSummary)
})

it('reveals the credentials document and keeps the dialog open', async () => {
  const { operations, recovery } = pressing(['showCredentialsFile', 'exitApplication'])
  await recovery.report(credentialsFailure(), 'host')
  expect(operations.revealCredentialsDocument).toHaveBeenCalledExactlyOnceWith(CREDENTIALS_PATH)
  expect(operations.show).toHaveBeenCalledTimes(2)
  expect(operations.show.mock.calls[1]![0].message).toBe(operations.messages().credentialsInvalidSummary)
  expect(operations.stop).toHaveBeenCalledOnce()
  expect(operations.exit).toHaveBeenCalledOnce()
})

it('keeps the document path visible when the file manager cannot show it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { operations, recovery } = pressing(['showCredentialsFile', 'exitApplication'])
  operations.revealCredentialsDocument.mockRejectedValueOnce(new Error('no file manager'))
  await recovery.report(credentialsFailure(), 'host')
  const options = operations.show.mock.calls[1]![0]
  expect(options.message).toBe(operations.messages().credentialsRevealFailed)
  expect(options.detail).toContain(CREDENTIALS_PATH)
})

it.each(PLATFORMS)('asks before resetting with Cancel as the default, and leaves the document untouched when declined, on %s', async (platform) => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
  const { operations, recovery } = pressing(['resetCredentials', 'cancel', 'exitApplication'])
  await recovery.report(credentialsFailure(), 'host')
  const confirmation = operations.show.mock.calls[1]![0]
  const messages = operations.messages()
  expect(confirmation.type).toBe('warning')
  expect(confirmation.buttons).toEqual([messages.resetCredentialsConfirm, messages.cancel])
  expect(confirmation.buttons![confirmation.defaultId!]).toBe(messages.cancel)
  // macOS draws no default button when Electron binds Escape to it, so no button is passed as the Escape one there.
  expect(confirmation.cancelId).toBe(platform === 'darwin' ? -1 : 1)
  expect(confirmation.detail).toContain('.credentials.yaml.bak-')
  expect(confirmation.detail).not.toContain('someone')
  expect(operations.resetCredentials).not.toHaveBeenCalled()
  expect(operations.show.mock.calls[2]![0].message).toBe(messages.credentialsInvalidSummary)
  expect(operations.restart).not.toHaveBeenCalled()
})

it('treats a confirmation closed without a button as declined', async () => {
  const { operations, stopped, recovery } = fixture()
  // macOS passes no Escape button, so a dismissal there can only report an index outside the buttons.
  const press = (key: keyof DesktopMessages) => async (options: MessageBoxOptions) =>
    ({ response: options.buttons!.indexOf(operations.messages()[key]), checkboxChecked: false })
  operations.show.mockImplementationOnce(press('resetCredentials'))
    .mockResolvedValueOnce({ response: -1, checkboxChecked: false })
    .mockImplementationOnce(press('exitApplication'))
  stopped.resolve(undefined)
  await recovery.report(credentialsFailure(), 'host')
  expect(operations.resetCredentials).not.toHaveBeenCalled()
  expect(operations.exit).toHaveBeenCalledOnce()
})

it('moves the document aside only after shutdown, then restarts with the reset notice', async () => {
  const { operations, recovery } = pressing(['resetCredentials', 'resetCredentialsConfirm'])
  const stopping = Promise.withResolvers<undefined>()
  const stopped = Promise.withResolvers<undefined>()
  operations.stop.mockImplementation(() => { stopping.resolve(undefined); return stopped.promise })
  const pending = recovery.report(credentialsFailure(), 'host')
  await stopping.promise
  expect(operations.resetCredentials).not.toHaveBeenCalled()
  stopped.resolve(undefined)
  await pending
  expect(operations.resetCredentials).toHaveBeenCalledExactlyOnceWith(CREDENTIALS_PATH)
  expect(operations.restart).toHaveBeenCalledExactlyOnceWith('credentials-reset')
})

it('restarts without a notice when the document is already gone', async () => {
  const { operations, recovery } = pressing(['resetCredentials', 'resetCredentialsConfirm'])
  operations.resetCredentials.mockResolvedValueOnce(undefined)
  await recovery.report(credentialsFailure(), 'host')
  expect(operations.restart).toHaveBeenCalledExactlyOnceWith(undefined)
})

it.each(PLATFORMS)('reports a failed reset with a retry that does not ask again, on %s', async (platform) => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
  const { operations, recovery } = pressing(['resetCredentials', 'resetCredentialsConfirm', 'retryCredentialsReset'])
  operations.resetCredentials.mockRejectedValueOnce(new Error('EBUSY: resource busy or locked, rename'))
  await recovery.report(credentialsFailure(), 'host')
  const options = operations.show.mock.calls[2]![0]
  const messages = operations.messages()
  expect(options.message).toBe(messages.recoveryOperationFailed)
  expect(options.detail).toContain('EBUSY: resource busy or locked')
  expect(options.detail).not.toContain(messages.startupReinstallAdvice)
  expect(onScreen(options)).toEqual([messages.retryCredentialsReset, messages.showCredentialsFile, messages.exitApplication])
  expect(options.buttons![options.defaultId!]).toBe(messages.retryCredentialsReset)
  expect(options.buttons![options.cancelId!]).toBe(messages.exitApplication)
  // Three dialogs in all: the retry opened no second confirmation.
  expect(operations.show).toHaveBeenCalledTimes(3)
  expect(operations.resetCredentials).toHaveBeenCalledTimes(2)
  expect(operations.restart).toHaveBeenCalledExactlyOnceWith('credentials-reset')
})

it('keeps offering the retry while the reset keeps failing, and exits without restarting', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { operations, recovery } = pressing(['resetCredentials', 'resetCredentialsConfirm', 'retryCredentialsReset', 'exitApplication'])
  operations.resetCredentials.mockRejectedValue(new Error('EBUSY: resource busy or locked, rename'))
  await recovery.report(credentialsFailure(), 'host')
  const messages = operations.messages()
  expect(onScreen(operations.show.mock.calls[3]![0])[0]).toBe(messages.retryCredentialsReset)
  expect(operations.resetCredentials).toHaveBeenCalledTimes(2)
  expect(operations.restart).not.toHaveBeenCalled()
  expect(operations.exit).toHaveBeenCalledOnce()
})

it.each([
  ['a secret-shaped string', 'sk-live-DO-NOT-SHOW'],
  ['text with a line break', 'A\nReason: forged'],
])('never shows an entry name outside the reference grammar: %s', async (_case, key) => {
  const { operations, recovery } = pressing(['exitApplication'])
  await recovery.report(credentialsFailure({ kind: 'entry', section: 'refs', key, line: 7, column: 3 }), 'host')
  const detail = operations.show.mock.calls[0]![0].detail!
  expect(detail).not.toContain(key.split('\n').at(-1))
  expect(detail).toContain(operations.messages().credentialsReasonEntryAt.replace('{section}', 'refs').replace('{line}', '7'))
})

it('falls back to the format reason for an entry with neither a name nor a position', async () => {
  const { operations, recovery } = pressing(['exitApplication'])
  await recovery.report(credentialsFailure({ kind: 'entry', section: 'records' }), 'host')
  expect(operations.show.mock.calls[0]![0].detail).toContain(operations.messages().credentialsReasonContent)
})

it('carries the reset notice into the restart that follows a reset and into no other restart', () => {
  const launched = ['/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness', '--updated']
  expect(relaunchArguments(launched, 'credentials-reset')).toEqual(['--updated', CREDENTIALS_RESET_ARGUMENT])
  // The process a reset relaunched restarts again for another reason: the notice must not follow it.
  const afterReset = [...launched, CREDENTIALS_RESET_ARGUMENT]
  expect(relaunchArguments(afterReset)).toEqual(['--updated'])
  expect(relaunchArguments(afterReset, 'credentials-reset')).toEqual(['--updated', CREDENTIALS_RESET_ARGUMENT])
  expect(relaunchArguments([launched[0]!])).toEqual([])
})
