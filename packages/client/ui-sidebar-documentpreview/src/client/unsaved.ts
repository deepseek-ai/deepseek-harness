/**
 * Unsaved tabs across Sessions: leaving unsaved text asks first, and only one tab asks at a time.
 */
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Controls of one tab that currently holds unsaved changes. */
export interface UnsavedTabControls {
  /** Show or hide the confirmation dialog in this tab. */
  readonly setAsking: (asking: boolean) => void
  /** Drop the draft so a confirmed close outside the tab body can proceed without asking again. */
  readonly discard: () => void
}

/** One tab with unsaved changes. */
interface UnsavedTab extends UnsavedTabControls {
  readonly sessionId: SessionId
  readonly tabId: TabId
  resolve?: (confirmed: boolean) => void
  readonly release: (clean?: boolean) => void
}

/** Unsaved tabs of one plugin instance. */
export class UnsavedTabs {
  private readonly tabs = new Set<UnsavedTab>()

  /**
   * Record that a tab has unsaved changes.
   * @param sessionId - Session holding the tab.
   * @param tabId - edited tab.
   * @param controls - dialog visibility and draft teardown for this tab.
   * @returns ends the record; passing `true` settles any open question as confirmed because the text is now clean.
   */
  add(sessionId: SessionId, tabId: TabId, controls: UnsavedTabControls): (clean?: boolean) => void {
    const tab: UnsavedTab = {
      sessionId, tabId, ...controls,
      release: (clean = false) => {
        if (!this.tabs.delete(tab)) return
        tab.setAsking(false)
        const resolve = tab.resolve
        delete tab.resolve
        resolve?.(clean)
      },
    }
    this.tabs.add(tab)
    return tab.release
  }

  private find(sessionId: SessionId, tabId: TabId): UnsavedTab | undefined {
    return [...this.tabs].find(tab => tab.sessionId === sessionId && tab.tabId === tabId)
  }

  /**
   * Start a confirmation when a tab is unsaved. Only one tab asks at a time, so closing several at once cancels earlier
   * questions and asks in the last unsaved tab.
   * @param sessionId - Session holding the tab.
   * @param tabId - tab about to lose its draft.
   * @returns a promise resolving to the user's answer, or `undefined` when nothing is unsaved.
   */
  confirm(sessionId: SessionId, tabId: TabId): Promise<boolean> | undefined {
    const asked = this.find(sessionId, tabId)
    if (asked === undefined) return undefined
    for (const tab of this.tabs) {
      const previous = tab.resolve
      delete tab.resolve
      previous?.(false)
      tab.setAsking(tab === asked)
    }
    const { promise, resolve } = Promise.withResolvers<boolean>()
    asked.resolve = resolve
    return promise
  }

  /**
   * Settle the open confirmation in a tab.
   * @param sessionId - Session holding the tab.
   * @param tabId - tab whose dialog was answered.
   * @param confirmed - whether the user chose to discard unsaved changes.
   */
  answer(sessionId: SessionId, tabId: TabId, confirmed: boolean): void {
    const asked = this.find(sessionId, tabId)
    if (asked === undefined) return
    asked.setAsking(false)
    const resolve = asked.resolve
    delete asked.resolve
    resolve?.(confirmed)
  }

  /**
   * Drop a tab's draft after a caller outside the tab body received confirmation.
   * @param sessionId - Session holding the tab.
   * @param tabId - confirmed tab.
   */
  discard(sessionId: SessionId, tabId: TabId): void {
    this.find(sessionId, tabId)?.discard()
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
      for (const tab of [...this.tabs]) tab.release(false)
    }
  }
}
