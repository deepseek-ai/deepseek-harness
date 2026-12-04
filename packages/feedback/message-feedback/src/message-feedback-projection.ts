/**
 * Host-only Session projection of effective message feedback and of the
 * assistant messages that can rate it.
 *
 * The registry folds each committed event once through
 * {@link messageFeedbackProjection}; the owning service only reads the final
 * state. This module is intentionally not re-exported from the package root.
 * @module @deepseek-ai/dsh-message-feedback/projection
 */

import { z } from 'zod'
import { FEEDBACK_CATEGORIES } from '@deepseek-ai/dsh-command-feedback'
import { deriveEventMessage, isAppendSurfaceEvent } from '@deepseek-ai/dsh-session/types'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session/types'
import type { SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'

/** Item shape produced by the persisted-payload validator; brands are restored at the API boundary. */
export type ProjectedItem = z.infer<typeof itemSchema>

const timestamp = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const itemSchema = z.object({
  messageId: z.string().min(1),
  rating: z.enum(['positive', 'negative']),
  note: z.string().refine(note => note.trim().length > 0).optional(),
  category: z.enum(FEEDBACK_CATEGORIES).optional(),
  version: z.uuid(),
  createdAt: timestamp,
  updatedAt: timestamp,
}).refine(item => item.updatedAt >= item.createdAt)
const putSchema = z.object({ sessionId: z.string().min(1), item: itemSchema })
const deleteSchema = z.object({ sessionId: z.string().min(1), messageId: z.string().min(1) })

/**
 * Plain-JSON projection state. Both collections are ordered arrays so any
 * message id, including object-prototype names, is ordinary data that
 * survives a JSON round trip.
 */
export interface MessageFeedbackState {
  /** Id of the Session whose feedback this state carries. */
  readonly owner: string
  /** Current feedback items in first-insertion order. */
  readonly items: ProjectedItem[]
  /** Ids of assistant messages this log offered as accepted surface appends, in log order. */
  readonly targets: string[]
}

/**
 * Effective feedback and ratable assistant messages as one Session
 * projection. The registry folds each committed event once; an event of
 * another Session's feedback (an inherited prefix), an assistant message that
 * is not an accepted append or carries no projected message, and any
 * unrelated event return the same state reference.
 */
export const messageFeedbackProjection = {
  key: 'messageFeedback',
  stateVersion: 1,
  stateSchema: z.object({
    owner: z.string().min(1),
    items: z.array(itemSchema),
    targets: z.array(z.string().min(1)),
  }),
  init: (header: SessionHeader, _inheritedEventCount: SessionLogOffset): MessageFeedbackState => ({
    owner: header.id,
    items: [],
    targets: [],
  }),
  apply: (state: MessageFeedbackState, event: SessionEvent): MessageFeedbackState => {
    switch (event.type) {
      case 'assistant/message': {
        if (!isAppendSurfaceEvent(event)) return state
        const messageId = deriveEventMessage(event)?.id
        if (messageId === undefined || state.targets.includes(messageId)) return state
        return { ...state, targets: [...state.targets, messageId] }
      }
      case 'feedback/message-put': {
        putSchema.parse(event.data)
        if (event.data.sessionId !== state.owner) return state
        const index = state.items.findIndex(entry => entry.messageId === event.data.item.messageId)
        if (index < 0) return { ...state, items: [...state.items, event.data.item] }
        const items = state.items.slice()
        items[index] = event.data.item
        return { ...state, items }
      }
      case 'feedback/message-delete': {
        deleteSchema.parse(event.data)
        if (event.data.sessionId !== state.owner) return state
        const index = state.items.findIndex(entry => entry.messageId === event.data.messageId)
        if (index < 0) return state
        return { ...state, items: state.items.filter((_entry, position) => position !== index) }
      }
      default:
        // Other plugins' events do not change message feedback.
        return state
    }
  },
} satisfies ProjectionDefinition<'messageFeedback', MessageFeedbackState>
