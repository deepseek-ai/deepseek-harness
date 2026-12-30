/**
 * Edited and unsaved tabs across Sessions: `keepMounted` keeps tabs in edit mode mounted with their Sessions, and
 * closing an unsaved tab or leaving the page asks first.
 */
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** One tab with unsaved changes. */
interface UnsavedTab {
  readonly sessionId: SessionId
  readonly tabId: TabId
  readonly setClosing: (closing: boolean) => void
  readonly release: () => void
}

/** Edited and unsaved tabs of one plugin instance. */
export class UnsavedTabs {
  private readonly edited = new Set<{ readonly sessionId: SessionId; readonly tabId: TabId }>()
  private readonly tabs = new Set<UnsavedTab>()

  /**
   * Record that a tab is in edit mode, so the Sidebar keeps its editor and Session view mounted.
   * @param sessionId - Session holding the tab.
   * @param tabId - edited tab.
   * @returns ends the record once edit mode ends.
   */
  edit(sessionId: SessionId, tabId: TabId): () => void {
    const entry = { sessionId, tabId }
    this.edited.add(entry)
    return () => { this.edited.delete(entry) }
  }

  /**
   * Check whether a tab is in edit mode.
   * @param sessionId - Session holding the tab.
   * @param tabId - tab to look up.
   * @returns whether the tab is in edit mode.
   */
  readonly isEditing = (sessionId: SessionId, tabId: TabId): boolean =>
    [...this.edited].some(tab => tab.sessionId === sessionId && tab.tabId === tabId)

  /**
   * Record that a tab has unsaved changes.
   * @param sessionId - Session holding the tab.
   * @param tabId - edited tab.
   * @param setClosing - starts or withdraws the question in that tab whether to discard the changes and close it.
   * @returns ends the record once nothing is unsaved.
   */
  add(sessionId: SessionId, tabId: TabId, setClosing: (closing: boolean) => void): () => void {
    const tab: UnsavedTab = {
      sessionId, tabId, setClosing,
      release: () => { this.tabs.delete(tab) },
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
      this.edited.clear()
      for (const tab of this.tabs) tab.release()
    }
  }
}
