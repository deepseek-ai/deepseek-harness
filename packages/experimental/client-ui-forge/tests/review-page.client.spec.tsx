// @vitest-environment jsdom
/**
 * The review page: its lists beside the shown change request, the reader's choices in the page store, the refresh,
 * the conversation it records for a change request, the changes view it embeds with its quotes into that conversation,
 * and that view without plugin slots.
 */
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import './fonts-dom.client.ts'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate, responsiveHooks } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionAreaProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ChangeRequestSnapshot, ForgeCommitList, ForgeReviewThread, ForgeThreadId } from '@deepseek-ai/dsh-experimental-forge/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { RemoteError, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ChangeRequestActions } from '../src/client/ChangeRequestCard.tsx'
import type { ViewAnnotations } from '../src/client/annotations.ts'
import type { ForgeLensDescription } from '../src/client/changes-service.ts'
import { createChangesStore } from '../src/client/changes-store.ts'
import { ChangesView, type ChangesTabProps, type ChangesViewProps, type ChangesViewTab } from '../src/client/ChangesTab.tsx'
import { en } from '../src/client/locales.ts'
import type { ReviewChatFace } from '../src/client/review-page/ReviewChat.tsx'
import { ReviewDetailPane, type ForgeReviewDetailInput, type ReviewDetailPaneProps } from '../src/client/review-page/ReviewDetailPane.tsx'
import { ReviewPage, type ReviewChangesFace, type ReviewPageProps } from '../src/client/review-page/ReviewPage.tsx'
import { ReviewQueue } from '../src/client/review-queue.ts'
import { changesTabOf, createReviewStore } from '../src/client/review-page/review-store.ts'
import type { ForgeReviewConversationProps } from '../src/client/slots.ts'
import type { StreamSnapshot } from '../src/client/source.ts'
import { ViewedFiles } from '../src/client/viewed-files.ts'
import css from '../src/client/review-page/ReviewPage.module.css'
import type {
  ForgeChangeRequestDiff, ForgeDiffFile, ForgeExtensionState, ForgeReviewChangeRequest, ForgeReviewFrame, ForgeReviewQuery,
} from '../src/types.ts'
import { entry, ready, ref, snapshot } from './client-fixtures.client.ts'
import { stubPanelRoom } from './panel-room.client.ts'
import { description, failedList, fed, frame, host, list, prUrl, reviewed, summary, type Fed } from './review-fixtures.client.ts'
import { reviewThread } from './thread-fixtures.client.ts'

/** The lists as the page first reads them: the open change requests of every author in every repository. */
const EVERY: ForgeReviewQuery = { repository: null, states: ['open'], order: 'updated', author: null }

const t = makeTranslate(en)
const S1 = brandString<SessionId>('s1')
const URL7 = prUrl(7)
const HEAD = 'a'.repeat(40)

beforeEach(() => {
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
})

function ok<T>(value: T): RemoteResult<T> {
  return { ok: true, value }
}

