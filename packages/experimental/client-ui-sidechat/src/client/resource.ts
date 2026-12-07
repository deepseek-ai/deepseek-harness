/** Ordinary Session references owned by Sidebar resource occurrences. */
import type { ISessions, SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ResourceProvider } from '@deepseek-ai/dsh-client-resources/client'
import type { UiConversation } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { RemoteError, remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'

/** Resource prefix for a side conversation; the remainder is the encoded child Session identity. */
export const SIDECHAT_ADDRESS = 'dsh-resource://sidechat/session/'

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    sidechat: unknown
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface ResourceProtocolMap {
    sidechat: SessionReference
  }
}

/**
 * Address a child conversation without retaining it.
 * @param id - durable child Session identity.
 * @returns canonical Sidebar resource address.
 */
export function sidechatAddress(id: SessionId): string {
  return `${SIDECHAT_ADDRESS}${encodeURIComponent(id)}`
}

/**
 * Parse a Sidebar address at the resource input boundary.
 * @param address - candidate resource address.
 * @returns the child Session identity, or undefined for malformed or foreign addresses.
 */
export function parseSidechatAddress(address: string): SessionId | undefined {
  if (!address.startsWith(SIDECHAT_ADDRESS)) return undefined
  const encoded = address.slice(SIDECHAT_ADDRESS.length)
  if (encoded === '' || /[/?#]/u.test(encoded)) return undefined
  try {
    return decodeURIComponent(encoded) as SessionId
  } catch (_invalidEncoding) {
    return undefined
  }
}

/** Archive check and tab-close callback for {@link sidechatResourceProvider}. */
export interface SidechatArchiveGuard {
  /** Whether the child Session is currently in the Workspace archive set. */
  readonly isArchived: (id: SessionId) => boolean
  /** Close open Sidebar tabs targeting the archived child Session. */
  readonly onArchived: (id: SessionId) => void
}

/**
 * Retain the child Session with its `conversation` facet while its resource is mounted, so the tab's Chat
 * folds the event window, and keep its inherited history folded for that lifetime; the Conversation binding is
 * shared with the main area, so release unfolds it. Releasing never cancels the Host Agent. If the child is
 * already archived when a saved or newly adopted Sidebar layout pins the tab, retention is skipped and closing
 * the tab is deferred to a microtask. Acquisition failures and malformed addresses yield a failure frame.
 * @param sessions - ordinary Session reference owner.
 * @param uiConversation - Conversation bindings of retained Sessions.
 * @param archive - optional archive check that skips retaining archived children and closes their tabs.
 * @returns the resource provider.
 */
export function sidechatResourceProvider(
  sessions: Pick<ISessions, 'retain'>,
  uiConversation: Pick<UiConversation, 'binding'>,
  archive?: SidechatArchiveGuard,
): ResourceProvider<'sidechat'> {
  return {
    protocol: 'sidechat',
    async *open(address, { signal }) {
      const id = parseSidechatAddress(address)
      if (id === undefined) {
        yield { ok: false, error: new RemoteError('gateway/bad-request', `sidechat: invalid resource address "${address}"`, {}) }
        return
      }
      if (signal.aborted) return
      if (archive?.isArchived(id) === true) {
        queueMicrotask(() => {
          if (!signal.aborted) archive.onArchived(id)
        })
        return
      }
      let reference: SessionReference
      try {
        reference = sessions.retain(id, { source: 'sidechat', facets: { conversation: true }, signal })
      } catch (error) {
        yield { ok: false, error: remoteErrorOf(error)
          ?? new RemoteError('gateway/internal', error instanceof Error ? error.message : String(error), {}) }
        return
      }
      const conversation = uiConversation.binding(reference.binding)
      // The binding is shared with every view of the child. Unfolding on the abort signal keeps it ahead of a
      // resource that reopens this address in the same synchronous flow; this generator resumes only afterwards.
      signal.addEventListener('abort', () => { conversation.setInheritedHistoryFolded(false) }, { once: true })
      try {
        conversation.setInheritedHistoryFolded(true)
        yield { ok: true, value: reference }
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve()
          else signal.addEventListener('abort', () => { resolve() }, { once: true })
        })
      } finally {
        reference.release()
      }
    },
  }
}
