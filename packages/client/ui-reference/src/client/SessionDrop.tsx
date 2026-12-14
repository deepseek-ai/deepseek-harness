/** Composer drop targets that reference a Session row dragged from the Session list. */
import { useCallback, useEffect, useRef } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { DropZone, ReferenceIconRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { NS } from './locales.ts'

/** Viewport rectangle, in px, of one composer that can reference the dragged Session. */
export interface SessionDropTarget {
  /** Session whose draft receives the reference. */
  readonly sessionId: SessionId
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

/** A Session row in flight and the composers it can be dropped on, one per Session. */
export interface SessionDrag {
  readonly sessionId: SessionId
  readonly targets: readonly SessionDropTarget[]
}

/** Composer registration supplied by the plugin. */
export interface ComposerDropInjected {
  /**
   * Offer a composer to Session drags.
   * @param card - the composer's card element.
   * @param sessionId - Session whose draft the composer edits.
   * @returns the disposer that withdraws the composer.
   */
  readonly registerComposer: (card: Element, sessionId: SessionId) => () => void
}

/** Props of the `conversation.input.overlay` entry. */
export type ComposerDropProps = PropsRuntime<'conversation.input.overlay'> & InjectFace<ComposerDropInjected>

/**
 * Offer the composer this entry renders in to Session drags while it is mounted.
 * @param props - the composer's Session and the registration.
 * @returns a hidden element that locates the composer's card.
 */
export function ComposerDrop({ sessionId, registerComposer }: ComposerDropProps) {
  const probe = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const card = probe.current?.closest('[data-composer-card]')
    return card == null ? undefined : registerComposer(card, sessionId)
  }, [registerComposer, sessionId])
  return <span ref={probe} hidden />
}

/** Session drag tracking and the reference operation supplied by the plugin. */
export interface SessionDropZoneInjected {
  readonly hooks: {
    /** Session dragged from the list that a composer on screen can reference; undefined otherwise. */
    readonly sessionDrag: HostObservable<SessionDrag | undefined>
  }
  /**
   * Insert a reference to the dragged Session into a composer's draft.
   * @param composer - Session whose draft receives the reference.
   * @param dragged - Session the reference names.
   */
  readonly reference: (composer: SessionId, dragged: SessionId) => void
}

/** Props of the `shell.overlay` drop targets. */
export type SessionDropZoneProps =
  PropsRuntime<'shell.overlay'> & PropsLocale<typeof NS> & InjectFace<SessionDropZoneInjected>

/**
 * Show a drop target over each composer that can reference the dragged Session row.
 * @param props - tracked drag, reference operation, and copy.
 * @returns the drop targets, or nothing outside a Session drag.
 */
export function SessionDropZone({ useSessionDrag, reference, t, useDocumentPortal }: SessionDropZoneProps) {
  const Portal = useDocumentPortal()
  const drag = useSessionDrag(value => value)
  if (drag === undefined) return null
  // A body portal stacks above the right Sidebar's drop target, which covers part of the composer while the Sidebar is collapsed.
  return <Portal>
    {drag.targets.map(target => (
      <ComposerDropTarget key={target.sessionId} target={target} label={t('drop.reference')}
        dragged={drag.sessionId} reference={reference} />
    ))}
  </Portal>
}

/** One composer's drop target bound to the dragged Session, so its drop handler keeps its identity between renders. */
function ComposerDropTarget({ target, label, dragged, reference }: {
  readonly target: SessionDropTarget
  readonly label: string
  readonly dragged: SessionId
  readonly reference: (composer: SessionId, dragged: SessionId) => void
}) {
  const drop = useCallback((): void => { reference(target.sessionId, dragged) }, [reference, target.sessionId, dragged])
  // Quiet: the composer keeps its draft readable until the pointer is over it.
  return (
    <DropZone
      rect={target}
      quiet
      raised
      icon={<ReferenceIconRegular kind="session" size={20} />}
      label={label}
      onDrop={drop}
    />
  )
}
