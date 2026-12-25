/** Validation of the notification API's business data. */
import { z } from 'zod'
import { AccountNotificationError } from './error.ts'
import type { AccountNotification, AccountNotificationBatch, AccountNotificationId } from './types.ts'

const action = z.object({
  label: z.string(),
  style: z.enum(['primary', 'secondary']),
  target: z.discriminatedUnion('type', [
    z.object({ type: z.literal('app_route'), name: z.literal('account') }),
    z.object({ type: z.literal('dismiss') }),
  ]),
})
// The response parser supplies JSON values; business data has no notification-specific fields.
const notification = z.object({
  id: z.string(), created_at: z.iso.datetime({ offset: true }),
  display_until: z.iso.datetime({ offset: true }).nullable(),
  title: z.string(), body: z.string(), actions: z.array(action), data: z.json().optional(),
})
const list = z.object({
  next_poll_after: z.number().positive().max(2_147_483_647 / 1_000),
  notifications: z.array(z.unknown()),
})
const acknowledgement = z.object({ acked: z.boolean() })

function project(value: z.infer<typeof notification>): AccountNotification {
  return {
    id: value.id as AccountNotificationId, createdAt: value.created_at,
    displayUntil: value.display_until, title: value.title, body: value.body, actions: value.actions,
    ...(value.data === undefined ? {} : { data: value.data }),
  }
}

/** The fields a schema refused and why, without their values. */
function defects(error: z.ZodError): string {
  return error.issues.map(issue => `${issue.path.join('.')} ${issue.code}`).join(', ')
}

function parse<T>(schema: z.ZodType<T>, value: unknown, subject: string): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    throw new AccountNotificationError(`the notification API answered ${subject} with unsupported fields: ${defects(parsed.error)}`,
      'ACCOUNT_NOTIFICATION_INVALID_ANSWER')
  }
  return parsed.data
}

/**
 * Read the business data of a notification list.
 * @param data - `biz_data` of the list answer.
 * @param warn - reports each skipped entry by its index and refused fields, never by its content.
 * @returns supported notifications in server order and the next query delay in seconds; an entry with unsupported
 *   fields is skipped.
 * @throws {AccountNotificationError} code `ACCOUNT_NOTIFICATION_INVALID_ANSWER` when the data is no list.
 */
export function readBatch(data: unknown, warn: (message: string) => void): AccountNotificationBatch {
  const value = parse(list, data, 'a notification list')
  const notifications = value.notifications.flatMap((entry, index) => {
    const parsed = notification.safeParse(entry)
    if (!parsed.success) {
      warn(`account-notifications: skipping notification ${index}, which has unsupported fields: ${defects(parsed.error)}`)
      return []
    }
    return [project(parsed.data)]
  })
  return { nextPollAfterSeconds: value.next_poll_after, notifications }
}

/**
 * Read the business data of one notification's content.
 * @param data - `biz_data` of the content answer.
 * @param id - the notification that was asked for.
 * @returns the notification.
 * @throws {AccountNotificationError} code `ACCOUNT_NOTIFICATION_INVALID_ANSWER` for unsupported fields or another
 *   notification's identity.
 */
export function readContent(data: unknown, id: AccountNotificationId): AccountNotification {
  const value = parse(notification, data, 'a notification')
  if (value.id !== id) {
    throw new AccountNotificationError('the notification API answered another notification than the one asked for',
      'ACCOUNT_NOTIFICATION_INVALID_ANSWER')
  }
  return project(value)
}

/**
 * Check the business data of an accepted interaction report. The server's consumption decision is not returned:
 * it never closes the local card.
 * @param data - `biz_data` of the event answer.
 * @throws {AccountNotificationError} code `ACCOUNT_NOTIFICATION_INVALID_ANSWER` for unsupported fields.
 */
export function readAcknowledgement(data: unknown): void {
  parse(acknowledgement, data, 'an event report')
}
