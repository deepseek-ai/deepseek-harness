/** Localized text of bot states, platforms, readiness issues and Remote failures. */
import type { StateDotState } from '@deepseek-ai/dsh-client-ui-primitives'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { ImBotIssueView, ImBotStateView } from '../types.ts'
import type { NS } from './locales.ts'

/** The page's translator. */
export type Translate = TranslateNS<typeof NS>

/** A failure as the page shows it: a localized summary and the Host's own description, when it has one. */
export interface FailureText {
  readonly summary: string
  readonly detail: string | undefined
}

/**
 * Name of one platform.
 * @param platform - the platform id.
 * @param t - the page's translator.
 * @returns the product name, or the id of a platform the page does not know.
 */
export function platformName(platform: string, t: Translate): string {
  switch (platform) {
    case 'lark': return t('platformLark')
    case 'qq': return t('platformQq')
    default: return platform
  }
}

/**
 * Text and dot of one run state.
 * @param state - the bot's run state.
 * @param t - the page's translator.
 * @returns the state's label and the dot that marks it.
 */
export function stateText(state: ImBotStateView, t: Translate): { label: string; dot: StateDotState } {
  switch (state.kind) {
    case 'stopped': return { label: t('stateStopped'), dot: 'idle' }
    case 'unavailable': return { label: t('stateUnavailable'), dot: 'warning' }
    case 'conflict': return { label: t('stateConflict'), dot: 'error' }
    case 'starting': return { label: t('stateStarting'), dot: 'ongoing' }
    case 'failed': return { label: t('stateFailed', { error: state.error }), dot: 'error' }
    case 'running':
      if (state.status === 'online') return { label: t('stateOnline'), dot: 'done' }
      if (state.status === 'offline') return { label: t('stateOffline'), dot: 'warning' }
      return { label: t('stateConnecting'), dot: 'ongoing' }
    /* v8 ignore next -- the switch covers every state kind */
    default: return assertNever(state, 'IM bot state')
  }
}

/**
 * Title of one readiness issue.
 * @param issue - the platform's issue.
 * @param t - the page's translator.
 * @returns localized text for the codes the Feishu / Lark and QQ platforms document, else the platform's message.
 */
export function issueText(issue: ImBotIssueView, t: Translate): string {
  switch (issue.code) {
    case 'credentials': return t('issueCredentials')
    case 'unpublished': return t('issueUnpublished')
    case 'scopes': return t('issueScopes')
    case 'events': return t('issueEvents')
    case 'callbacks': return t('issueCallbacks')
    default: return issue.message
  }
}

function codeOf(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined
}

/**
 * Platform reason of a failed provisioning run.
 * @param error - the run's failure.
 * @returns the reason, e.g. `expired`, or undefined for another failure.
 */
export function provisionReason(error: unknown): string | undefined {
  if (codeOf(error) !== 'imConnector/provision-failed' || !(error instanceof Error) || !('details' in error)) return undefined
  const { details } = error
  return typeof details === 'object' && details !== null && 'reason' in details && typeof details.reason === 'string'
    ? details.reason : undefined
}

/**
 * Text of one failed action.
 * @param error - what the action threw.
 * @param t - the page's translator.
 * @returns the localized summary of the failure code and the Host's description.
 */
export function failureText(error: unknown, t: Translate): FailureText {
  const detail = error instanceof Error && error.message !== '' ? error.message : undefined
  switch (codeOf(error)) {
    case 'imConnector/configuration': return { summary: t('errorConfiguration'), detail }
    case 'imConnector/conflict': return { summary: t('errorConflict'), detail }
    case 'imConnector/not-found': return { summary: t('errorNotFound'), detail }
    case 'imConnector/unavailable': return { summary: t('errorUnavailable'), detail }
    case 'imConnector/provision-failed': {
      const reason = provisionReason(error)
      if (reason === 'expired') return { summary: t('errorExpired'), detail: undefined }
      if (reason === 'denied') return { summary: t('errorDenied'), detail: undefined }
      return { summary: t('errorProvision'), detail }
    }
    default: return { summary: t('errorGeneric'), detail }
  }
}
