/**
 * Client-safe notification values of the signed-in DeepSeek account; no credential crosses this projection.
 * @module @deepseek-ai/dsh-deepseek-account-notifications/types
 */
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/** Opaque string notification identity; stable across devices, sign-ins, and languages. */
export type AccountNotificationId = Branded<'AccountNotificationId'>
/** Presentation, any non-dismiss action click, or explicit dismissal; independent of backend consumption. */
export type AccountNotificationEvent = 'displayed' | 'cta_clicked' | 'dismissed'
/** Client action supported by the account notification presentation. */
export interface AccountNotificationAction {
  readonly label: string
  readonly style: 'primary' | 'secondary'
  readonly target: { readonly type: 'app_route'; readonly name: 'account' } | { readonly type: 'dismiss' }
}
/** One account notification with server-localized plain text and actions. */
export interface AccountNotification {
  readonly id: AccountNotificationId
  readonly createdAt: string
  /** Display deadline; null means the notification never expires. */
  readonly displayUntil: string | null
  readonly title: string
  readonly body: string
  readonly actions: readonly AccountNotificationAction[]
  /** Optional business data, retained independently of the localized copy. */
  readonly data?: JsonValue
}
/** Unconsumed notifications in server order, without account-profile data. */
export interface AccountNotificationBatch {
  /** Positive delay in seconds before querying again, within the browser timer range. */
  readonly nextPollAfterSeconds: number
  readonly notifications: readonly AccountNotification[]
}
