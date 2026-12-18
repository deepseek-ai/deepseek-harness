/** Native recovery for the first fatal failure in one Desktop process. */

import { win32 } from 'node:path'
import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import { credentialsDocumentFailureOf, type CredentialsDocumentFailure, type CredentialsDocumentIssue } from '@deepseek-ai/dsh-credentials-local/document-recovery'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { CrashReportSource } from './crash-report.ts'
import { formatDesktopMessage, type DesktopMessages } from './locale.ts'
import { desktopErrorState } from './startup-error.ts'

/** Told to the next process so its welcome entry can say why no credential is stored. */
export type RecoveryRestartNotice = 'credentials-reset'

/**
 * Argument of the process a credentials reset relaunches, so its welcome entry says once why no credential is stored.
 * Every relaunch computes its arguments with {@link relaunchArguments}, which keeps it out of every later process.
 */
export const CREDENTIALS_RESET_ARGUMENT = '--credentials-reset'

/**
 * Arguments for `app.relaunch`. Electron passes the current arguments on by default, which would carry the
 * reset notice into a restart that reset nothing.
 * @param argv - `process.argv` of the current process.
 * @param notice - What the restarted application should tell the person, when this restart follows a recovery that changed their data.
 * @returns The current arguments after the executable, without the reset notice unless `notice` asks for it.
 */
export function relaunchArguments(argv: readonly string[], notice?: RecoveryRestartNotice): string[] {
  const inherited = argv.slice(1).filter(argument => argument !== CREDENTIALS_RESET_ARGUMENT)
  return notice === undefined ? inherited : [...inherited, CREDENTIALS_RESET_ARGUMENT]
}

interface RecoveryOperations {
  messages(): DesktopMessages
  show(options: MessageBoxOptions): Promise<MessageBoxReturnValue>
  stop(): Promise<void>
  disablePlugins(): Promise<void>
  exit(): void
  /** @param notice - What the restarted application should tell the person, when the recovery changed their data. */
  restart(notice?: RecoveryRestartNotice): void
  /** Reveal the credentials document in the system file manager; reject if it cannot be shown. */
  revealCredentialsDocument(path: string): Promise<void>
  /**
   * Move the credentials document aside so the next start finds an empty store.
   * Resolves with the backup path, or `undefined` when no document exists; a rejection leaves the document in place.
   */
  resetCredentials(path: string): Promise<string | undefined>
  /** Reveal an existing report in the system file manager; reject if it is no longer available. */
  revealReport(path: string): Promise<void>
  /** Persist the complete diagnostic; resolves with the file path, or `undefined` when nothing was written. */
  writeReport(error: unknown, source: CrashReportSource): Promise<string | undefined>
}

type ReportState = { kind: 'pending' } | { kind: 'failed' } | { kind: 'ready'; path: string }

/** One button of the recovery dialog; the dialog's button order is the order of its action list. */
type RecoveryAction = 'exit' | 'restart' | 'disable-plugins' | 'reveal-credentials' | 'reset-credentials' | 'retry-credentials-reset' | 'report'

/** Upper bound on waiting for the crash report before the dialog opens. */
export const CRASH_REPORT_WAIT_MS = 1_000

/** The dialog's `detail` budget in characters, within which the native message box stays readable. */
const DETAIL_BUDGET = 1200

/** Tail lines of the error kept in the dialog; the report file holds the rest. */
const DETAIL_TAIL_LINES = 8

/** At most eight error-tail lines; status, advice and truncation notice share the detail character budget.
 * The message heading has its own field.
 */
function dialogDetail(error: string, messages: DesktopMessages, reportState: ReportState, adviceText: string | undefined): string {
  const advice = adviceText === undefined ? '' : `\n\n${adviceText}`
  const report = reportLine(messages, reportState)
  const tail = error.split(/\r\n|[\n\r\u2028\u2029]/u).slice(-DETAIL_TAIL_LINES).join('\n')
  const budget = DETAIL_BUDGET - advice.length - report.length - messages.diagnosticTruncated.length - 1
  const shortened = tail.slice(-budget).replace(/^[\uDC00-\uDFFF]/u, '')
  return `${shortened === error ? error : `${messages.diagnosticTruncated}\n${shortened}`}${report}${advice}`
}

function reportLine(messages: DesktopMessages, state: ReportState): string {
  if (state.kind === 'pending') return `\n${messages.reportPending}`
  if (state.kind === 'failed') return `\n${messages.reportUnavailable}`
  return `\n${formatDesktopMessage(messages.reportWrittenTo, { path: state.path })}`
}

