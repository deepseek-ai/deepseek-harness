/** Session approval for explicit system input, shared by capable CUA providers. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { UserQuestionError } from '@deepseek-ai/dsh-user-questions'
import { NativeError, type NativeClient } from './native-client.ts'
import { sessionApplicationAccessDisplay } from './locales.ts'
import { systemInputControlPrompt } from './system-input-locales.ts'

/** Helper outcomes that skip Desktop activation instead of failing the approval. */
const skippedActivationCodes = new Set(['USER_ACTIVE', 'INPUT_GAP_TIMEOUT', 'DESKTOP_QUEUE_TIMEOUT', 'UNSUPPORTED'])

/**
 * Resolve the Electron application presenting this harness, when the Host runs inside one. Electron Node mode
 * identifies the Desktop shell's Host; its parent process is that application's main process.
 * @returns The parent application's process identifier, or undefined for CLI, Web, and WSL Hosts.
 */
function harnessApplicationPid(): number | undefined {
  return process.versions.electron === undefined ? undefined : process.ppid
}

/** Access is scoped to the live Session and never grants application access. */
export class SystemInputControl {
  private readonly decisions = new WeakMap<Agent, boolean | 'asking'>()

  constructor(
    private readonly ctx: Context,
    private readonly requireApproval: boolean,
    private readonly approvalTimeoutMs?: number,
  ) {}

  /**
   * Select the per-call route and any approval required before dispatch.
   * @param agent Agent owning the live Session.
   * @param requested Whether the caller explicitly requested system input.
   * @param nativeClient Native connection that activates the Desktop application before approval.
   * @returns Native pointer mode and an optional preparation that must succeed before input.
   */
  resolve(
    agent: Agent,
    requested: boolean,
    nativeClient: Pick<NativeClient, 'request'>,
  ): { useSystemInput: boolean; prepare?: (signal: AbortSignal) => Promise<void> } {
    if (!requested) return { useSystemInput: false }
    if (agent.session.header.origin === 'subagent') {
      throw new NativeError('SYSTEM_INPUT_UNAVAILABLE', 'Delegated tasks cannot control the system keyboard or mouse. Use a window-directed action or report the required system input to the main task.')
    }
    if (!this.requireApproval || this.decisions.get(agent) === true) return { useSystemInput: true }
    return { useSystemInput: true, prepare: signal => this.approve(agent, nativeClient, signal) }
  }

  /**
   * Bring the Desktop application that presents this harness to the front so the approval question is visible.
   * The native helper skips activation while the user is active; other failures stop the approval.
   */
  private async activateHarness(nativeClient: Pick<NativeClient, 'request'>, signal: AbortSignal): Promise<void> {
    const appPid = harnessApplicationPid()
    if (appPid === undefined) return
    try {
      await nativeClient.request('activateOwner', { pid: appPid }, signal)
    } catch (error) {
      if (signal.aborted) throw error
      if (error instanceof NativeError && skippedActivationCodes.has(error.code)) return
      throw error
    }
  }

  private async approve(agent: Agent, nativeClient: Pick<NativeClient, 'request'>, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    const decision = this.decisions.get(agent)
    if (decision === 'asking') throw new NativeError('SYSTEM_INPUT_PENDING', 'Wait for the outstanding system input request')
    let granted = decision
    if (granted === undefined) {
      const questions = this.ctx.get('userQuestions')
      if (!questions) throw new NativeError('SYSTEM_INPUT_APPROVAL_UNAVAILABLE', 'No human answerer is available for system input')
      const id = 'cua-system-input'
      const display = { ...systemInputControlPrompt, approve: sessionApplicationAccessDisplay.approve }
      const approve = display.approve.en
      const reject = 'Deny'
      const timeoutMs = this.approvalTimeoutMs
      this.decisions.set(agent, 'asking')
      try {
        await this.activateHarness(nativeClient, signal)
        signal.throwIfAborted()
        const result = await questions.ask({ agent, signal,
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
          questions: [{
            id, question: display.question.en, detail: display.detail.en, options: [{ label: approve }, { label: reject }],
            intent: { kind: 'approval', approve, reject, display },
          }] })
        signal.throwIfAborted()
        const [answer] = result.answers
        granted = result.answers.length === 1 && answer?.id === id && !answer.custom?.trim()
          && answer.selected.length === 1 && answer.selected[0] === approve
        this.decisions.set(agent, granted)
      } catch (error) {
        this.decisions.delete(agent)
        if (error instanceof UserQuestionError && error.code === 'ASK_CANCELLED') {
          throw new NativeError('SYSTEM_INPUT_APPROVAL_CANCELLED', 'The system input request was dismissed. Continue without system input unless the user asks to reconsider', { cause: error })
        }
        if (error instanceof UserQuestionError && error.code === 'ASK_TIMED_OUT') {
          throw new NativeError('SYSTEM_INPUT_APPROVAL_TIMED_OUT', 'The system input approval request timed out without a user response. No input was sent. Continue with non-system actions or an alternative approach, and do not re-request system input unless the user asks.', { cause: error })
        }
        throw error
      }
    }
    if (!granted) throw new NativeError('SYSTEM_INPUT_DENIED', 'The user declined system input for this session. No input was sent. Use non-system actions.')
  }
}
