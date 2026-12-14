/** Session rows dragged from the Session list onto a composer become Session references in its draft. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { ReferenceInsert } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionDragType } from '@deepseek-ai/dsh-client-ui-workspace/client'
import { formatSessionReferenceMention } from '@deepseek-ai/dsh-session-reference/grammar'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { NS, type ReferenceKey } from './locales.ts'
import {
  ComposerDrop, SessionDropZone,
  type ComposerDropInjected, type SessionDrag, type SessionDropTarget, type SessionDropZoneInjected,
} from './SessionDrop.tsx'

/** Drag data type the Session list sets to a dragged row's Session id. */
const SESSION_DRAG_TYPE: SessionDragType = 'application/x-dsh-session'

/**
 * Whether a composer card shows the draft editor in an editable state. The card of a blank Session whose
 * Workspace was removed shows the Workspace picker instead, with the Session's draft editor unbound.
 */
const showsEditableDraft = (card: Element): boolean =>
  card.querySelector('[data-composer-input][contenteditable="true"]') !== null

/**
 * Track Session rows dragged from the Session list while composers are registered.
 * Document listeners exist only while at least one composer is registered.
 * @param accepts - whether a composer's draft can take a reference to the dragged Session when the drag starts.
 * @returns the drag in flight with the composers that accept it, the composer registration, whether a registered
 * composer of a Session shows its draft editable, and the disposer that forgets every composer and removes the listeners.
 */
export function trackSessionDrops(accepts: (composer: SessionId, dragged: SessionId) => boolean): {
  readonly source: ObservableSnapshot<SessionDrag | undefined>
  readonly register: ComposerDropInjected['registerComposer']
  readonly editable: (composer: SessionId) => boolean
  readonly dispose: () => void
} {
  const drag = createSnapshotStore<SessionDrag | undefined>(undefined)
  const composers = new Map<Element, SessionId>()
  let uninstall: (() => void) | undefined
  // The row's React handler has set the drag data by the time dragstart bubbles here.
  const start = (event: DragEvent): void => {
    const dragged = event.dataTransfer?.getData(SESSION_DRAG_TYPE) as SessionId | undefined
    // One target per Session: every composer of a Session edits the same draft.
    const targets = new Map<SessionId, SessionDropTarget>()
    for (const [card, sessionId] of dragged === undefined || dragged === '' ? [] : composers) {
      const rect = card.getBoundingClientRect()
      // The card must be on top at its own center, not counting drop targets: the right Sidebar's target for this
      // drag renders before this listener runs and reaches over the composer, and a target left by a drag whose end
      // was missed stays until the next mouse move. A dialog, a floating pane, or the narrow-window drawer's mask over
      // the card hides the composer, and a card that is off screen or in an inert or hidden subtree is not hit at all.
      const top = card.ownerDocument.elementsFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
        .find(element => element.closest('[data-drop-zone]') === null)
      if (top === undefined || !card.contains(top) || sessionId === dragged || targets.has(sessionId)) continue
      if (!showsEditableDraft(card) || !accepts(sessionId, dragged as SessionId)) continue
      targets.set(sessionId, { sessionId, left: rect.left, top: rect.top, width: rect.width, height: rect.height })
    }
    drag.set(targets.size === 0 ? undefined : { sessionId: dragged as SessionId, targets: [...targets.values()] })
  }
  const end = (): void => { drag.set(undefined) }
  // A source row unmounted mid-drag fires dragend on a detached node; the first
  // button-free mouse move after the drag removes the targets instead.
  const move = (event: MouseEvent): void => { if (event.buttons === 0) end() }
  const install = (doc: Document): () => void => {
    doc.addEventListener('dragstart', start)
    doc.addEventListener('dragend', end)
    doc.addEventListener('drop', end)
    doc.addEventListener('mousemove', move)
    return () => {
      doc.removeEventListener('dragstart', start)
      doc.removeEventListener('dragend', end)
      doc.removeEventListener('drop', end)
      doc.removeEventListener('mousemove', move)
    }
  }
  const stop = (): void => {
    uninstall?.()
    uninstall = undefined
    end()
  }
  return {
    source: drag,
    register: (card, sessionId) => {
      composers.set(card, sessionId)
      uninstall ??= install(card.ownerDocument)
      return () => {
        composers.delete(card)
        if (composers.size === 0) stop()
      }
    },
    editable: composer => [...composers].some(([card, sessionId]) => sessionId === composer && showsEditableDraft(card)),
    dispose: () => {
      composers.clear()
      stop()
    },
  }
}

/**
 * Spell a listed Session as a Session reference.
 * @param summary - the Session's list row.
 * @returns the reference chip: the canonical mention the `@` menu inserts for the Session, labelled with the title
 * the list carries, or with the Session's id when it has none.
 */
function sessionReference(summary: SessionSummary): ReferenceInsert {
  const label = summary.title ?? summary.id
  const mention = formatSessionReferenceMention({ sessionId: summary.id, label })
  return { source: 'reference', ref: mention, label, appearance: 'session', clipboardText: mention }
}

/**
 * Let a Session row dropped on a composer insert a reference to that Session into the composer's draft.
 * @param ctx - reference plugin's Session, Conversation, and Slot dependencies.
 * @param t - localized failure feedback.
 */
export function registerSessionDrop(ctx: Context, t: (key: ReferenceKey) => string): void {
  const inputOf = (sessionId: SessionId) => {
    const binding = ctx.sessions.binding(sessionId)
    return binding === undefined ? undefined : ctx.conversation.input.for(binding.ctx)
  }
  const listed = (sessionId: SessionId) => ctx.sessions.list.getSnapshot().byId[sessionId]
  const drops = trackSessionDrops((composer, dragged) =>
    listed(dragged) !== undefined && inputOf(composer)?.canInsertReferences() === true)
  ctx.effect(() => drops.dispose, 'ui-reference: Session drop tracking')
  const composer: ComposerDropInjected = { registerComposer: drops.register }
  const zone: SessionDropZoneInjected = {
    hooks: { sessionDrag: drops.source },
    reference: (composerId, dragged) => {
      const input = inputOf(composerId)
      // A Session released during the drag has no draft left to report into.
      if (input === undefined) return
      const summary = listed(dragged)
      // The draft can become uneditable, and the Session can leave the list, between dragstart and drop.
      if (summary === undefined || !drops.editable(composerId) || !input.canInsertReferences()) {
        input.notify('error', t('drop.referenceFailed'))
        return
      }
      // Focus first: it restores the draft's caret, which an edit made inside a drop event otherwise reads from the page selection.
      input.focus()
      if (!input.addReferences([sessionReference(summary)])) input.notify('error', t('drop.referenceFailed'))
    },
  }
  ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
    name: 'conversation.input.overlay', id: 'reference.session-drop', inject: () => composer,
  }, ComposerDrop))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'reference.session-drop', locale: NS, inject: () => zone,
  }, SessionDropZone))
}
