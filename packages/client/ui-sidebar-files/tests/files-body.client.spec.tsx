// @vitest-environment jsdom
/** The files page and its tree, over controlled directory watches and deferred listings. */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { act, cleanup, fireEvent, within } from '@testing-library/react'
import { makeTranslate, RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { RemoteFailure } from '@deepseek-ai/dsh-api-remotes/client'
import { fileAddressFor } from '@deepseek-ai/dsh-util-workspace-path'
import { failureLine } from '../src/client/workspace-tree.ts'
import type { PaneId, TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { DirLevel } from '../src/client/store.ts'
import { zh } from '../src/client/locales.ts'
import { mountBody, PANE, ROOT, SESSION, TAB } from './mount.client.tsx'
import { answer, searchesSettled } from './search-fixture.client.ts'

const ROOT_LEVEL: DirLevel = {
  entries: [
    { name: 'README.md', type: 'file', size: 12 },
    { name: 'src', type: 'directory' },
    { name: '.env', type: 'file', size: 2 },
    { name: 'pipe', type: 'other' },
  ],
  truncated: false,
}

/** The page tab's own content address, as the tab record carries it. */
const PAGE = 'sidebar://files'
const SRC_LEVEL: DirLevel = { entries: [{ name: 'a.ts', type: 'file', size: 1 }], truncated: false }
const WITH_OTHER: DirLevel = { entries: [...ROOT_LEVEL.entries, { name: 'other', type: 'directory' }], truncated: false }
const WITH_DEEP: DirLevel = { entries: [...SRC_LEVEL.entries, { name: 'deep', type: 'directory' }], truncated: false }
const WITH_HIDDEN: DirLevel = { entries: [...ROOT_LEVEL.entries, { name: '.agents', type: 'directory' }], truncated: false }

beforeEach(() => { Element.prototype.scrollIntoView = vi.fn() })
afterEach(() => {
  cleanup()
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
})

/** Row labels in document order. */
function names(root: HTMLElement): string[] {
  return [...root.querySelectorAll('[data-files-entry]')].map(li => li.getAttribute('data-files-path')!)
}

describe('FilesBody', () => {
  it('displays the effective file-tree refresh accelerator', async () => {
    const { view, script } = mountBody(ROOT, { refreshShortcut: { id: 'page.refresh' as never, label: 'Refresh', aliases: [],
      binding: null, keys: ['Ctrl', 'R'], aria: 'Control+R', modified: true, conflicts: [], issue: null } })
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    expect(view.getByRole('button', { name: zh.reload }).getAttribute('aria-keyshortcuts')).toBe('Control+R')
  })
  it('opens at the directory a link named: expands it, marks its row, and scrolls to it', async () => {
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled
    const { view, script } = mountBody(ROOT, { params: { path: `${ROOT}/src` } })
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    await act(() => script.watches.ready(`${ROOT}/src`))
    await act(() => script.settle({ ok: true, value: SRC_LEVEL }))
    const src = view.container.querySelector<HTMLElement>(`[data-files-path="${ROOT}/src"]`)!
    expect(within(src).getByRole('button', { name: 'src' }).getAttribute('aria-expanded')).toBe('true')
    expect(src.querySelector('[aria-current="true"]')).not.toBeNull()
    const scrolledRow = scrolled.mock.contexts[0] as Element | undefined
    expect(scrolledRow?.closest('[data-files-path]')).toBe(src)
    expect(scrolled).toHaveBeenCalledTimes(1)
  })

  it('reveals a named directory once, so a remount of the page neither reopens nor rescrolls it', async () => {
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled
    const h = mountBody(ROOT, { params: { path: `${ROOT}/src` } })
    await act(() => h.script.watches.ready(ROOT))
    await act(() => h.script.settle({ ok: true, value: ROOT_LEVEL }))
    await act(() => h.script.watches.ready(`${ROOT}/src`))
    await act(() => h.script.settle({ ok: true, value: SRC_LEVEL }))
    expect(scrolled).toHaveBeenCalledTimes(1)
    // The reader collapses the folder; switching tabs and back neither reopens nor rescrolls it.
    const src = h.view.container.querySelector<HTMLElement>(`[data-files-path="${ROOT}/src"]`)!
    act(() => { fireEvent.click(within(src).getByRole('button', { name: 'src' })) })
    h.view.unmount()
    const back = h.remount()
    const row = back.container.querySelector<HTMLElement>(`[data-files-path="${ROOT}/src"]`)!
    expect(within(row).getByRole('button', { name: 'src' }).getAttribute('aria-expanded')).toBe('false')
    expect(scrolled).toHaveBeenCalledTimes(1)
  })

  it('keeps walking to the named directory when the page draws again before its listing arrives', async () => {
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled
    const h = mountBody(ROOT, { params: { path: `${ROOT}/src` } })
    // The tree draws again while the walk to the folder is still waiting on its level.
    h.view.unmount()
    const back = h.remount()
    await act(() => h.script.watches.ready(ROOT))
    await act(() => h.script.settle({ ok: true, value: ROOT_LEVEL }))
    await act(() => h.script.watches.ready(`${ROOT}/src`))
    await act(() => h.script.settle({ ok: true, value: SRC_LEVEL }))
    const row = back.container.querySelector<HTMLElement>(`[data-files-path="${ROOT}/src"]`)!
    expect(within(row).getByRole('button', { name: 'src' }).getAttribute('aria-expanded')).toBe('true')
    expect(row.querySelector('[aria-current="true"]')).not.toBeNull()
    expect(scrolled).toHaveBeenCalledTimes(1)
  })

  it('resumes the walk when the tree redraws after its body went', async () => {
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled
    const h = mountBody(ROOT, { params: { path: `${ROOT}/src` } })
    // A drawing that goes and comes back, as the tree and the results share a body.
    act(() => { h.shared.bodyDrawn(PANE, PAGE, null) })
    act(() => { h.shared.bodyDrawn(PANE, PAGE, document.createElement('div')) })
    await act(() => h.script.watches.ready(ROOT))
    await act(() => h.script.settle({ ok: true, value: ROOT_LEVEL }))
    await act(() => h.script.watches.ready(`${ROOT}/src`))
    await act(() => h.script.settle({ ok: true, value: SRC_LEVEL }))
    const row = h.view.container.querySelector<HTMLElement>(`[data-files-path="${ROOT}/src"]`)!
    expect(within(row).getByRole('button', { name: 'src' }).getAttribute('aria-expanded')).toBe('true')
    const scrolledRow = scrolled.mock.contexts[0] as Element | undefined
    expect(scrolledRow?.closest('[data-files-path]')).toBe(row)
  })

  it('leaves another tab\'s drawing to reveal its own file', async () => {
    const h = mountBody(ROOT, { params: { path: `${ROOT}/src` } })
    // The page's walk is still waiting on a listing when a preview tab draws the pane's tree.
    act(() => { h.shared.bodyDrawn(PANE, PAGE, null) })
    act(() => { h.shared.bodyDrawn(PANE, fileAddressFor(SESSION, ROOT, 'other/x.txt'), document.createElement('div')) })
    await act(() => h.script.watches.ready(ROOT))
    await act(() => h.script.settle({ ok: true, value: WITH_OTHER }))
    // The preview's own file, not the page's directory, is what the tree walks to.
    expect(h.script.watches.opened.map(stream => stream.path)).toContain(`${ROOT}/other`)
    expect(h.instance.getSnapshot().byPane[PANE]?.tree?.expanded).not.toContain(`${ROOT}/src`)
  })

  it('reveals a directory a link spells with a trailing separator', async () => {
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled
    const h = mountBody(ROOT, { params: { path: `${ROOT}/src/` } })
    await act(() => h.script.watches.ready(ROOT))
    await act(() => h.script.settle({ ok: true, value: ROOT_LEVEL }))
    await act(() => h.script.watches.ready(`${ROOT}/src`))
    await act(() => h.script.settle({ ok: true, value: SRC_LEVEL }))
    const row = h.view.container.querySelector<HTMLElement>(`[data-files-path="${ROOT}/src"]`)!
    expect(within(row).getByRole('button', { name: 'src' }).getAttribute('aria-expanded')).toBe('true')
    expect(row.querySelector('[aria-current="true"]')).not.toBeNull()
  })

  it('reveals a directory a link spells with a dot segment', async () => {
    // `.` names the directory it sits in, so this link names `src/deep`.
    const h = mountBody(ROOT, { params: { path: `${ROOT}/src/./deep` } })
    await act(() => h.script.watches.ready(ROOT))
    await act(() => h.script.settle({ ok: true, value: ROOT_LEVEL }))
    await act(() => h.script.watches.ready(`${ROOT}/src`))
    await act(() => h.script.settle({ ok: true, value: WITH_DEEP }))
    await act(() => h.script.watches.ready(`${ROOT}/src/deep`))
    await act(() => h.script.settle({ ok: true, value: SRC_LEVEL }))
    const src = h.view.container.querySelector<HTMLElement>(`[data-files-path="${ROOT}/src"]`)!
    const deep = h.view.container.querySelector<HTMLElement>(`[data-files-path="${ROOT}/src/deep"]`)!
    expect(within(src).getByRole('button', { name: 'src' }).getAttribute('aria-expanded')).toBe('true')
    expect(deep.querySelector('[aria-current="true"]')).not.toBeNull()
  })

  it('ends a search when a link names another directory, so the folder it names shows', async () => {
    const h = mountBody(ROOT, { params: { path: `${ROOT}/src` } })
    await act(() => h.script.watches.ready(ROOT))
    await act(() => h.script.settle({ ok: true, value: WITH_OTHER }))
    await act(() => h.script.watches.ready(`${ROOT}/src`))
    await act(() => h.script.settle({ ok: true, value: SRC_LEVEL }))
    // The reader searches first; the results own the drawing until the field is cleared.
    const toggle = h.view.getByRole('button', { name: zh['search.placeholder'] })
    await act(async () => { fireEvent.click(toggle) })
    const input = h.view.container.querySelector<HTMLInputElement>('[data-files-search]')!
    h.searches.answerWith(answer(['src/a.ts']))
    await act(async () => {
      fireEvent.change(input, { target: { value: 'a' } })
      await searchesSettled()
    })
    expect(h.view.container.querySelector('[data-files-body]')?.getAttribute('data-files-view')).toBe('search')
    // A second directory link opens the page at that folder, which ends the search.
    h.placement.params = { path: `${ROOT}/other` }
    h.rerender()
    await act(() => h.script.watches.ready(`${ROOT}/other`))
    await act(() => h.script.settle({ ok: true, value: { entries: [], truncated: false } }))
    expect(h.view.container.querySelector('[data-files-body]')?.getAttribute('data-files-view')).toBe('tree')
    const other = h.view.container.querySelector<HTMLElement>(`[data-files-path="${ROOT}/other"]`)!
    expect(other.querySelector('[aria-current="true"]')).not.toBeNull()
    expect(h.instance.getSnapshot().byPane[PANE]?.search).toBeUndefined()
  })

  it('draws a hidden folder a link opens while hidden entries stay hidden', async () => {
    const h = mountBody(ROOT, { params: { path: `${ROOT}/.agents` } })
    await act(() => h.script.watches.ready(ROOT))
    await act(() => h.script.settle({ ok: true, value: WITH_HIDDEN }))
    await act(() => h.script.watches.ready(`${ROOT}/.agents`))
    await act(() => h.script.settle({ ok: true, value: SRC_LEVEL }))
    // The folder the link named is drawn and marked; its hidden sibling stays out.
    const agents = h.view.container.querySelector<HTMLElement>(`[data-files-path="${ROOT}/.agents"]`)!
    expect(agents.querySelector('[aria-current="true"]')).not.toBeNull()
    expect(within(agents).getByRole('button', { name: '.agents' }).getAttribute('aria-expanded')).toBe('true')
    expect(h.view.container.querySelector(`[data-files-path="${ROOT}/.env"]`)).toBeNull()
  })

  it('draws a hidden folder a link spells through a dot segment', async () => {
    const h = mountBody(ROOT, { params: { path: `${ROOT}/./.agents` } })
    await act(() => h.script.watches.ready(ROOT))
    await act(() => h.script.settle({ ok: true, value: WITH_HIDDEN }))
    await act(() => h.script.watches.ready(`${ROOT}/.agents`))
    await act(() => h.script.settle({ ok: true, value: SRC_LEVEL }))
    // `.` names the directory it sits in, so this link names the hidden folder itself.
    const agents = h.view.container.querySelector<HTMLElement>(`[data-files-path="${ROOT}/.agents"]`)
    expect(agents).not.toBeNull()
    expect(agents!.querySelector('[aria-current="true"]')).not.toBeNull()
  })

  it('scrolls to a directory a link names while results show, when nothing is left to list', async () => {
    const scrolled = vi.fn()
    // A real scroll moves the container; ending the search replaces that container in the same commit.
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled(this)
      const body = this.closest<HTMLElement>('[data-files-body]')
      if (body !== null) body.scrollTop = 120
    }
    const h = mountBody(ROOT)
    await act(() => h.script.watches.ready(ROOT))
    await act(() => h.script.settle({ ok: true, value: WITH_OTHER }))
    // The reader opens the folder first, so the link's walk has every level already listed.
    const src = h.view.container.querySelector<HTMLElement>(`[data-files-path="${ROOT}/src"]`)!
    act(() => { fireEvent.click(within(src).getByRole('button', { name: 'src' })) })
    await act(() => h.script.watches.ready(`${ROOT}/src`))
    await act(() => h.script.settle({ ok: true, value: SRC_LEVEL }))
    // A search takes the drawing over until the link ends it, which also rebinds the body.
    await act(async () => { fireEvent.click(h.view.getByRole('button', { name: zh['search.placeholder'] })) })
    const input = h.view.container.querySelector<HTMLInputElement>('[data-files-search]')!
    h.searches.answerWith(answer(['src/a.ts']))
    await act(async () => {
      fireEvent.change(input, { target: { value: 'a' } })
      await searchesSettled()
    })
    expect(h.view.container.querySelector('[data-files-body]')?.getAttribute('data-files-view')).toBe('search')
    h.placement.params = { path: `${ROOT}/src` }
    h.rerender()
    expect(h.view.container.querySelector('[data-files-body]')?.getAttribute('data-files-view')).toBe('tree')
    const row = h.view.container.querySelector<HTMLElement>(`[data-files-path="${ROOT}/src"]`)!
    expect(row.querySelector('[aria-current="true"]')).not.toBeNull()
    // The walk finished before the body it was drawn in was replaced, so its row still scrolls,
    // and the offset restored for that replacement does not put the view back.
    const scrolledRow = scrolled.mock.calls.at(-1)?.[0] as Element | undefined
    expect(scrolledRow?.closest('[data-files-path]')).toBe(row)
    expect(h.view.container.querySelector<HTMLElement>('[data-files-body]')?.scrollTop).toBe(120)
  })

  it('ends the walk when the reader collapses a folder on the way, and never scrolls it later', async () => {
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled
    const h = mountBody(ROOT, { params: { path: `${ROOT}/src/deep` } })
    await act(() => h.script.watches.ready(ROOT))
    await act(() => h.script.settle({ ok: true, value: WITH_OTHER }))
    // The walk expanded `src` and waits on its listing; collapsing it ends the walk there.
    const src = h.view.container.querySelector<HTMLElement>(`[data-files-path="${ROOT}/src"]`)!
    act(() => { fireEvent.click(within(src).getByRole('button', { name: 'src' })) })
    expect(scrolled).not.toHaveBeenCalled()
    // Opening it again lists the row the link named; the walk it ended does not scroll it.
    const reopened = h.view.container.querySelector<HTMLElement>(`[data-files-path="${ROOT}/src"]`)!
    act(() => { fireEvent.click(within(reopened).getByRole('button', { name: 'src' })) })
    await act(() => h.script.watches.ready(`${ROOT}/src`, 1))
    await act(() => h.script.settle({ ok: true, value: WITH_DEEP }))
    expect(scrolled).not.toHaveBeenCalled()
  })

  it('scrolls the row of the directory named second, not the one marked before it', async () => {
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled
    const h = mountBody(ROOT, { params: { path: `${ROOT}/src` } })
    await act(() => h.script.watches.ready(ROOT))
    await act(() => h.script.settle({ ok: true, value: WITH_OTHER }))
    await act(() => h.script.watches.ready(`${ROOT}/src`))
    await act(() => h.script.settle({ ok: true, value: SRC_LEVEL }))
    h.placement.params = { path: `${ROOT}/other` }
    h.rerender()
    await act(() => h.script.watches.ready(`${ROOT}/other`))
    await act(() => h.script.settle({ ok: true, value: { entries: [], truncated: false } }))
    const other = h.view.container.querySelector<HTMLElement>(`[data-files-path="${ROOT}/other"]`)!
    expect(other.querySelector('[aria-current="true"]')).not.toBeNull()
    const last = scrolled.mock.contexts.at(-1) as Element | undefined
    expect(last?.closest('[data-files-path]')).toBe(other)
  })

  it('keeps a directory the reader collapsed during its walk collapsed', async () => {
    const h = mountBody(ROOT, { params: { path: `${ROOT}/src` } })
    await act(() => h.script.watches.ready(ROOT))
    await act(() => h.script.settle({ ok: true, value: ROOT_LEVEL }))
    // The walk waits on the folder's own listing; the reader collapses it meanwhile.
    const src = h.view.container.querySelector<HTMLElement>(`[data-files-path="${ROOT}/src"]`)!
    act(() => { fireEvent.click(within(src).getByRole('button', { name: 'src' })) })
    h.view.unmount()
    const back = h.remount()
    const row = back.container.querySelector<HTMLElement>(`[data-files-path="${ROOT}/src"]`)!
    expect(within(row).getByRole('button', { name: 'src' }).getAttribute('aria-expanded')).toBe('false')
  })

  it('reveals a directory again once the tree is rooted somewhere else', async () => {
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled
    const h = mountBody(ROOT, { params: { path: `${ROOT}/src` } })
    await act(() => h.script.watches.ready(ROOT))
    await act(() => h.script.settle({ ok: true, value: ROOT_LEVEL }))
    await act(() => h.script.watches.ready(`${ROOT}/src`))
    await act(() => h.script.settle({ ok: true, value: SRC_LEVEL }))
    expect(scrolled).toHaveBeenCalledTimes(1)
    // A page whose Session enters another checkout lists that root afresh and reveals there.
    h.view.unmount()
    h.placement.cwd = `${ROOT}/other`
    h.placement.params = { path: `${ROOT}/other/src` }
    const back = h.remount()
    await act(() => h.script.watches.ready(`${ROOT}/other`))
    await act(() => h.script.settle({ ok: true, value: ROOT_LEVEL }))
    await act(() => h.script.watches.ready(`${ROOT}/other/src`))
    await act(() => h.script.settle({ ok: true, value: SRC_LEVEL }))
    expect(back.container.querySelector<HTMLElement>(`[data-files-path="${ROOT}/other/src"] [aria-current="true"]`)).not.toBeNull()
    expect(scrolled).toHaveBeenCalledTimes(2)
  })

  it('resolves a relative directory against the session\'s working directory', async () => {
    const { script } = mountBody(ROOT, { params: { path: 'src' } })
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    await act(() => script.watches.ready(`${ROOT}/src`))
    expect(script.list).toHaveBeenCalledWith(SESSION, { path: `${ROOT}/src` }, expect.any(AbortSignal))
  })

  it('marks nothing when the page is opened without a directory', async () => {
    const { view, script } = mountBody()
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    expect(view.container.querySelector('[aria-current="true"]')).toBeNull()
  })

  it('says so when the session has no workspace directory, and asks for nothing', () => {
    const { view, script } = mountBody(null)
    expect(view.container.querySelector('[data-files-state="no-workspace"]')?.textContent).toBe(zh.noWorkspace)
    expect(script.list).not.toHaveBeenCalled()
  })

  it('heads the page with the root and reload, and fills the rest with a headerless tree that stays shown', async () => {
    const viewport = { matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }
    vi.stubGlobal('matchMedia', () => viewport)
    onTestFinished(() => { vi.unstubAllGlobals() })
    const { view, script, instance, tabActions } = mountBody()
    expect(viewport.addEventListener).not.toHaveBeenCalled()
    await act(() => script.watches.ready(ROOT))
    const page = view.container.querySelector('[data-files-page]')!
    const header = page.firstElementChild!
    expect(header.querySelector('[data-files-path]')?.getAttribute('title')).toBe(ROOT)
    expect([...header.querySelectorAll('button:not([data-files-auto-refresh])')].map(button => button.getAttribute('aria-label')))
      .toEqual([zh.reload, zh['search.placeholder']])
    const content = page.querySelector('[data-files-content]')!
    expect(content.children).toHaveLength(1)
    const navigator = content.firstElementChild!
    expect(navigator.getAttribute('data-files-navigator')).toBe(PANE)
    expect(navigator.querySelector('[data-files-reload], [data-files-path]:not(li)')).toBeNull()
    // The tree fills the page: it neither floats nor resizes.
    expect(navigator.hasAttribute('data-files-navigator-mode')).toBe(false)
    expect(view.queryByRole('separator')).toBeNull()
    expect(view.container.querySelector('[data-files-navigator-toggle]')).toBeNull()
    // Escape and a hidden choice for the pane leave the page's tree shown.
    fireEvent.keyDown(navigator, { key: 'Escape' })
    act(() => { instance.actions.shown(PANE, false) })
    expect(view.container.querySelector('[data-files-navigator]')).not.toBeNull()
    expect(view.getByRole('button', { name: zh.reload }).hasAttribute('disabled')).toBe(false)
    const bound = tabActions.bindCommands.mock.lastCall?.[0]
    expect(typeof bound?.refresh).toBe('function')
  })

  it('defers a files-page focus request until its pane attaches without changing the preview-tree choice', () => {
    const h = mountBody()
    const paneId = 'pane-before-attach' as PaneId
    const navigator = document.createElement('aside')
    h.view.container.append(navigator)
    const controller = new AbortController()
    onTestFinished(() => { controller.abort() })
    h.face.navigatorDrawn(paneId, navigator, false)
    h.face.focus(paneId)
    expect(h.instance.getSnapshot().byPane[paneId]).toBeUndefined()
    h.face.attach(paneId, 'tab-before-attach' as TabId, controller.signal)
    expect(h.instance.getSnapshot().byPane[paneId]).toMatchObject({ open: undefined, searchBarOpen: true })
    h.face.navigatorDrawn(paneId, null, false)
    navigator.remove()
  })

  it('starts with the search bar collapsed and retains the query and results through collapse and remount', async () => {
    const h = mountBody()
    await act(() => h.script.watches.ready(ROOT))
    await act(() => h.script.settle({ ok: true, value: ROOT_LEVEL }))
    const toggle = h.view.getByRole('button', { name: zh['search.placeholder'] })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(h.view.queryByRole('searchbox')).toBeNull()
    expect(h.beside(TAB)).toBe(true)
    await act(async () => { fireEvent.click(toggle) })
    const input = h.view.container.querySelector<HTMLInputElement>('[data-files-search]')!
    expect(document.activeElement).toBe(input)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(h.instance.getSnapshot().byPane[PANE]?.open).toBeUndefined()
    h.searches.answerWith(answer(['src/target.ts']))
    await act(async () => {
      fireEvent.change(input, { target: { value: 'target' } })
      await searchesSettled()
    })
    const search = h.instance.getSnapshot().byPane[PANE]!.search
    const body = h.view.container.querySelector('[data-files-body]')!
    expect(body.getAttribute('data-files-view')).toBe('search')
    expect(names(h.view.container)).toContain(`${ROOT}/src/target.ts`)
    fireEvent.click(toggle)
    expect(document.activeElement).toBe(toggle)
    expect(h.view.queryByRole('searchbox')).toBeNull()
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(h.instance.getSnapshot().byPane[PANE]!.query).toBe('target')
    expect(h.instance.getSnapshot().byPane[PANE]!.search).toBe(search)
    expect(h.view.container.querySelector('[data-files-body]')).toBe(body)
    h.view.unmount()
    const back = h.remount()
    expect(back.queryByRole('searchbox')).toBeNull()
    expect(names(back.container)).toContain(`${ROOT}/src/target.ts`)
    await act(async () => { fireEvent.click(back.getByRole('button', { name: zh['search.placeholder'] })) })
    expect(back.container.querySelector<HTMLInputElement>('[data-files-search]')?.value).toBe('target')
    expect(h.search).toHaveBeenCalledTimes(1)
  })

  it('keeps focus in the tree when Escape clears results while the search bar is collapsed', async () => {
    const h = mountBody()
    await act(() => h.script.watches.ready(ROOT))
    await act(() => h.script.settle({ ok: true, value: ROOT_LEVEL }))
    const toggle = h.view.getByRole('button', { name: zh['search.placeholder'] })
    await act(async () => { fireEvent.click(toggle) })
    h.searches.answerWith(answer(['src/target.ts']))
    await act(async () => {
      fireEvent.change(h.view.getByRole('searchbox'), { target: { value: 'target' } })
      await searchesSettled()
    })
    fireEvent.click(toggle)
    const result = h.view.container.querySelector<HTMLElement>(`[data-files-path="${ROOT}/src/target.ts"] button`)!
    result.focus()
    await act(async () => { fireEvent.keyDown(result, { key: 'Escape' }) })
    const body = h.view.container.querySelector('[data-files-body]')!
    expect(body.getAttribute('data-files-view')).toBe('tree')
    expect(h.instance.getSnapshot().byPane[PANE]!.query).toBe('')
    expect(h.view.queryByRole('searchbox')).toBeNull()
    expect(document.activeElement).toBe(body)
  })

  it('keeps a search running and draws its answer while the search bar is collapsed', async () => {
    const h = mountBody()
    await act(() => h.script.watches.ready(ROOT))
    await act(() => h.script.settle({ ok: true, value: ROOT_LEVEL }))
    const toggle = h.view.getByRole('button', { name: zh['search.placeholder'] })
    await act(async () => { fireEvent.click(toggle) })
    h.searches.answerWith(undefined)
    fireEvent.change(h.view.getByRole('searchbox'), { target: { value: 'target' } })
    const running = h.searches.started[0]!
    fireEvent.click(toggle)
    expect(running.signal.aborted).toBe(false)
    expect(h.view.container.querySelector('[data-files-body]')?.getAttribute('aria-busy')).toBe('true')
    await act(async () => {
      running.settle(answer(['src/target.ts']))
      await searchesSettled()
    })
    expect(h.view.queryByRole('searchbox')).toBeNull()
    expect(names(h.view.container)).toContain(`${ROOT}/src/target.ts`)
    expect(h.view.container.querySelector('[data-files-body]')?.getAttribute('aria-busy')).toBe('false')
    await act(async () => { h.face.focus(PANE) })
    expect(h.view.container.querySelector<HTMLInputElement>('[data-files-search]')?.value).toBe('target')
    expect(document.activeElement).toBe(h.view.getByRole('searchbox'))
    expect(h.search).toHaveBeenCalledTimes(1)
  })

  it('closes search settings when the toolbar collapses the search bar', async () => {
    const h = mountBody()
    await act(() => h.script.watches.ready(ROOT))
    await act(() => h.script.settle({ ok: true, value: ROOT_LEVEL }))
    const toggle = h.view.getByRole('button', { name: zh['search.placeholder'] })
    await act(async () => { fireEvent.click(toggle) })
    fireEvent.click(h.view.getByRole('button', { name: zh['search.settings'] }))
    expect(h.view.queryByRole('dialog')).not.toBeNull()
    fireEvent.click(toggle)
    expect(h.view.queryByRole('dialog')).toBeNull()
    await act(async () => { fireEvent.click(toggle) })
    expect(h.view.queryByRole('dialog')).toBeNull()
  })

  it('lists the root on mount, heads it with its path split at the last segment, and draws directories first with dotfiles shown once the reader asks', async () => {
    const { view, script } = mountBody()
    expect(script.list).not.toHaveBeenCalled()
    await act(() => script.watches.ready(ROOT))
    expect(script.list).toHaveBeenCalledWith(SESSION, { path: ROOT }, expect.any(AbortSignal))
    expect(view.container.querySelector('[data-files-row="loading"]')).not.toBeNull()
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    expect(view.container.querySelector('[data-files-state="tree"]')?.getAttribute('data-files-root')).toBe(ROOT)
    const path = view.container.querySelector('[data-files-path]')
    expect(path?.getAttribute('title')).toBe(ROOT)
    expect([...path?.firstElementChild?.children ?? []].map(span => span.textContent)).toEqual(['/work/', 'app'])
    expect(names(view.container)).toEqual([`${ROOT}/src`, `${ROOT}/pipe`, `${ROOT}/README.md`])
    await act(async () => { fireEvent.click(view.getByRole('button', { name: zh['search.placeholder'] })) })
    act(() => { fireEvent.click(view.getByRole('button', { name: zh['search.showHidden'] })) })
    expect(names(view.container)).toEqual([`${ROOT}/src`, `${ROOT}/.env`, `${ROOT}/pipe`, `${ROOT}/README.md`])
    const envIcon = view.container.querySelector(`[data-files-path="${ROOT}/.env"] svg`)?.innerHTML
    const readmeIcon = view.container.querySelector(`[data-files-path="${ROOT}/README.md"] svg`)?.innerHTML
    expect(envIcon).not.toBe(readmeIcon)
  })

  it('heads a separator-only root by the root itself, since it has no final segment', async () => {
    const { view, script } = mountBody('/')
    await act(() => script.watches.ready('/'))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    const path = view.container.querySelector('[data-files-path]')
    expect([...path?.firstElementChild?.children ?? []].map(span => span.textContent)).toEqual(['/'])
    expect(names(view.container)).toEqual(['/src', '/pipe', '/README.md'])
  })

  it('marks the root path clipped while its text is wider than its box, re-reading on resize', async () => {
    class FakeResizeObserver implements ResizeObserver {
      static readonly instances: FakeResizeObserver[] = []
      readonly observe = vi.fn()
      readonly unobserve = vi.fn()
      readonly disconnect = vi.fn()
      constructor(private readonly callback: ResizeObserverCallback) {
        FakeResizeObserver.instances.push(this)
      }

      fire(): void {
        this.callback([], this)
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    let boxWidth = 300
    const offsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
    const clientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 200 })
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => boxWidth })
    try {
      const { view, script } = mountBody()
      await act(() => script.watches.ready(ROOT))
      await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
      const path = view.container.querySelector<HTMLElement>('[data-files-path]')
      const text = path?.firstElementChild
      expect(path?.hasAttribute('data-path-clipped')).toBe(false)
      // The navigator observes its row too; the path label observes itself.
      const observer = FakeResizeObserver.instances.find(candidate => candidate.observe.mock.calls.some(([target]) => target === path))
      if (observer === undefined) throw new Error('expected the path to observe its size')
      expect(observer.observe).toHaveBeenCalledWith(path)
      expect(observer.observe).toHaveBeenCalledWith(text)

      boxWidth = 120
      act(() => { observer.fire() })
      expect(path?.hasAttribute('data-path-clipped')).toBe(true)

      boxWidth = 300
      act(() => { observer.fire() })
      expect(path?.hasAttribute('data-path-clipped')).toBe(false)
      view.unmount()
      expect(observer.disconnect).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
      for (const [name, descriptor] of [['offsetWidth', offsetWidth], ['clientWidth', clientWidth]] as const) {
        if (descriptor === undefined) Reflect.deleteProperty(HTMLElement.prototype, name)
        else Object.defineProperty(HTMLElement.prototype, name, descriptor)
      }
    }
  })

  it('reopening a directory shows its cache and replaces it after the new subscription is ready', async () => {
    const { view, script } = mountBody()
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    const dir = within(view.container.querySelector<HTMLElement>(`[data-files-path="${ROOT}/src"]`)!).getByRole('button', { name: 'src' })
    act(() => { fireEvent.click(dir) })
    expect(script.list).toHaveBeenCalledTimes(1)
    const childStream = await act(() => script.watches.ready(`${ROOT}/src`))
    expect(script.list).toHaveBeenLastCalledWith(SESSION, { path: `${ROOT}/src` }, expect.any(AbortSignal))
    expect(dir.getAttribute('aria-expanded')).toBe('true')
    await act(() => script.settle({ ok: true, value: { entries: [{ name: 'a.ts', type: 'file' }], truncated: false } }))
    expect(names(view.container)).toContain(`${ROOT}/src/a.ts`)
    act(() => { fireEvent.click(dir) })
    expect(childStream.signal.aborted).toBe(true)
    await childStream.released.promise
    expect(dir.getAttribute('aria-expanded')).toBe('false')
    expect(names(view.container)).not.toContain(`${ROOT}/src/a.ts`)
    act(() => { fireEvent.click(dir) })
    expect(names(view.container)).toContain(`${ROOT}/src/a.ts`)
    expect(script.list).toHaveBeenCalledTimes(2)
    await act(() => script.watches.ready(`${ROOT}/src`, 1))
    expect(script.list).toHaveBeenCalledTimes(3)
    expect(names(view.container)).toContain(`${ROOT}/src/a.ts`)
    await act(() => script.settle({ ok: true, value: { entries: [{ name: 'b.ts', type: 'file' }], truncated: false } }))
    expect(names(view.container)).toContain(`${ROOT}/src/b.ts`)
    expect(names(view.container)).not.toContain(`${ROOT}/src/a.ts`)
  })

  it.each([false, true])('opens a file without replacing the page (floating: %s)', async (isFloating) => {
    const { view, script, tabActions, instance } = mountBody(ROOT, { isFloating })
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    fireEvent.click(within(view.container.querySelector<HTMLElement>(`[data-files-path="${ROOT}/README.md"]`)!).getByRole('button', { name: 'README.md' }))
    // Every row sits under the tree's root, so the address is the path relative to it.
    const address = fileAddressFor(SESSION, ROOT, `${ROOT}/README.md`)
    if (isFloating) expect(tabActions.openResource).toHaveBeenCalledExactlyOnceWith(address)
    else expect(tabActions.openResource).toHaveBeenCalledExactlyOnceWith(address, { paneId: PANE })
    // The page writes no tree choice for its pane, where the file it appends draws.
    expect(instance.getSnapshot().byPane[PANE]?.open).toBeUndefined()
    expect(view.container.querySelector('[data-files-navigator]')).not.toBeNull()
    const other = view.container.querySelector(`[data-files-path="${ROOT}/pipe"]`)!
    expect(other.querySelector('button')).toBeNull()
    expect(other.querySelector('[aria-disabled="true"]')?.getAttribute('title')).toBe(zh['entry.other'])
  })

  it('marks a cut listing and an empty one', async () => {
    const { view, script } = mountBody()
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: { entries: [{ name: 'd', type: 'directory' }], truncated: true } }))
    expect(view.container.querySelector('[data-files-row="truncated"]')?.textContent).toBe(zh.truncated)
    act(() => { fireEvent.click(within(view.container.querySelector<HTMLElement>(`[data-files-path="${ROOT}/d"]`)!).getByRole('button', { name: 'd' })) })
    await act(() => script.watches.ready(`${ROOT}/d`))
    await act(() => script.settle({ ok: true, value: { entries: [], truncated: false } }))
    expect(view.container.querySelector('[data-files-row="empty"]')?.textContent).toBe(zh.empty)
  })

  it('shows a failed level under its directory in terms of the directory', async () => {
    const { view, script } = mountBody()
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({
      ok: false,
      error: new RemoteError('workspace-file/not-found', 'gone', { path: ROOT }),
    }))
    expect(view.container.querySelector('[data-files-row="failed"]')?.textContent).toBe(zh['error.notFound'])
    expect(view.container.querySelector('[data-files-row="empty"]')).toBeNull()
  })

  it('shows a refresh failure beside the existing directory rows and clears it on retry', async () => {
    const { view, script } = mountBody()
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    const rows = names(view.container)
    const reload = view.getByRole('button', { name: zh.reload })
    act(() => { fireEvent.click(reload) })
    await act(() => script.settle({
      ok: false, error: new RemoteError('workspace-file/not-found', 'gone', { path: ROOT }),
    }))
    expect(view.container.querySelector('[data-files-row="failed"]')?.textContent).toBe(zh['error.notFound'])
    expect(names(view.container)).toEqual(rows)
    act(() => { fireEvent.click(reload) })
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    expect(view.container.querySelector('[data-files-row="failed"]')).toBeNull()
    expect(names(view.container)).toEqual(rows)
  })

  it.each(['button', 'shortcut'])('%s refreshes expanded nodes without clearing cached rows or the scroll position', async (source) => {
    const { view, script, instance, tabActions } = mountBody()
    const child = `${ROOT}/src`
    const collapsed = `${ROOT}/docs`
    const rootStream = await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    act(() => { fireEvent.click(within(view.container.querySelector<HTMLElement>(`[data-files-path="${child}"]`)!).getByRole('button', { name: 'src' })) })
    await act(() => script.watches.ready(child))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    act(() => { instance.actions.loaded(PANE, collapsed, ROOT_LEVEL) })
    const cached = instance.getSnapshot().byPane[PANE]!.tree!
    const childRow = view.container.querySelector(`[data-files-path="${child}"]`)
    const body = view.container.querySelector('[data-files-body]')!
    fireEvent.scroll(body, { target: { scrollTop: 120 } })

    act(() => {
      if (source === 'button') fireEvent.click(view.container.querySelector('[data-files-reload]')!)
      else tabActions.bindCommands.mock.calls.at(-1)![0].refresh!()
    })
    expect(script.list.mock.calls.slice(2).map(call => call[1].path)).toEqual([ROOT])
    expect(script.list).toHaveBeenLastCalledWith(SESSION, { path: ROOT }, rootStream.signal)
    // A level listed again keeps its entries, marked as refreshing.
    expect(instance.getSnapshot().byPane[PANE]!.tree!.levels)
      .toEqual({ ...cached.levels, [ROOT]: { ...cached.levels[ROOT], refreshing: true } })
    expect(view.container.querySelector('[data-files-row="loading"]')).toBeNull()
    await act(async () => {
      await script.settle({ ok: true, value: ROOT_LEVEL })
      await script.waitForList(3)
    })
    expect(script.list.mock.calls.slice(2).map(call => call[1].path)).toEqual([ROOT, child])
    expect(instance.getSnapshot().byPane[PANE]!.tree!.levels)
      .toEqual({ ...cached.levels, [child]: { ...cached.levels[child], refreshing: true } })
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    expect(view.container.querySelector(`[data-files-path="${child}"]`)).toBe(childRow)
    expect(body.scrollTop).toBe(120)
    expect(instance.getSnapshot().byPane[PANE]!.tree!.expanded).toEqual([ROOT, child])
    expect(script.watches.opened.map(stream => stream.path)).toEqual([ROOT, child])
    expect(view.container.querySelector('[data-files-reload]')?.getAttribute('aria-label')).toBe(zh.reload)
  })

  it('keeps the automatic control hidden and enabled by default, with manual reload independent of its setting', async () => {
    const { view, script, instance } = mountBody()
    const stream = await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    const automatic = view.container.querySelector('[data-files-auto-refresh]')!
    expect(automatic.closest('span[hidden]')).not.toBeNull()
    expect(automatic.getAttribute('aria-pressed')).toBe('true')
    expect(view.queryByRole('button', { name: zh.autoRefresh })).toBeNull()
    expect(view.getByRole('button', { name: zh.reload })).toBeDefined()
    act(() => { fireEvent.click(automatic) })
    expect(automatic.getAttribute('aria-pressed')).toBe('false')
    await act(() => stream.deliver('change'))
    expect(script.list).toHaveBeenCalledTimes(1)
    act(() => { fireEvent.click(view.getByRole('button', { name: zh.reload })) })
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    expect(script.list).toHaveBeenCalledTimes(2)
    expect(instance.getSnapshot().byPane[PANE]!.tree!.autoRefresh).toBe(false)
    expect(automatic.getAttribute('aria-pressed')).toBe('false')
  })
})

