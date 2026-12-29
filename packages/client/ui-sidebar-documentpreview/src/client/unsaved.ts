/**
 * Tabs with unsaved changes in every Session: closing one or leaving the page asks first, and each keeps its Session,
 * whose end would drop the changes.
 */
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    /** A Session with unsaved changes to a file, kept without its event connection. */
    unsavedFile: unknown
  }
}

/** One tab with unsaved changes. */
interface UnsavedTab {
  readonly sessionId: SessionId
  readonly tabId: TabId
  readonly setClosing: (closing: boolean) => void
  readonly release: () => void
}

/** Unsaved tabs of one plugin instance. */
export class UnsavedTabs {
  private readonly tabs = new Set<UnsavedTab>()

  /** @param sessions - keeps the Session of an unsaved tab while no view shows it. */
  constructor(private readonly sessions: Pick<ISessions, 'retain'>) {}

  /**
   * Record that a tab has unsaved changes, and keep its Session.
   * @param sessionId - Session holding the tab.
   * @param tabId - edited tab.
   * @param setClosing - starts or withdraws the question in that tab whether to discard the changes and close it.
   * @returns ends the record once nothing is unsaved.
   */
  add(sessionId: SessionId, tabId: TabId, setClosing: (closing: boolean) => void): () => void {
    const reference = this.sessions.retain(sessionId, { source: 'unsavedFile', connection: false })
    const tab: UnsavedTab = {
      sessionId, tabId, setClosing,
      release: () => {
        this.tabs.delete(tab)
        reference.release()
      },
    }
    this.tabs.add(tab)
    return tab.release
  }

  /**
   * Ask in a tab whether to discard its unsaved changes. Only one tab asks at a time, so closing several at once asks in
   * the last unsaved one and leaves the others open.
   * @param sessionId - Session holding the tab.
   * @param tabId - tab about to close.
   * @returns whether the tab has unsaved changes and must stay open for the answer.
   */
  ask(sessionId: SessionId, tabId: TabId): boolean {
    const asked = [...this.tabs].find(tab => tab.sessionId === sessionId && tab.tabId === tabId)
    if (asked === undefined) return false
    for (const tab of this.tabs) tab.setClosing(tab === asked)
    return true
  }

  /**
   * Make the browser confirm before it unloads the page while any tab has unsaved changes.
   * @returns disposer removing the listener and ending every record.
   */
  guardPage(): () => void {
    const confirmLeaving = (event: Event): void => { if (this.tabs.size > 0) event.preventDefault() }
    window.addEventListener('beforeunload', confirmLeaving)
    return () => {
      window.removeEventListener('beforeunload', confirmLeaving)
      for (const tab of this.tabs) tab.release()
    }
  }
}