/** The rejection reason in the dialog's language. An entry name reaches here only after it matched its section's grammar. */
function credentialsReason(issue: CredentialsDocumentIssue, messages: DesktopMessages): string {
  switch (issue.kind) {
    case 'syntax':
      return issue.line === undefined || issue.column === undefined ? messages.credentialsReasonContent
        : formatDesktopMessage(messages.credentialsReasonSyntax, { line: String(issue.line), column: String(issue.column) })
    case 'version':
      return messages.credentialsReasonVersion
    case 'entry':
      if (issue.key !== undefined) {
        return formatDesktopMessage(messages.credentialsReasonEntry, { section: issue.section, key: JSON.stringify(issue.key) })
      }
      // An entry without a name has one that may be a secret; only its position is shown.
      if (issue.line !== undefined) {
        return formatDesktopMessage(messages.credentialsReasonEntryAt, { section: issue.section, line: String(issue.line) })
      }
      return messages.credentialsReasonContent
    case 'content':
      return messages.credentialsReasonContent
    default:
      return assertNever(issue)
  }
}

/** Where the rejected document is, why it was rejected, and the two ways out. */
function credentialsDetail(failure: CredentialsDocumentFailure, messages: DesktopMessages, reportState: ReportState): string {
  return [
    formatDesktopMessage(messages.credentialsFile, { path: failure.path }),
    formatDesktopMessage(messages.credentialsReason, { reason: credentialsReason(failure.issue, messages) }),
    '',
    messages.credentialsRecoveryAdvice,
  ].join('\n') + reportLine(messages, reportState)
}

/** The buttons of one recovery dialog as the message box receives them. */
interface RecoveryChoices {
  readonly actions: readonly RecoveryAction[]
  /** Index of the button Return presses. */
  readonly defaultId: number
  /** Index of the button Escape and the close button press. */
  readonly cancelId: number
}

/** The recovery a dialog offers: general, listener conflict, or a rejected credentials document before and after a failed reset. */
type RecoveryKind = 'general' | 'address-in-use' | 'credentials' | 'credentials-reset-failed'

/**
 * Order for `dialog.showMessageBox` of buttons listed as they appear on screen from the leading edge.
 * macOS lays an alert's buttons out from the trailing edge, so it receives them reversed.
 */
function messageBoxOrder<T>(onScreen: readonly T[]): T[] {
  return process.platform === 'darwin' ? [...onScreen].reverse() : [...onScreen]
}

/**
 * The buttons a failure offers. A rejected credentials document has no restart button: restarting with the
 * document unchanged fails the same way. Its default button resets the credentials, after a confirmation, and
 * comes first on screen; once a reset has failed that button retries it without asking again.
 * @param kind - which recovery the dialog offers.
 * @param report - whether the diagnostic report can still be retrieved.
 */
function recoveryChoices(kind: RecoveryKind, report: boolean): RecoveryChoices {
  if (kind === 'credentials' || kind === 'credentials-reset-failed') {
    const primary: RecoveryAction = kind === 'credentials' ? 'reset-credentials' : 'retry-credentials-reset'
    const onScreen: RecoveryAction[] = [primary, 'reveal-credentials']
    if (report) onScreen.push('report')
    onScreen.push('exit')
    const actions = messageBoxOrder(onScreen)
    return { actions, defaultId: actions.indexOf(primary), cancelId: actions.indexOf('exit') }
  }
  const actions: RecoveryAction[] = kind === 'address-in-use' ? ['exit', 'restart'] : ['exit', 'restart', 'disable-plugins']
  if (report) actions.push('report')
  return { actions, defaultId: 1, cancelId: 0 }
}

const ACTION_LABELS = {
  'exit': 'exitApplication',
  'restart': 'restartApplication',
  'disable-plugins': 'disableThirdPartyPlugins',
  'reveal-credentials': 'showCredentialsFile',
  'reset-credentials': 'resetCredentials',
  'retry-credentials-reset': 'retryCredentialsReset',
  'report': 'getDiagnosticReport',
} as const satisfies Record<RecoveryAction, keyof DesktopMessages>

/** Deduplicates fatal reports while keeping explicit recovery-operation failures actionable. */
export class DesktopFatalRecovery {
  private reported = false
  private reportState: ReportState = { kind: 'pending' }

  /** @param operations - Native presentation, report persistence, and application-owned shutdown operations. */
  constructor(private readonly operations: RecoveryOperations) {}

  /** Whether this process requires a native recovery action before further plugin changes. */
  get active(): boolean { return this.reported }