describe('failureLine', () => {
  const t = makeTranslate(zh)

  it('names each directory failure', () => {
    expect(failureLine(t, new RemoteError('workspace-file/not-found', 'x', { path: 'p' }))).toBe(zh['error.notFound'])
    expect(failureLine(t, new RemoteError('workspace-file/outside-workspace', 'x', { path: 'p' })))
      .toBe(zh['error.outsideWorkspace'])
    expect(failureLine(t, new RemoteError('workspace-file/not-directory', 'x', { path: 'p', kind: 'file' })))
      .toBe(zh['error.notDirectory'])
  })

  it('carries an unclassified failure\'s own message', () => {
    const failure = { code: 'remote/transport', message: 'socket closed' } as unknown as RemoteFailure
    expect(failureLine(t, failure)).toBe('读取失败：socket closed')
  })
})


it('opens the clicked file menu in its pane without activating the file', async () => {
  const h = mountBody()
  await act(() => h.script.watches.ready(ROOT))
  await act(() => h.script.settle({ ok: true, value: ROOT_LEVEL }))
  const row = h.view.container.querySelector(`[data-files-path="${ROOT}/README.md"] button`)!
  fireEvent.contextMenu(row, { clientX: 45, clientY: 56 })
  expect(h.shared.openMenu).toHaveBeenCalledWith({ kind: 'file', value: { sessionId: SESSION, path: `${ROOT}/README.md`, paneId: 'pane-1' } }, { x: 45, y: 56 })
  expect(h.tabActions.openResource).not.toHaveBeenCalled()
})