/** Let the streams and reads the page awaits settle. */
async function settle(): Promise<void> {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

/** A promise the test settles by hand. */
function deferred<T>() {
  let settle: (value: T) => void = () => {}
  const promise = new Promise<T>((resolve) => { settle = resolve })
  return { promise, settle }
}

/** New side of `src/app.ts`, whose one hunk replaces its fourth line. */
const APP_TEXT = ['const a1 = 1', 'const a2 = 2', 'const a3 = 3', 'const y = 4', 'const a5 = 5'].join('\n') + '\n'
const APP: ForgeDiffFile = {
  path: 'src/app.ts', previousPath: null, status: 'modified', binary: false, oversized: false, untracked: false, submodule: false, layer: 'implementation',
  digest: 'digest', additions: 1, deletions: 1,
  hunks: [{
    oldStart: 3, oldLines: 3, newStart: 3, newLines: 3, lines: [' const a3 = 3', '-const x = 4', '+const y = 4', ' const a5 = 5'],
  }],
}
const CHANGE: ForgeChangeRequestDiff = { headSha: HEAD, files: [APP], localAhead: null, fileUrls: {} }
const COMMITS: ForgeCommitList = { headSha: HEAD, commits: [], truncated: false }

/** A thread on the new side of line 4 of `src/app.ts`, written at the head. */
const THREAD: ForgeReviewThread = reviewThread({
  id: 't1' as ForgeThreadId, path: 'src/app.ts', current: { commit: HEAD, startLine: 4, endLine: 4 },
  original: { commit: HEAD, startLine: 4, endLine: 4 }, diffHunk: APP.hunks[0]?.lines.join('\n') ?? null,
})

/** The reads and writes of a changes view showing #7 with `threads`, each recorded. */
function changesFaces(threads: readonly ForgeReviewThread[] = []): ReviewChangesFace {
  const local = async (): Promise<never> => await Promise.reject(new Error('no local changes'))
  // Like the plugin, return one queue for the tab's lifetime rather than a new one per render.
  const queue = new ReviewQueue('review-page-test')
  return {
    localDiff: vi.fn(local),
    localWrite: vi.fn(local),
    diffBases: vi.fn(local),
    localText: vi.fn(local),
    localCommits: vi.fn(local),
    changeRequestDiff: vi.fn(async () => ok(CHANGE)),
    changeRequestCommits: vi.fn(async () => ok(COMMITS)),
    viewedFiles: new ViewedFiles('review-page-test'),
    changeRequestViewed: vi.fn(async () => ok(null)),
    setFileViewed: vi.fn(async () => ok(undefined)),
    changeRequestText: vi.fn(async () => ok(APP_TEXT)),
    changeRequestReview: vi.fn(async () => ok({
      headSha: HEAD, viewer: 'lin', threads, truncated: false, pendingReview: null, viewerCanReview: true,
      reviewEvents: ['comment', 'approve', 'request-changes'] as const,
    })),
    changeRequestReviewWrite: vi.fn(async () => ok({ ok: true as const })),
    submitReview: vi.fn(async () => ok({ ok: true as const, url: URL7 })),
    reviewQueue: vi.fn(() => queue),
    openLink: vi.fn(),
    copyPath: vi.fn(),
    createChangeRequest: vi.fn(),
    report: vi.fn(),
    changesLens: vi.fn(() => { throw new Error('no lenses') }),
  }
}

/** Render the review page with hand-fed list and change request streams, review `threads`, and every face recorded. */
function renderPage(threads: readonly ForgeReviewThread[] = []) {
  const store = createReviewStore().create()
  const lists: Fed<ForgeReviewFrame>[] = []
  const details: Fed<ForgeReviewChangeRequest>[] = []
  const refreshes: ReturnType<typeof deferred<undefined>>[] = []
  const shown: (() => void)[] = []
  const changes = changesFaces(threads)
  const chat = {
    connect: vi.fn<ReviewChatFace['connect']>(async () => S1),
    connectWorkspace: vi.fn<ReviewChatFace['connectWorkspace']>(async () => S1),
    workspaceFailed: vi.fn<ReviewChatFace['workspaceFailed']>(),
    // Only the identity the chat tab hands back to the face is supplied.
    retain: vi.fn<ReviewChatFace['retain']>(sessionId =>
      ({ sessionId, release: () => {} }) as Pick<SessionReference, 'sessionId' | 'release'> as SessionReference),
    stage: vi.fn<ReviewChatFace['stage']>(),
    fill: vi.fn<ReviewChatFace['fill']>(async () => {}),
    openInMain: vi.fn<ReviewChatFace['openInMain']>(),
    requestWorktree: vi.fn<ReviewChatFace['requestWorktree']>(),
  }
  const pluginNavigation = createSnapshotStore(false)
  const conversations: ForgeReviewConversationProps[] = []
  const renderSlot = ((_key: string, owner: ForgeReviewConversationProps) => {
    conversations.push(owner)
    return <div data-review-conversation="" />
  }) as ReviewDetailPaneProps['renderSlot']
  function SessionProvider({ children }: SessionAreaProps): ReactNode {
    return <>{children}</>
  }
  const openChangeRequest = vi.fn((url: string, signal: AbortSignal) => {
    const stream = fed<ForgeReviewChangeRequest>(url, signal)
    details.push(stream)
    return stream
  })
  const subscribeReset = () => () => {}
  const openHostSettings = vi.fn()
  const actionsFor = vi.fn((_url: string, showChanges: () => void): ChangeRequestActions => {
    shown.push(showChanges)
    return { openLink: vi.fn(), copyLink: vi.fn(), retry: vi.fn(), viewChanges: () => { showChanges() } }
  })
  const services = {
    changes, chat,
    quoteReview: vi.fn<ReviewDetailPaneProps['quoteReview']>(() => true),
    quoteThread: vi.fn<ReviewDetailPaneProps['quoteThread']>(() => true),
    readDescription: vi.fn<ReviewDetailPaneProps['readDescription']>(async () => ok(description('Body'))),
    readActivity: vi.fn<ReviewDetailPaneProps['readActivity']>(async () => ok(null)),
    addComment: vi.fn<ReviewDetailPaneProps['addComment']>(async () => ok(undefined)),
    openHostSettings, openChangeRequest, subscribeReset, actionsFor,
  }
  const props: ReviewPageProps = {
    useLocale: bindSnapshotSelector(createSnapshotStore('en')),
    usePluginNavigation: bindSnapshotSelector(pluginNavigation),
    openLists: vi.fn(({ repository }: ForgeReviewQuery, signal: AbortSignal) => {
      const stream = fed<ForgeReviewFrame>(repository === null ? '' : `${repository.host} ${repository.owner}/${repository.name}`, signal)
      lists.push(stream)
      return stream
    }),
    openChangeRequest,
    subscribeReset,
    refresh: vi.fn(() => {
      const refresh = deferred<undefined>()
      refreshes.push(refresh)
      return refresh.promise
    }),
    openHostSettings,
    actionsFor,
    copyText: vi.fn(),
    useStore: bindSnapshotSelector(store),
    actions: store.actions,
    useMediaQuery: responsiveHooks().useMediaQuery,
    renderFactorySlot: ((name: string, input: ForgeReviewDetailInput) => {
      if (name !== 'forge.review.detail') throw new Error(`unexpected factory ${name}`)
      const detail = {
        ...input, ...services, renderSlot, SessionProvider, t,
        useLocale: props.useLocale, usePluginNavigation: props.usePluginNavigation, useMediaQuery: props.useMediaQuery,
        useStore: props.useStore, actions: props.actions,
      } as never as ReviewDetailPaneProps
      return <ReviewDetailPane {...detail} />
    }) as ReviewPageProps['renderFactorySlot'],
    t,
  }
  const view = render(<ReviewPage {...props} />)
  const last = <F,>(streams: readonly Fed<F>[]): Fed<F> => {
    const stream = streams.at(-1)
    if (stream === undefined) throw new Error('no stream opened')
    return stream
  }
  const page = (): HTMLElement => {
    const element = view.container.querySelector(`.${css.page}`)
    if (!(element instanceof HTMLElement)) throw new Error('no page')
    return element
  }
  return {
    view, props, services, store, lists, details, refreshes, shown, changes, chat, conversations, page, pluginNavigation,
    renderSlot, SessionProvider,
    list: () => last(lists), detail: () => last(details),
  }
}

/** Show #7 with its first status read. */
async function select(b: ReturnType<typeof renderPage>): Promise<void> {
  b.list().push(frame(host({ 'review-requested': list([summary(7), summary(8)]) })))
  await settle()
  fireEvent.click(b.view.container.querySelector(`[data-forge-review-item="${URL7}"]`) ?? document.body)
  b.detail().push(reviewed(7))
  await settle()
}

/** Show the changes tab of #7 and return its `src/app.ts` section once read. */
async function showChanges(b: ReturnType<typeof renderPage>): Promise<HTMLElement> {
  await select(b)
  fireEvent.click(b.view.getByRole('tab', { name: /^Changes/ }))
  await settle()
  const section = b.view.container.querySelector('[data-forge-diff-file="src/app.ts"]')
  if (!(section instanceof HTMLElement)) throw new Error('no section for src/app.ts')
  return section
}

/** Write `body` on line R4 of the section and add it to the chat. */
async function quoteComment(section: HTMLElement, body: string): Promise<void> {
  fireEvent.click(within(section).getByRole('button', { name: 'Select line R4' }))
  fireEvent.click(within(section).getByRole('button', { name: 'Add comment' }))
  const composer = section.querySelector('[data-forge-comment]')
  if (!(composer instanceof HTMLElement)) throw new Error('no comment form')
  fireEvent.change(within(composer).getByRole('textbox'), { target: { value: body } })
  fireEvent.click(within(composer).getByRole('button', { name: 'Add to chat' }))
  await settle()
}

describe('ReviewPage lists', () => {
  it('lists the change requests of every repository beside a placeholder until one is chosen', async () => {
    const b = renderPage()
    expect(b.props.openLists).toHaveBeenCalledWith(EVERY, b.list().signal)
    expect(b.props.openChangeRequest).not.toHaveBeenCalled()
    expect(b.view.getByText('Select a change request')).toBeTruthy()
    b.list().push(frame(host({ authored: list([summary(7)]) })))
    await settle()
    expect(b.view.container.querySelector(`[data-forge-review-item="${URL7}"]`)).not.toBeNull()
  })

  it('reads the chosen repository\'s lists and keeps the request filter, list view, search, and folds in the page store', async () => {
    const b = renderPage()
    b.list().push(frame(host({ 'review-requested': list([summary(7)]) })))
    await settle()
    fireEvent.click(b.view.getByRole('button', { name: 'Filter' }))
    fireEvent.click(within(document.body).getByRole('menuitem', { name: /^Repository/ }))
    fireEvent.click(within(document.body).getByRole('menuitem', { name: 'octo/demo' }))
    expect(b.store.getSnapshot().scope).toEqual({ host: 'github.com', owner: 'octo', name: 'demo' })
    expect(b.lists[0]?.disposed).toHaveBeenCalledOnce()
    expect(b.props.openLists).toHaveBeenLastCalledWith({ ...EVERY, repository: { host: 'github.com', owner: 'octo', name: 'demo' } }, b.list().signal)
    fireEvent.click(b.view.getByRole('button', { name: 'Filter' }))
    fireEvent.click(within(document.body).getByRole('menuitem', { name: 'Only requests made of me' }))
    expect(b.store.getSnapshot().directOnly).toBe(true)
    fireEvent.click(b.view.getByRole('button', { name: 'Filter' }))
    fireEvent.click(within(document.body).getByRole('menuitem', { name: 'Compact' }))
    expect(b.store.getSnapshot().view).toBe('compact')
    b.list().push(frame(host({ 'review-requested': list([summary(7)]) })))
    await settle()
    expect(b.view.container.querySelector(`[data-forge-review-item="${URL7}"]`)?.matches(`.${css.compactItem}`)).toBe(true)

    fireEvent.change(b.view.getByRole('textbox'), { target: { value: 'parser' } })
    expect(b.store.getSnapshot().query).toBe('parser')
    b.list().push(frame(host({ 'review-requested': list([summary(7)]) })))
    await settle()
    fireEvent.click(b.view.getByRole('button', { name: /Review requested/ }))
    expect(b.store.getSnapshot().folded).toEqual({ 'review-requested': true })
  })

  it('reads the lists again for the chosen states, order, and author, and remembers the authors of every author\'s lists', async () => {
    const b = renderPage()
    b.list().push(frame(host({ 'review-requested': list([summary(7)]) })))
    await settle()
    expect(b.store.getSnapshot().authors).toEqual(['octo'])
    fireEvent.click(b.view.getByRole('button', { name: 'Filter' }))
    // A state is shown at a click that keeps the menu open.
    fireEvent.click(within(document.body).getByRole('menuitem', { name: 'Merged' }))
    expect(b.store.getSnapshot().states).toEqual(['open', 'merged'])
    expect(b.props.openLists).toHaveBeenLastCalledWith({ ...EVERY, states: ['open', 'merged'] }, b.list().signal)
    fireEvent.click(within(document.body).getByRole('menuitem', { name: /^Sort by/ }))
    fireEvent.click(within(document.body).getByRole('menuitem', { name: 'Oldest' }))
    expect(b.props.openLists).toHaveBeenLastCalledWith({ ...EVERY, states: ['open', 'merged'], order: 'oldest' }, b.list().signal)
    b.list().push(frame(host({ 'review-requested': list([summary(7), summary(8, { author: { login: 'amy', avatarUrl: null, bot: false } })]) })))
    await settle()
    expect(b.store.getSnapshot().authors).toEqual(['amy', 'octo'])
    fireEvent.click(b.view.getByRole('button', { name: 'Filter' }))
    fireEvent.click(within(document.body).getByRole('menuitem', { name: /^Author/ }))
    fireEvent.click(within(document.body).getByRole('menuitem', { name: 'amy' }))
    expect(b.props.openLists).toHaveBeenLastCalledWith({ repository: null, states: ['open', 'merged'], order: 'oldest', author: 'amy' }, b.list().signal)
    // Lists read for one author name only that author, so they leave the remembered authors as they are.
    b.list().push(frame(host({ 'review-requested': list([summary(8, { author: { login: 'amy', avatarUrl: null, bot: false } })]) })))
    await settle()
    expect(b.store.getSnapshot().authors).toEqual(['amy', 'octo'])
    fireEvent.click(b.view.getByRole('button', { name: 'Filter' }))
    fireEvent.click(within(document.body).getByRole('menuitem', { name: /^Author/ }))
    fireEvent.click(within(document.body).getByRole('menuitem', { name: 'All authors' }))
    expect(b.store.getSnapshot().author).toBeNull()
  })

  it('keeps offering every repository after one is chosen, and refreshes the offer from the next complete read of all', async () => {
    const other = summary(8, { ref: { ...ref(8), repository: { ...ref(8).repository, owner: 'acme', name: 'widgets' } } })
    const offered = (): (string | null)[] => {
      fireEvent.click(b.view.getByRole('button', { name: 'Filter' }))
      const parent = within(document.body).getByRole('menuitem', { name: /^Repository/ })
      fireEvent.click(parent)
      const child = within(document.body).getAllByRole('menu').find(menu => !menu.contains(parent)) as HTMLElement
      return within(child).getAllByRole('menuitem').map(row => row.textContent)
    }
    const b = renderPage()
    // A read under way adds what it has read so far; the settled read is the record.
    b.list().push({ ...frame(host({ 'review-requested': list([summary(7)]), 'authored': list(null) })), reading: true })
    await settle()
    expect(b.store.getSnapshot().repositories).toEqual([{ host: 'github.com', owner: 'octo', name: 'demo' }])
    b.list().push(frame(host({ 'review-requested': list([summary(7)]), 'authored': list([other]) })))
    await settle()
    expect(offered()).toEqual(['All repositories', 'acme/widgets', 'octo/demo'])
    fireEvent.click(within(document.body).getByRole('menuitem', { name: 'acme/widgets' }))

    // The chosen repository's lists name only it, before and after its first frame.
    expect(b.list().key).toBe('github.com acme/widgets')
    expect(offered()).toEqual(['All repositories', 'acme/widgets', 'octo/demo'])
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    b.list().push(frame(host({ authored: list([other]) })))
    await settle()
    expect(b.store.getSnapshot().repositories).toHaveLength(2)
    expect(offered()).toEqual(['All repositories', 'acme/widgets', 'octo/demo'])

    // Back in every repository, a complete read that no longer names one drops it.
    fireEvent.click(within(document.body).getByRole('menuitem', { name: 'All repositories' }))
    expect(b.store.getSnapshot().repositories).toHaveLength(2)
    b.list().push(frame(host({ 'review-requested': list([summary(7)]), 'authored': list([]) })))
    await settle()
    expect(b.store.getSnapshot().repositories).toEqual([{ host: 'github.com', owner: 'octo', name: 'demo' }])
  })

  it('narrows the lists to one host on the page, without another stream, and offers the settings from a host that failed while they can be opened', async () => {
    const b = renderPage()
    b.list().push(frame(
      host({ 'review-requested': list([summary(7)]) }),
      host({ authored: list([summary(8)]) }, { forge: 'gitlab', host: 'gitlab.example' }),
      host({ involved: failedList('unauthenticated') }, { forge: 'gitlab', host: 'gitlab.com' }),
    ))
    await settle()
    expect(b.view.getByRole('status').textContent).toBe('Sign in to gitlab.com to list your change requests')
    act(() => { b.pluginNavigation.set(true) })
    fireEvent.click(b.view.getByRole('button', { name: 'Open settings' }))
    expect(b.props.openHostSettings).toHaveBeenCalledOnce()

    fireEvent.click(b.view.getByRole('button', { name: 'Filter' }))
    fireEvent.click(within(document.body).getByRole('menuitem', { name: /^Repository/ }))
    fireEvent.click(within(document.body).getByRole('menuitem', { name: 'gitlab.example' }))
    expect(b.store.getSnapshot().scope).toEqual({ host: 'gitlab.example' })
    expect(b.lists).toHaveLength(1)
    expect(b.lists[0]?.disposed).not.toHaveBeenCalled()
    expect([...b.view.container.querySelectorAll('[data-forge-review-item]')].map(item => item.getAttribute('data-forge-review-item'))).toEqual([prUrl(8)])
    expect(b.view.queryByRole('status')).toBeNull()
  })

  it('reads every list again once at a time, showing the refresh until it settles', async () => {
    const b = renderPage()
    const button = b.view.getByRole('button', { name: 'Refresh' })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(b.props.refresh).toHaveBeenCalledOnce()
    expect(button.getAttribute('aria-disabled')).toBe('true')
    b.refreshes[0]?.settle(undefined)
    await settle()
    expect(button.getAttribute('aria-disabled')).toBe('false')
  })

  it('opens the list stream again after it stopped', async () => {
    const b = renderPage()
    b.list().end()
    await settle()
    fireEvent.click(b.view.getByRole('button', { name: 'Retry' }))
    expect(b.lists).toHaveLength(2)
  })

  it('refreshes relative times once a minute', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-10-09T00:05:00Z'), toFake: ['setInterval', 'clearInterval', 'Date'] })
    const b = renderPage()
    b.list().push(frame(host({ authored: list([summary(7)]) })))
    await settle()
    const meta = (): string | null | undefined => b.view.container.querySelector(`.${css.itemMeta}`)?.textContent
    expect(meta()).toBe('#7·octo5min')
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(meta()).toBe('#7·octo6min')
  })
})

