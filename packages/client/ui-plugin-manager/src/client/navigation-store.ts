/** Plugin page selection shared by the page and cross-plugin navigation. */
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'

/**
 * The main plugin workspace selection, or one bundle, official item, or bundle row of the Installed tab. A bundle or row
 * opened from a contributed tab names it in `returnTab`, and the bundle page's back returns to that tab's list.
 * `tabPage` is a page a contributed tab draws itself: `tab` is the tab that opened it and `page` the key that tab chose,
 * and the page shows only while that tab is selected.
 */
type View =
  | { readonly kind: 'list' }
  | { readonly kind: 'empty' }
  | { readonly kind: 'package'; readonly name: string; readonly returnTab?: string }
  | { readonly kind: 'item'; readonly id: string }
  | { readonly kind: 'row'; readonly name: string; readonly rowId: string; readonly returnTab?: string }
  | { readonly kind: 'section'; readonly sectionId: string; readonly entryId: string }
  | { readonly kind: 'tabPage'; readonly tab: string; readonly page: string }

/** `installed` is the page's own tab; any other value is the id of a `plugins.tab` entry. */
type NavigationState = {
  view: View
  tab: string
  detailTabs: Record<string, 'overview' | 'settings'>
  expandedGroups: string[]
  navScrollTop: number
  detailScrollTop: number
}
type NavigationActions = {
  setView: (draft: NavigationState, view: View) => void
  setTab: (draft: NavigationState, tab: string) => void
  setDetailTab: (draft: NavigationState, name: string, tab: 'overview' | 'settings') => void
  toggleGroup: (draft: NavigationState, groupId: string) => void
  setNavScrollTop: (draft: NavigationState, top: number) => void
  setDetailScrollTop: (draft: NavigationState, top: number) => void
  openUpgradedPackage: (draft: NavigationState, name: string) => void
  forgetRemovedPackages: (draft: NavigationState, removedNames: readonly string[]) => void
}

/**
 * Create plugin page selection before the first page render.
 * @returns the registration-owned navigation store handle.
 */
export function createNavigationStore(): EngineStoreHandle<NavigationState, NavigationActions> {
  return defineStore({
    init: (): NavigationState => ({
      view: { kind: 'list' }, tab: 'installed', detailTabs: {}, expandedGroups: [], navScrollTop: 0, detailScrollTop: 0,
    }),
    actions: {
      setView: (draft, view: View) => {
        draft.view = view
        draft.detailScrollTop = 0
      },
      setTab: (draft, tab: string) => { draft.tab = tab },
      setDetailTab: (draft, name: string, tab: 'overview' | 'settings') => { draft.detailTabs[name] = tab },
      toggleGroup: (draft, groupId: string) => {
        const index = draft.expandedGroups.indexOf(groupId)
        if (index >= 0) draft.expandedGroups.splice(index, 1)
        else draft.expandedGroups.push(groupId)
      },
      setNavScrollTop: (draft, top: number) => { draft.navScrollTop = top },
      setDetailScrollTop: (draft, top: number) => { draft.detailScrollTop = top },
      openUpgradedPackage: (draft, name: string) => {
        draft.tab = 'installed'
        if (draft.view.kind !== 'package' || draft.view.name !== name || draft.view.returnTab !== undefined) {
          draft.view = { kind: 'package', name }
          draft.detailScrollTop = 0
        }
      },
      forgetRemovedPackages: (draft, removedNames: readonly string[]) => {
        if ((draft.view.kind === 'package' || draft.view.kind === 'row') && removedNames.includes(draft.view.name)) {
          draft.view = { kind: 'empty' }
          draft.detailScrollTop = 0
        }
      },
    },
  })
}
