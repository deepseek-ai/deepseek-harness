/** Localized text of bot states, platforms, access, answering agents, readiness issues and Remote failures. */
import type { StateDotState } from '@deepseek-ai/dsh-client-ui-primitives'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { ImBotIssueView, ImBotStateView, ImBotView } from '../types.ts'
import type { ImConnectorKey, NS } from './locales.ts'

/** The page's translator. */
export type Translate = TranslateNS<typeof NS>

/** Dictionary key of one failure summary. */
export type FailureKey = Extract<ImConnectorKey, `error${string}`>

/** A failure as a dialog shows it: a localized summary and, for an unrecognized failure, the Host's description. */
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
 * One-line description of a platform on its choice card.
 * @param platform - the platform id.
 * @param t - the page's translator.
 * @returns who the platform suits.
 */
export function platformDescription(platform: string, t: Translate): string {
  switch (platform) {
    case 'lark': return t('platformLarkDescription')
    case 'qq': return t('platformQqDescription')
    default: return t('platformOtherDescription')
  }
}

/**
 * What the user does with the platform's QR code. The page writes these itself instead of showing the platform's
 * English notice.
 * @param platform - the platform id.
 * @param t - the page's translator.
 * @returns the scan instruction.
 */
export function scanInstruction(platform: string, t: Translate): string {
  switch (platform) {
    case 'lark': return t('scanLark')
    case 'qq': return t('scanQq')
    default: return t('scanOther')
  }
}

/**
 * Text and dot of one run state.
 * @param state - the bot's run state.
 * @param t - the page's translator.
 * @returns the state's label and the dot that marks it; a failure's reason is shown separately.
 */
export function stateText(state: ImBotStateView, t: Translate): { label: string; dot: StateDotState } {
  switch (state.kind) {
    case 'stopped': return { label: t('stateStopped'), dot: 'idle' }
    case 'unavailable': return { label: t('stateUnavailable'), dot: 'warning' }
    case 'conflict': return { label: t('stateConflict'), dot: 'error' }
    case 'starting': return { label: t('stateStarting'), dot: 'ongoing' }
    case 'failed': return { label: t('stateFailed'), dot: 'error' }
    case 'running':
      if (state.status === 'online') return { label: t('stateOnline'), dot: 'done' }
      if (state.status === 'offline') return { label: t('stateOffline'), dot: 'warning' }
      return { label: t('stateConnecting'), dot: 'ongoing' }
    /* v8 ignore next -- the switch covers every state kind */
    default: return assertNever(state, 'IM bot state')
  }
}

/**
 * Who may talk to one bot.
 * @param bot - the bot.
 * @param t - the page's translator.
 * @returns anyone, only its creator, or only the allowed users and chats.
 */
export function accessText(bot: ImBotView, t: Translate): string {
  const { users, chats } = bot.access
  if (users.length === 0 && chats.length === 0) return t('accessAnyone')
  if (chats.length === 0 && users.length === 1 && bot.owner !== undefined && users[0] === bot.owner) return t('accessOwner')
  return t('accessLimited')
}

/**
 * Which agent answers one bot.
 * @param bot - the bot.
 * @param defaultDispatch - whether the IM host has a default dispatcher.
 * @param t - the page's translator.
 * @returns the bot's own preset and model, the default IM agent, or none.
 */
export function agentText(bot: ImBotView, defaultDispatch: boolean, t: Translate): string {
  const { dispatch } = bot.access
  if (dispatch !== undefined) return t('agentOwn', { preset: dispatch.agentPreset, model: `${dispatch.provider}/${dispatch.model}` })
  return t(defaultDispatch ? 'agentDefault' : 'agentNone')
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
 * Summary key of one failed action.
 * @param error - what the action threw.
 * @returns the key of the failure code's summary, or the generic one.
 */
export function failureKey(error: unknown): FailureKey {
  switch (codeOf(error)) {
    case 'imConnector/configuration': return 'errorConfiguration'
    case 'imConnector/conflict': return 'errorConflict'
    case 'imConnector/not-found': return 'errorNotFound'
    case 'imConnector/unavailable': return 'errorUnavailable'
    case 'imConnector/provision-failed': {
      const reason = provisionReason(error)
      if (reason === 'expired') return 'errorExpired'
      if (reason === 'denied') return 'errorDenied'
      return 'errorProvision'
    }
    default: return 'errorGeneric'
  }
}

/**
 * Text of one failed action.
 * @param error - what the action threw.
 * @param t - the page's translator.
 * @returns the localized summary, with the Host's description only when the failure code is not recognized.
 */
export function failureText(error: unknown, t: Translate): FailureText {
  const key = failureKey(error)
  const detail = key === 'errorGeneric' && error instanceof Error && error.message !== '' ? error.message : undefined
  return { summary: t(key), detail }
}