it('opens menus for a collapsed folder and the root without expanding or activating a file', async () => {
  const h = mountBody()
  await act(() => h.script.watches.ready(ROOT))
  await act(() => h.script.settle({ ok: true, value: ROOT_LEVEL }))
  const folder = h.view.getByRole('button', { name: 'src' })
  fireEvent.contextMenu(folder, { clientX: 20, clientY: 30 })
  expect(h.shared.openMenu).toHaveBeenLastCalledWith({ kind: 'directory', value: { sessionId: SESSION, path: `${ROOT}/src` } }, { x: 20, y: 30 })
  expect(folder.getAttribute('aria-expanded')).toBe('false')
  fireEvent.contextMenu(h.view.container.querySelector('[data-path-label]')!, { clientX: 10, clientY: 15 })
  expect(h.shared.openMenu).toHaveBeenLastCalledWith({ kind: 'directory', value: { sessionId: SESSION, path: ROOT } }, { x: 10, y: 15 })
  expect(h.tabActions.openResource).not.toHaveBeenCalled()
})

it('keeps the execution host on the tree row and root menus', async () => {
  const h = mountBody('/local', { host: { id: 'build', cwd: ROOT } })
  await act(() => h.script.watches.ready(ROOT))
  await act(() => h.script.settle({ ok: true, value: ROOT_LEVEL }))
  fireEvent.contextMenu(h.view.container.querySelector(`[data-files-path="${ROOT}/README.md"] button`)!)
  expect(h.shared.openMenu.mock.calls[0]?.[0]).toMatchObject({ kind: 'file', value: { path: `${ROOT}/README.md`, hostId: 'build' } })
  fireEvent.contextMenu(h.view.container.querySelector('[data-path-label]')!)
  expect(h.shared.openMenu.mock.calls[1]?.[0]).toMatchObject({ kind: 'directory', value: { path: ROOT, hostId: 'build' } })
})