describe('ReviewPage detail', () => {
  it('offers the host lists for a link no provider serves only while the Plugins page can be opened', async () => {
    const b = renderPage()
    b.list().push(frame(host({ 'review-requested': list([summary(7)]) })))
    await settle()
    fireEvent.click(b.view.container.querySelector(`[data-forge-review-item="${URL7}"]`) ?? document.body)
    b.detail().fail(new RemoteError('forgePanel/unrecognized-url', 'no provider serves it', {}))
    await settle()
    expect(b.view.getByText('Unknown code host')).toBeTruthy()
    expect(b.view.queryByRole('button', { name: 'Add host…' })).toBeNull()

    act(() => { b.pluginNavigation.set(true) })
    fireEvent.click(b.view.getByRole('button', { name: 'Add host…' }))

    expect(b.props.openHostSettings).toHaveBeenCalledOnce()
  })

  it('shows the chosen change request with its card actions, and goes back to the list', async () => {
    const b = renderPage()
    await select(b)
    expect(b.store.getSnapshot().selected).toBe(URL7)
    expect(b.props.openChangeRequest).toHaveBeenCalledWith(URL7, b.detail().signal)
    expect(b.props.actionsFor).toHaveBeenCalledWith(URL7, expect.any(Function))
    expect(b.view.getByRole('heading', { level: 1 }).textContent).toBe('Change 7')
    expect(b.page().matches(`.${css.pageDetail}`)).toBe(true)
    expect(b.view.container.querySelector(`[data-forge-review-item="${URL7}"]`)?.getAttribute('aria-current')).toBe('true')

    fireEvent.click(b.view.getByRole('button', { name: 'Hide list' }))
    expect(b.page().matches(`.${css.pageListHidden}`)).toBe(true)
    fireEvent.click(b.view.getByRole('button', { name: 'Code review Show list' }))
    expect(b.store.getSnapshot().listHidden).toBe(false)

    fireEvent.click(b.view.getByRole('button', { name: 'Code review Back to list' }))
    expect(b.store.getSnapshot().selected).toBeNull()
    expect(b.detail().disposed).toHaveBeenCalledOnce()
    expect(b.view.getByText('Select a change request')).toBeTruthy()
  })

  it('keeps the folded status column in the page store, and empties the search box once a pasted link is opened', async () => {
    stubPanelRoom()
    const b = renderPage()
    await select(b)
    const column = (): HTMLElement | null => b.view.queryByRole('complementary', { name: 'Status' })
    expect(column()).not.toBeNull()
    fireEvent.click(b.view.getByRole('button', { name: 'Status' }))
    expect(b.store.getSnapshot().statusHidden).toBe(true)
    expect(column()).toBeNull()
    fireEvent.click(b.view.getByRole('button', { name: 'Status' }))
    expect(b.store.getSnapshot().statusHidden).toBe(false)
    expect(column()).not.toBeNull()

    const other = prUrl(9)
    const search = b.view.getByRole('textbox')
    fireEvent.change(search, { target: { value: other } })
    expect(b.store.getSnapshot().query).toBe(other)
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(b.store.getSnapshot()).toMatchObject({ selected: other, query: '' })
  })

  it('hides the list only beside a shown change request, so the control that shows it is always there', async () => {
    const b = renderPage()
    await select(b)
    fireEvent.click(b.view.getByRole('button', { name: 'Hide list' }))
    expect(b.page().matches(`.${css.pageListHidden}`)).toBe(true)
    // Going back leaves no detail, and with it no control that shows the list: the list shows, the choice stays.
    fireEvent.click(b.view.getByRole('button', { name: 'Code review Back to list' }))
    expect(b.store.getSnapshot().listHidden).toBe(true)
    expect(b.page().matches(`.${css.pageListHidden}`)).toBe(false)
    await select(b)
    expect(b.page().matches(`.${css.pageListHidden}`)).toBe(true)
    expect(b.view.getByRole('button', { name: 'Code review Show list' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('embeds the changes view of the change request, opened from its card, and keeps its pending comments until it is left', async () => {
    const b = renderPage()
    await select(b)
    const pane = (): HTMLElement | null | undefined =>
      b.view.container.querySelector('[data-forge-diff-file="src/app.ts"]')?.closest('[hidden]')
    expect(b.changes.reviewQueue).toHaveBeenCalledWith(expect.objectContaining({ id: `review:${URL7}` }))
    const lifetime = vi.mocked(b.changes.reviewQueue).mock.calls[0]?.[0].signal
    act(() => { b.shown[0]?.() })
    expect(b.store.getSnapshot().tab).toBe('changes')
    await settle()
    expect(b.changes.changeRequestDiff).toHaveBeenCalledWith(URL7, null, expect.any(AbortSignal))
    expect(b.view.container.querySelector('[data-forge-diff-file="src/app.ts"]')).not.toBeNull()
    expect(pane()).toBeNull()
    fireEvent.click(b.view.getByRole('tab', { name: 'Summary' }))
    expect(pane()).not.toBeNull()
    expect(lifetime?.aborted).toBe(false)
    fireEvent.click(b.view.getByRole('button', { name: 'Code review Back to list' }))
    expect(lifetime?.aborted).toBe(true)
  })

  it('leaves the refresh out of the embedded changes view\'s toolbar, and reads its changes again from the header\'s refresh', async () => {
    const b = renderPage()
    await showChanges(b)
    const panel = b.view.getByRole('tabpanel')
    expect(within(panel).queryByRole('button', { name: en['diff.refresh'] })).toBeNull()
    for (const name of [en['diff.collapseAll'], en['diff.splitAria'], en['diff.wrapAria']]) {
      expect(within(panel).getByRole('button', { name })).toBeTruthy()
    }
    // Without layout the toolbar folds to its deepest level, whose More menu ends with the refresh where the toolbar has one.
    fireEvent.click(within(panel).getByRole('button', { name: en['diff.moreOptions'] }))
    expect(within(document.body).getAllByRole('menuitem').map(row => row.textContent))
      .toEqual([en['diff.collapseAll'], en['diff.splitAria'], en['diff.wrapAria'], en['tests.hide']])
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    const reads = vi.mocked(b.changes.changeRequestDiff).mock.calls.length
    const header = b.view.container.querySelector('[data-forge-review-detail] header')
    if (!(header instanceof HTMLElement)) throw new Error('no detail header')
    fireEvent.click(within(header).getByRole('button', { name: en['reviewPage.refresh'] }))
    await settle()
    expect(vi.mocked(b.changes.changeRequestDiff).mock.calls).toHaveLength(reads + 1)
    const built = vi.mocked(b.props.actionsFor).mock.results.at(-1)?.value as ChangeRequestActions | undefined
    expect(built?.retry).toHaveBeenCalledOnce()
    // The view that left takes its refresh with it; the header's refresh then reads only the status.
    fireEvent.click(b.view.getByRole('button', { name: 'Code review Back to list' }))
    await select(b)
    fireEvent.click(within(b.view.container.querySelector('[data-forge-review-detail] header') as HTMLElement)
      .getByRole('button', { name: en['reviewPage.refresh'] }))
    await settle()
    expect(vi.mocked(b.changes.changeRequestDiff).mock.calls).toHaveLength(reads + 1)
  })

  it('folds the detail header once the file list of the embedded changes view scrolls', async () => {
    const b = renderPage()
    await select(b)
    act(() => { b.shown[0]?.() })
    await settle()
    // The list the changes view scrolls its files in is the element the detail follows.
    const files = b.view.container.querySelector('[data-forge-diff-file="src/app.ts"]')?.closest('[data-forge-changes-scroll]')
    if (files === null || files === undefined) throw new Error('the changes view draws no scrolling file list')
    expect(b.view.getByRole('button', { name: 'Collapse title' }).getAttribute('aria-expanded')).toBe('true')
    Object.defineProperty(files, 'scrollTop', { configurable: true, value: 120 })
    Object.defineProperty(files, 'scrollHeight', { configurable: true, value: 4000 })
    fireEvent.scroll(files)
    expect(b.view.getByRole('button', { name: 'Expand title' }).getAttribute('aria-expanded')).toBe('false')
  })

  it('shows the changes of one commit from the commit\'s line in the activity', async () => {
    const b = renderPage()
    const sha = 'a'.repeat(40)
    vi.mocked(b.services.readActivity).mockResolvedValue(ok({
      items: [{ kind: 'commit', at: '2026-10-09T01:00:00Z', actor: null, sha, title: 'Fix the parser' }], truncated: false, viewerCanComment: false,
    }))
    await select(b)
    fireEvent.click(b.view.getByRole('button', { name: 'Fix the parser, View in Changes' }))
    expect(b.store.getSnapshot().tab).toBe('changes')
    expect(b.store.getSnapshot().byTab[changesTabOf(URL7)]?.commits).toEqual({ from: sha, to: sha })
    await settle()
    // The first read of the changes view is the commit's, not the whole change request's.
    expect(vi.mocked(b.changes.changeRequestDiff).mock.calls.map(call => call[1])).toEqual([{ from: sha, to: sha }])
    expect(b.view.getByRole('tab', { name: /^Changes/ }).getAttribute('aria-selected')).toBe('true')
  })

  it('ranges a Shift click in the commit picker from the commit its line in the activity opened', async () => {
    const b = renderPage()
    const first = 'b'.repeat(40)
    const commit = (sha: string, parent: string | null) =>
      ({ sha, parent, title: 'Fix the parser', author: 'octo', authoredAt: '2026-10-08T00:00:00Z' })
    vi.mocked(b.changes.changeRequestCommits)
      .mockResolvedValue(ok({ headSha: HEAD, truncated: false, commits: [commit(first, null), commit(HEAD, first)] }))
    vi.mocked(b.services.readActivity).mockResolvedValue(ok({
      items: [{ kind: 'commit', at: '2026-10-09T01:00:00Z', actor: null, sha: first, title: 'Fix the parser' }], truncated: false, viewerCanComment: false,
    }))
    await select(b)
    fireEvent.click(b.view.getByRole('button', { name: 'Fix the parser, View in Changes' }))
    await settle()
    fireEvent.click(b.view.getByRole('button', { name: 'Commits shown: bbbbbbb' }))
    await settle()
    fireEvent.click(within(document.body).getByRole('menuitem', { name: /^aaaaaaa/ }), { shiftKey: true })
    expect(b.store.getSnapshot().byTab[changesTabOf(URL7)]?.commits).toEqual({ from: first, to: HEAD })
    await settle()
    expect(vi.mocked(b.changes.changeRequestDiff).mock.calls.map(call => call[1]))
      .toEqual([{ from: first, to: first }, { from: first, to: HEAD }])
  })

  it('starts the conversation in the chat tab, records it for the change request, and forgets it for a new one', async () => {
    const b = renderPage()
    await select(b)
    fireEvent.click(b.view.getByRole('tab', { name: 'Chat' }))
    expect(b.store.getSnapshot().tab).toBe('chat')
    expect(b.chat.connect).toHaveBeenCalledWith(reviewed(7))
    await settle()
    expect(b.store.getSnapshot().conversations).toEqual({ [URL7]: S1 })
    expect(b.chat.retain).toHaveBeenCalledWith(S1)
    expect(b.conversations.at(-1)?.headline).toBe('Review demo #7')
    expect(b.view.container.querySelector('[data-review-conversation]')).not.toBeNull()
    b.chat.connect.mockReturnValueOnce(new Promise<SessionId | undefined>(() => {}))
    fireEvent.click(b.view.getByRole('button', { name: 'New conversation' }))
    expect(b.store.getSnapshot().conversations).toEqual({})
    expect(b.chat.connect).toHaveBeenCalledTimes(2)
  })

  it('quotes a comment from the changes tab into the conversation it starts, counting it on the chat tab until shown', async () => {
    const b = renderPage()
    const section = await showChanges(b)
    expect(within(section).queryByRole('button', { name: 'Add to input' })).toBeNull()
    await quoteComment(section, 'Why y?')
    expect(b.chat.connect).toHaveBeenCalledWith(reviewed(7))
    expect(b.store.getSnapshot().conversations).toEqual({ [URL7]: S1 })
    expect(b.chat.retain).toHaveBeenCalledOnce()
    expect(b.chat.stage).toHaveBeenCalledWith(S1, URL7)
    expect(b.chat.fill).toHaveBeenCalledOnce()
    expect(b.chat.fill).toHaveBeenCalledWith(expect.objectContaining({ sessionId: S1 }), { kind: 'reference', frame: reviewed(7) })
    const [quotedIn, quoted] = vi.mocked(b.services.quoteReview).mock.calls[0] ?? []
    expect(quotedIn).toBe(S1)
    expect(quoted?.source).toMatchObject({ kind: 'change', url: URL7 })
    expect(quoted?.comment).toMatchObject({ path: 'src/app.ts', side: 'R', startLine: 4, endLine: 4, body: 'Why y?' })
    expect(within(section).queryByRole('textbox')).toBeNull()
    expect(within(section).getByText('Added to chat')).toBeTruthy()
    expect(b.store.getSnapshot().unseenQuotes).toEqual({ [URL7]: 1 })
    expect(b.view.getByRole('tab', { name: /^Chat/ }).textContent).toBe('Chat1')

    // A second quote goes into the same conversation.
    await quoteComment(section, 'And x?')
    expect(b.chat.connect).toHaveBeenCalledOnce()
    expect(b.services.quoteReview).toHaveBeenCalledTimes(2)
    expect(b.view.getByRole('tab', { name: /^Chat/ }).textContent).toBe('Chat2')
    fireEvent.click(b.view.getByRole('tab', { name: /^Chat/ }))
    expect(b.store.getSnapshot().unseenQuotes).toEqual({ [URL7]: 0 })
    expect(b.view.getByRole('tab', { name: 'Chat' }).textContent).toBe('Chat')
  })

  it('keeps the comment open with the refusal when the draft refuses the quote or no conversation could start', async () => {
    const b = renderPage()
    vi.mocked(b.services.quoteReview).mockReturnValue(false)
    const section = await showChanges(b)
    await quoteComment(section, 'Why y?')
    expect(within(section).getByRole('alert').textContent).toBe('Couldn\'t add to chat')
    expect(within(section).getByRole('textbox')).toBeTruthy()
    expect(b.store.getSnapshot().unseenQuotes).toEqual({})
    cleanup()

    const none = renderPage()
    none.chat.connect.mockResolvedValue(undefined)
    const empty = await showChanges(none)
    await quoteComment(empty, 'Why y?')
    expect(within(empty).getByRole('alert').textContent).toBe('Couldn\'t add to chat')
    expect(none.services.quoteReview).not.toHaveBeenCalled()
    fireEvent.click(none.view.getByRole('tab', { name: 'Chat' }))
    expect(none.view.getByRole('status').textContent).toBe('Conversation unavailable')
  })

  it('quotes a review thread from the changes tab into the conversation, and reports a refused one', async () => {
    const b = renderPage([THREAD])
    await showChanges(b)
    const card = (): HTMLElement => {
      const element = b.view.container.querySelector('[data-forge-thread="t1"]')
      if (!(element instanceof HTMLElement)) throw new Error('no thread card')
      return element
    }
    fireEvent.click(within(card()).getByRole('button', { name: 'Add to chat' }))
    await settle()
    expect(b.services.quoteThread).toHaveBeenCalledWith(S1, THREAD, URL7, 'R4')
    expect(b.store.getSnapshot().unseenQuotes).toEqual({ [URL7]: 1 })
    expect(b.changes.report).not.toHaveBeenCalled()
    vi.mocked(b.services.quoteThread).mockReturnValue(false)
    fireEvent.click(within(card()).getByRole('button', { name: 'Add to chat' }))
    await settle()
    expect(b.changes.report).toHaveBeenCalledWith('reviewPage.addToChatFailed')
    expect(b.store.getSnapshot().unseenQuotes).toEqual({ [URL7]: 1 })
  })
})

function renderResourceTab(visible = true) {
  const b = renderPage()
  const store = createReviewStore().create()
  const props = {
    ...b.props,
    ...b.services,
    useStore: bindSnapshotSelector(store),
    actions: store.actions,
    useMediaQuery: responsiveHooks().useMediaQuery,
    useLocale: b.props.useLocale,
    usePluginNavigation: b.props.usePluginNavigation,
    renderSlot: b.renderSlot,
    SessionProvider: b.SessionProvider,
    url: URL7,
    placement: 'tab',
    visible,
    tabId: 'tab-1',
  } as never as ReviewDetailPaneProps
  const view = render(<ReviewDetailPane {...props} />)
  return { b, view, props, store }
}

describe('review resource tab detail', () => {
  it('renders the detail without list controls, closes its review form when hidden, and keeps its own conversation', async () => {
    const { b, view, props, store } = renderResourceTab()
    b.details.at(-1)?.push(reviewed(7))
    await settle()
    expect(view.getByRole('heading', { level: 1 }).textContent).toBe('Change 7')
    const queueRequest = vi.mocked(b.changes.reviewQueue).mock.calls.at(-1)?.[0]
    if (queueRequest === undefined) throw new Error('review queue was not opened')
    expect(queueRequest.id).toBe(`tab-1:${changesTabOf(URL7)}`)
    expect(queueRequest.signal).toBeInstanceOf(AbortSignal)
    expect(view.queryByRole('button', { name: /Back/i })).toBeNull()
    expect(view.queryByRole('button', { name: 'Hide list' })).toBeNull()
    fireEvent.click(view.getByRole('tab', { name: 'Chat' }))
    await settle()
    expect(store.getSnapshot().conversations).toEqual({ [URL7]: S1 })
    act(() => { b.shown.at(-1)?.() })
    expect(view.getByRole('tab', { name: /^Changes/ }).getAttribute('aria-selected')).toBe('true')
    await settle()
    fireEvent.click(view.getByRole('button', { name: /Submit review/i }))
    expect(within(document.body).queryByRole('dialog', { name: 'Submit review' })).not.toBeNull()
    const hidden = { ...props, visible: false } as never as ReviewDetailPaneProps
    view.rerender(<ReviewDetailPane {...hidden} />)
    expect(within(document.body).queryByRole('dialog', { name: 'Submit review' })).toBeNull()
  })

})

describe('ChangesView without a target', () => {
  it('draws no plugin slot for annotations, the file menu, the More menu, or the comment form, and offers no sidebar file', async () => {
    const faces = changesFaces()
    const store = createChangesStore().create()
    const tab: ChangesViewTab = {
      id: `review:${URL7}`, visible: true, navigation: { address: URL7, params: undefined, revision: 1 },
      signal: new AbortController().signal,
      actions: { bindCommands: () => () => {} },
    }
    const annotation = { key: 'n1', place: { side: 'R' as const, startLine: 4, endLine: 4 }, version: 1 }
    const annotations: ViewAnnotations = new Map([['src/app.ts', [{ source: 'notes', annotation }]]])
    const slots: string[] = []
    const renderSlot = ((key: string) => {
      slots.push(key)
      return null
    }) as ChangesTabProps['renderSlot']
    const head: ChangeRequestSnapshot = snapshot(7)
    const props: ChangesViewProps = {
      ...faces, addReviewToInput: vi.fn(() => false), addThreadToInput: vi.fn(() => false),
      tab, source: { kind: 'change', url: URL7 }, target: null, annotations, openFile: undefined,
      snapshot: { state: ready({ changeRequests: [entry(7, head)] }), disconnected: false },
      reconnect: vi.fn(),
      useLenses: bindSnapshotSelector(createSnapshotStore<readonly ForgeLensDescription[]>([])),
      useExtensions: bindSnapshotSelector(createSnapshotStore<StreamSnapshot<ForgeExtensionState | null>>({
        state: { lenses: [], maxAnnotationsPerFile: 100 }, disconnected: false,
      })),
      renderSlot, useStore: bindSnapshotSelector(store), actions: store.actions, t,
    }
    const view = render(<ChangesView {...props} />)
    await settle()
    const section = view.container.querySelector('[data-forge-diff-file="src/app.ts"]')
    if (!(section instanceof HTMLElement)) throw new Error('no section for src/app.ts')
    expect(section.querySelector('[data-forge-annotation="notes/n1"]')?.innerHTML).toBe('')

    fireEvent.click(within(section).getByRole('button', { name: 'More actions for app.ts' }))
    expect(within(document.body).getAllByRole('menuitem').map(row => row.textContent)).toEqual([en['diff.copyPath']])
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })

    fireEvent.click(view.getByRole('button', { name: 'More view options' }))
    expect(within(document.body).getAllByRole('menuitem').length).toBeGreaterThan(0)
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })

    fireEvent.click(within(section).getByRole('button', { name: 'Select line R4' }))
    fireEvent.click(within(section).getByRole('button', { name: 'Add comment' }))
    expect(within(section).getByRole('textbox')).toBeTruthy()
    expect(slots).toEqual([])
  })
})
