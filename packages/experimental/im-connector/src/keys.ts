/** The ids a bot is known by outside the connector: its admission rule id and its credential record key. */
import { credentialKey, type CredentialKey } from '@deepseek-ai/dsh-credentials'
import type { ImBotId } from './types.ts'

/** Credential scope of every bot secret. */
const CREDENTIAL_SCOPE = 'im-connector'

/**
 * Admission rule id of one bot.
 * @param id - the bot id.
 * @returns `im-connector:<bot id>`.
 */
export function botSourceId(id: ImBotId): string {
  return `${CREDENTIAL_SCOPE}:${id}`
}

/**
 * Credential record key of one bot's secret.
 * @param id - the bot id.
 * @returns the key `im-connector/<bot id>`.
 */
export function botCredentialKey(id: ImBotId): CredentialKey {
  return credentialKey(CREDENTIAL_SCOPE, id)
}