  /**
   * Show the first fatal error; later reports cannot replace it or open another dialog.
   * The crash report is written first, bounded by {@link CRASH_REPORT_WAIT_MS}, so the dialog can name it;
   * a slow or failed write shows its status. Retrieving a report rechecks the same write.
   *
   * A failure caused by a rejected credentials document replaces restart and the plugin recovery with
   * two actions on that document: reveal it, or move it aside after a confirmation and restart.
   * Declining the confirmation returns to the dialog with the document untouched. When moving the
   * document fails, the dialog reports that failure and its default button retries without another confirmation.
   * @param error - Fatal failure, including nested diagnostic causes.
   * @param source - Where the failure surfaced, recorded in the report.
   * @returns Completion of the user's recovery action; duplicate reports resolve immediately.
   */
  async report(error: unknown, source: CrashReportSource): Promise<void> {
    if (this.reported) return
    this.reported = true
    const messages = this.operations.messages()
    const report = this.persist(error, source)
    await this.waitForReport(report)
    const credentials = credentialsDocumentFailureOf(error)
    let detail = desktopErrorState(error).message
    let message = credentials === undefined ? messages.fatalSummary : messages.credentialsInvalidSummary
    // After a failed recovery operation the dialog shows that failure instead of the original one.
    let operationFailed = false
    for (;;) {
      const addressInUse = credentials === undefined && /\blisten EADDRINUSE\b/u.test(detail)
      let kind: RecoveryKind = 'general'
      if (addressInUse) kind = 'address-in-use'
      else if (credentials !== undefined) kind = operationFailed ? 'credentials-reset-failed' : 'credentials'
      const { actions, defaultId, cancelId } = recoveryChoices(kind, this.reportState.kind !== 'failed')
      let body: string
      if (addressInUse) body = `${messages.startupAddressInUse}${reportLine(messages, this.reportState)}`
      else if (credentials === undefined) body = dialogDetail(detail, messages, this.reportState, messages.startupReinstallAdvice)
      else if (operationFailed) body = dialogDetail(detail, messages, this.reportState, undefined)
      else body = credentialsDetail(credentials, messages, this.reportState)
      const { response } = await this.operations.show({
        type: 'error',
        title: messages.startupFailed,
        message,
        detail: body,
        buttons: actions.map(action => messages[ACTION_LABELS[action]]),
        defaultId,
        cancelId,
        noLink: true,
      })
      const action = actions[response]
      if (action === 'report') {
        await this.waitForReport(report)
        if (this.reportState.kind === 'ready') {
          try {
            await this.operations.revealReport(this.reportState.path)
            message = messages.reportShareHint
          } catch (failure) {
            console.error('dsh desktop: could not reveal crash report', failure)
            message = messages.reportRevealFailed
          }
        }
        continue
      }
      if (action === 'reveal-credentials' && credentials !== undefined) {
        try {
          await this.operations.revealCredentialsDocument(credentials.path)
        } catch (failure) {
          console.error('dsh desktop: could not reveal the credentials document', failure)
          message = messages.credentialsRevealFailed
        }
        continue
      }
      if (action === undefined || action === 'exit') {
        try { await this.operations.stop() } catch (failure) { console.error(failure) }
        this.operations.exit()
        return
      }
      const resetting = action === 'reset-credentials' || action === 'retry-credentials-reset'
      const reset = resetting && credentials !== undefined ? credentials : undefined
      // A retry repeats a reset the person has already confirmed.
      if (action === 'reset-credentials' && reset !== undefined && !await this.confirmCredentialsReset(reset, messages)) continue
      try {
        await this.operations.stop()
        if (action === 'disable-plugins') await this.operations.disablePlugins()
        // An absent document was removed by the person after the failure; nothing was reset on their behalf.
        const backup = reset === undefined ? undefined : await this.operations.resetCredentials(reset.path)
        this.operations.restart(backup === undefined ? undefined : 'credentials-reset')
        return
      } catch (failure) {
        console.error(failure)
        message = messages.recoveryOperationFailed
        detail = desktopErrorState(failure).message
        operationFailed = true
      }
    }
  }

  /**
   * Ask before moving the document aside. Cancel is the default button, so Return leaves the document alone.
   * On macOS Electron binds Escape to the `cancelId` button after binding Return to the default one, which
   * leaves an alert without a default button when the two are the same; an out-of-range `cancelId` skips
   * that binding there, and the system places the Cancel button itself. Escape then does nothing in this
   * confirmation on macOS, while Return and a click on Cancel still cancel.
   */
  private async confirmCredentialsReset(failure: CredentialsDocumentFailure, messages: DesktopMessages): Promise<boolean> {
    const { response } = await this.operations.show({
      type: 'warning',
      title: messages.resetCredentialsTitle,
      message: messages.resetCredentialsQuestion,
      // The document may sit under a Windows path while this code runs anywhere; `win32.basename` splits on both separators.
      detail: formatDesktopMessage(messages.resetCredentialsDetail, { name: win32.basename(failure.path) }),
      buttons: [messages.resetCredentialsConfirm, messages.cancel],
      defaultId: 1,
      cancelId: process.platform === 'darwin' ? -1 : 1,
      noLink: true,
    })
    return response === 0
  }

  private async persist(error: unknown, source: CrashReportSource): Promise<void> {
    try {
      const path = await this.operations.writeReport(error, source)
      this.reportState = path === undefined ? { kind: 'failed' } : { kind: 'ready', path }
    } catch (failure) {
      console.error('dsh desktop: crash report failed', failure)
      this.reportState = { kind: 'failed' }
    }
  }

  private async waitForReport(report: Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        report,
        new Promise<void>((resolve) => { timer = setTimeout(resolve, CRASH_REPORT_WAIT_MS) }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }
}
