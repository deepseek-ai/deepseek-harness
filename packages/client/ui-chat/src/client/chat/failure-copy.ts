/** Localized copy of a failed Turn or model request, selected by its stable failure code. */
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ChatKey } from '../locale.ts'

type NameAfter<Prefix extends string, Key = ChatKey> = Key extends `${Prefix}${infer Name}` ? Name : never

interface FailureRule {
  readonly cause: NameAfter<'message.failure.'>
  /** Next step shown on the terminal row; absent when the cause alone completes the message. */
  readonly action?: NameAfter<'message.failureAction.'>
  /** Whether the recorded diagnostic names facts that the localized copy leaves out. */
  readonly diagnostic: boolean
}

const internal: FailureRule = { cause: 'internal', action: 'report', diagnostic: true }

/**
 * Copy of each failure code a Turn can end with. The `continue*` and `checkNetwork` actions name the
 * composer's Continue button, so only codes in the Host's continuation list use them. The choice follows
 * the code alone: a Turn that no user message started shows the same copy although it offers no button.
 */
export const FAILURE_RULES: ReadonlyMap<string, FailureRule> = new Map(Object.entries<FailureRule>({
  MISSING_CREDENTIAL: { cause: 'missingCredential', action: 'addKey', diagnostic: false },
  INVALID_CREDENTIAL: { cause: 'invalidCredential', action: 'reenterKey', diagnostic: false },
  AUTH: { cause: 'auth', action: 'checkKey', diagnostic: false },
  ACCOUNT_SIGN_IN_REQUIRED: { cause: 'accountSignInRequired', action: 'signInOrCheckAddress', diagnostic: false },
  ACCOUNT_TOKEN_INVALID: { cause: 'accountTokenInvalid', action: 'signInAgain', diagnostic: false },
  QUOTA: { cause: 'quota', action: 'topUpProvider', diagnostic: false },
  ACCOUNT_QUOTA: { cause: 'accountQuota', action: 'topUpAccount', diagnostic: false },

  TRANSPORT: { cause: 'transport', action: 'checkNetwork', diagnostic: true },
  TIMEOUT: { cause: 'timeout', action: 'continueLater', diagnostic: true },
  STREAM_CLOSED: { cause: 'streamClosed', action: 'continue', diagnostic: false },
  RATE_LIMIT: { cause: 'rateLimit', action: 'continueAfterPause', diagnostic: true },
  SERVER: { cause: 'server', action: 'continueLater', diagnostic: true },
  EMPTY_RESPONSE: { cause: 'emptyResponse', action: 'continue', diagnostic: false },
  INVALID_TOOL_ARGUMENTS: { cause: 'invalidToolArguments', action: 'continue', diagnostic: true },
  MALFORMED_RESPONSE: { cause: 'unreadableResponse', action: 'resendOrCheckAddress', diagnostic: true },
  INVALID_RESPONSE: { cause: 'unreadableResponse', action: 'resendOrCheckAddress', diagnostic: true },
  PI_AI_ERROR: { cause: 'providerError', action: 'resendOrChooseModel', diagnostic: true },

  NO_ADAPTER: { cause: 'providerUnavailable', action: 'chooseModel', diagnostic: false },
  UNKNOWN_MODEL: { cause: 'unknownModel', action: 'chooseModel', diagnostic: false },
  MODEL_UNSUPPORTED: { cause: 'modelUnsupported', action: 'chooseModel', diagnostic: false },
  CLIENT_UPGRADE_REQUIRED: { cause: 'upgradeRequired', action: 'upgrade', diagnostic: true },
  UNSUPPORTED_REASONING_EFFORT: { cause: 'unsupportedEffort', action: 'chooseEffort', diagnostic: false },
  INVALID_CONFIG: { cause: 'invalidConfig', action: 'checkModelSettings', diagnostic: true },

  CONTEXT_WINDOW_EXCEEDED: { cause: 'contextWindow', action: 'compact', diagnostic: true },
  MODEL_SWITCH_COMPACTION_FAILED: { cause: 'switchCompaction', action: 'chooseLargerModel', diagnostic: true },
  CONTENT_REFUSED: { cause: 'contentRefused', action: 'editMessage', diagnostic: true },
  UNSUPPORTED_CONTENT: { cause: 'unsupportedContent', action: 'chooseModel', diagnostic: true },
  FILES_API: { cause: 'filesApi', action: 'resend', diagnostic: true },
  IMAGE_OFFLOAD_REQUIRED: { cause: 'tooManyImages', action: 'fewerImages', diagnostic: false },
  INVALID_REQUEST: { cause: 'invalidRequest', action: 'chooseModelOrNewSession', diagnostic: true },

  ABORTED: internal,
  INVALID_MODEL_CONTEXT: internal,
  INVALID_MODEL_INFO: internal,
  INVALID_MODEL_MAX_TOKENS: internal,
  INVALID_MODEL_REASONING: internal,
  INVALID_PREPARED_CALL: internal,
  INVALID_REPLAY_STATE: internal,
  REQUEST_EXTENSION: internal,
  REQUEST_HEADERS: internal,
  UNKNOWN: internal,
  UNSUPPORTED_OPTION: internal,

  ACCOUNT_SIGNED_OUT: { cause: 'accountSignedOut', diagnostic: false },
  INTERRUPTED: { cause: 'interrupted', diagnostic: false },
}))

const httpStatusRule: FailureRule = { cause: 'httpStatus', action: 'checkAddressAndModel', diagnostic: true }

/** Display text of one failure. */
export interface FailureCopy {
  /** What failed. */
  readonly cause: string
  /** The cause followed by the next step, for a failure that ended its Turn. */
  readonly message: string
  /** Recorded diagnostic to offer beside the copy; absent when it adds nothing or may echo a credential. */
  readonly diagnostic?: string
}

/**
 * Describe a failure in the current locale. A code without its own copy reads as an internal error.
 * @param code - stable failure code; older logs may omit it.
 * @param diagnostic - sanitized provider or runtime message recorded with the failure.
 * @param t - Chat translate function.
 * @returns the localized cause and message, with the diagnostic when it adds facts.
 */
export function failureCopy(code: string | undefined, diagnostic: string, t: TranslateNS<'chat'>): FailureCopy {
  const status = /^HTTP_(\d+)$/u.exec(code ?? '')?.[1]
  const rule = status === undefined ? FAILURE_RULES.get(code ?? '') ?? internal : httpStatusRule
  const cause = t(`message.failure.${rule.cause}`, { status })
  return {
    cause,
    message: rule.action === undefined
      ? cause : t('message.failureWithAction', { cause, action: t(`message.failureAction.${rule.action}`) }),
    ...rule.diagnostic && diagnostic !== '' ? { diagnostic } : {},
  }
}
