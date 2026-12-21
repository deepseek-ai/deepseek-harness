/**
 * Labels messages and steering inputs from share viewers. Wait for the Host's recorded source because
 * local echoes carry no author. Chat owns the bubble and actions.
 * @see [Understand the implementation](../../README.md#understand-the-implementation)
 * @module @deepseek-ai/dsh-experimental-liveshare/src/client/user-origin
 */

import type { ReactNode } from 'react'
import type { MatchedShare, PropsLocale, PropsRuntime, SlotMap } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: merges Chat's SlotMap and standard declarations into this program.
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type { NS } from './locales.ts'
import { useOwnerDisplay } from './owner-display.ts'
import css from './user-origin.module.css'

/** The parts of a durable share-viewer principal this line reads. */
interface ShareViewerPrincipal {
  readonly kind?: unknown
  readonly shareId?: unknown
  readonly actor?: unknown
}

/** The durable author a shared message names: its subject and, when recorded, display name. */
export interface ShareViewerAuthor {
  readonly subjectId: string
  readonly displayName?: string
}

/**
 * The Relay-asserted author behind a durable message source.
 *
 * Session data is persisted, so every field the attribution relies on is
 * checked; an owner, legacy, or malformed source names no author.
 * @param source - Recorded `user/message` source.
 * @returns The share-viewer author, or undefined for every other author.
 */
export function shareViewerAuthor(source: unknown): ShareViewerAuthor | undefined {
  if (typeof source !== 'object' || source === null) return undefined
  const input = source as { kind?: unknown; principal?: unknown }
  if (input.kind !== 'user') return undefined
  if (typeof input.principal !== 'object' || input.principal === null) return undefined
  const principal = input.principal as ShareViewerPrincipal
  if (principal.kind !== 'share-viewer') return undefined
  if (typeof principal.shareId !== 'string' || principal.shareId.trim() === '') return undefined
  if (typeof principal.actor !== 'object' || principal.actor === null) return undefined
  const actor = principal.actor as { subjectId?: unknown; displayName?: unknown }
  const subjectId = actor.subjectId
  if (typeof subjectId !== 'string' || subjectId.trim() === '') return undefined
  const displayName = actor.displayName
  return {
    subjectId,
    ...(typeof displayName === 'string' && displayName.trim() !== '' ? { displayName } : {}),
  }
}

/**
 * The Relay-asserted subject behind a durable message source.
 * @param source - Recorded `user/message` source.
 * @returns The share-viewer subject, or undefined for every other author.
 */
export function shareViewerSubject(source: unknown): string | undefined {
  return shareViewerAuthor(source)?.subjectId
}

/** Props of the shared-session origin entry above a user message. */
export type SharedSessionOriginProps =
  PropsRuntime<'conversation.chat.user.before'>
  & PropsLocale<typeof NS>
  & MatchedShare<SlotMap['conversation.chat.user.before'], ShareViewerAuthor>

/**
 * Render the reader attribution elected for a durable share-viewer message.
 * @param props - Chat's elected chain match and this package's translator.
 * @returns The subject line.
 */
export function SharedSessionOrigin({ matched: author, t }: SharedSessionOriginProps): ReactNode {
  const owner = useOwnerDisplay()
  // A recorded display name travels with the message; older sources fall back to the current
  // reader's name for its own subject, and then to the durable id.
  const shown = author.displayName
    ?? (owner.subjectId === author.subjectId ? owner.displayName : undefined)
    ?? author.subjectId
  const label = t('inputOrigin.sharedSession', { subjectId: shown })
  return <span className={css.origin} data-liveshare-origin={author.subjectId} title={label}>{label}</span>
}
