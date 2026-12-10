/**
 * The review page's list helpers and store: list sections and their search, the hosts that failed, the repositories and
 * scopes the lists name, item hints and tones, pasted links, description Markdown, and the page's choices.
 */
import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ChangeRequestSummary } from '@deepseek-ai/dsh-experimental-forge/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import {
  descriptionMarkdown, mergeAuthors, mergeRepositories, pastedUrl, REVIEW_FILTERS, reviewAuthors, reviewFailures, reviewHint,
  reviewListsComplete, reviewRepositories, reviewSearchKeys, reviewSections, sameScope, scopeRepository, summaryChecks, summaryTone,
} from '../src/client/review-page/review-lists.ts'
import { changesTabOf, createReviewStore } from '../src/client/review-page/review-store.ts'
import { ref } from './client-fixtures.client.ts'
import { failedList, frame, host, list, summary } from './review-fixtures.client.ts'

/** A summary of pull request `number` in `owner/name`. */
function inRepository(number: number, owner: string, name: string, overrides: Partial<ChangeRequestSummary> = {}): ChangeRequestSummary {
  return summary(number, { ref: { ...ref(number), repository: { ...ref(number).repository, owner, name } }, ...overrides })
}

/** The URLs of each section's items, by list. */
function urls(sections: ReturnType<typeof reviewSections>): Record<string, readonly string[] | null> {
  return Object.fromEntries(sections.map(section => [section.filter, section.items?.map(item => item.summary.url) ?? null]))
}

describe('reviewSections', () => {
  it('shows no section before the first frame', () => {
    expect(reviewSections(undefined, false, null, 'updated')).toEqual([])
  })

  it('shows one section per offered list in page order, newest first, summing totals over hosts and marking cut lists', () => {
    const older = summary(1, { updatedAt: '2026-10-01T00:00:00Z' })
    const newer = summary(2, { updatedAt: '2026-10-05T00:00:00Z' })
    const middle = summary(4, { updatedAt: '2026-10-03T00:00:00Z' })
    const requested = summary(3)
    const lists = frame(
      host({ 'authored': list([older, newer], { total: 5 }), 'review-requested': list([requested]) }),
      host({ authored: list([middle]) }, { forge: 'gitlab', host: 'gitlab.example' }),
    )
    const sections = reviewSections(lists, false, null, 'updated')
    expect(REVIEW_FILTERS).toEqual(['review-requested', 'authored', 'involved'])
    expect(sections.map(section => section.filter)).toEqual(['review-requested', 'authored'])
    expect(sections[1]?.items?.map(item => [item.summary.ref.number, item.forge, item.host])).toEqual([
      [2, 'github', 'github.com'], [4, 'gitlab', 'gitlab.example'], [1, 'github', 'github.com'],
    ])
    expect(sections[1]).toEqual(expect.objectContaining({ total: 6, truncated: true }))
    expect(sections[0]).toEqual(expect.objectContaining({ total: 1, truncated: false }))
  })

  it('marks a list some host has neither read nor failed to read, and no list whose hosts all answered or failed', () => {
    const lists = frame(
      host({ 'authored': list([summary(1)]), 'review-requested': list(null), 'involved': list([]) }),
      host({ authored: list(null), involved: failedList('unavailable') }, { forge: 'gitlab', host: 'gitlab.example' }),
    )
    expect(reviewSections(lists, false, null, 'updated').map(section => [section.filter, section.items?.length ?? null, section.pending])).toEqual([
      ['review-requested', null, true], ['authored', 1, true], ['involved', 0, false],
    ])
    // The host that has not answered is out of a reader's narrowed lists.
    expect(reviewSections(lists, false, 'github.com', 'updated').map(section => section.pending)).toEqual([true, false, false])
  })

  it('shows only the lists of the host the reader narrowed them to', () => {
    const lists = frame(
      host({ 'authored': list([summary(1), summary(2)], { total: 5 }), 'review-requested': list([summary(3)]) }),
      host({ authored: list([summary(4)]) }, { forge: 'gitlab', host: 'gitlab.example' }),
    )
    expect(reviewSections(lists, false, 'gitlab.example', 'updated')).toEqual([
      { filter: 'authored', items: [{ summary: summary(4), forge: 'gitlab', host: 'gitlab.example' }], total: 1, truncated: false, pending: false },
    ])
    expect(reviewSections(lists, false, 'github.com', 'updated').map(section => [section.filter, section.total])).toEqual([['review-requested', 1], ['authored', 5]])
    expect(reviewSections(lists, false, 'other.example', 'updated')).toEqual([])
  })

  it('keeps the items a host read while its latest read failed, and null items before any host read the list', () => {
    const sections = reviewSections(frame(
      host({
        involved: list([summary(1)], { failure: { code: 'rate-limited', message: 'slow down' } }), authored: failedList('unauthenticated'),
      }),
      host({ involved: failedList('unavailable'), authored: failedList('unavailable') }, { host: 'ghe.example' }),
    ), false, null, 'updated')
    expect(urls(sections)).toEqual({ authored: null, involved: ['https://github.com/octo/demo/pull/1'] })
    expect(sections[0]).toEqual({ filter: 'authored', items: null, total: 0, truncated: false, pending: false })
  })

  it('leaves out review requests made only of one of the user\'s teams from the review-requested list when asked', () => {
    const team = summary(1, { viewerRequest: { team: 'octo/core' } })
    const direct = summary(2, { viewerRequest: { team: null }, updatedAt: '2026-10-08T00:00:00Z' })
    const none = summary(3, { updatedAt: '2026-10-07T00:00:00Z' })
    const lists = frame(host({ 'review-requested': list([team, direct, none]), 'authored': list([team]) }))
    expect(urls(reviewSections(lists, true, null, 'updated'))).toEqual({
      'review-requested': ['https://github.com/octo/demo/pull/2', 'https://github.com/octo/demo/pull/3'],
      'authored': ['https://github.com/octo/demo/pull/1'],
    })
    expect(reviewSections(lists, false, null, 'updated')[0]?.items).toHaveLength(3)
  })

  it('offers the title, the number, the repository, the author, and the host to the shared list search', () => {
    const parser = summary(11, { title: 'Fix the Parser' })
    const widgets = inRepository(22, 'Acme', 'Widgets', { title: 'Tidy up' })
    const mona = summary(33, { title: 'Docs', author: { login: 'Mona', avatarUrl: null, bot: true } })
    const hidden = summary(44, { title: 'Hidden author', author: null })
    const elsewhere = summary(55, { title: 'Elsewhere' })
    const lists = frame(
      host({ involved: list([parser, widgets, mona, hidden]) }), host({ involved: list([elsewhere]) }, { forge: 'gitlab', host: 'gitlab.example' }),
    )
    const [section] = reviewSections(lists, false, null, 'updated')
    const index = new TextSearchIndex(section?.items ?? [], reviewSearchKeys)
    const search = (query: string): number[] => index.search(query).map(item => item.summary.ref.number)
    expect(search(' PARSER ')).toEqual([11])
    expect(search('#22')).toEqual([22])
    expect(search('22')).toEqual([22])
    expect(search('acme/wid')).toEqual([22])
    expect(search('mon')).toEqual([33])
    expect(search('gitlab')).toEqual([55])
    expect(search('github.com')).toEqual([11, 22, 33, 44])
    // A fuzzy subsequence from a word start finds a title, as the client search rule lets it.
    expect(search('tdy')).toEqual([22])
    expect(search('fix docs')).toEqual([])
    expect(search('zzz')).toEqual([])
    expect(search('   ')).toEqual([11, 22, 33, 44, 55])
    // The section keeps every item and the whole list's size; the search only narrows what shows.
    expect(section?.total).toBe(5)
    expect(section?.items).toHaveLength(5)
  })
})

describe('reviewFailures', () => {
  it('reports each host whose read failed once, with the first failure among its lists and its sign-in command', () => {
    const lists = frame(
      host({
        involved: list([summary(1)], { failure: { code: 'rate-limited', message: 'slow down' } }), authored: failedList('unauthenticated'),
      }, { signIn: 'gh auth login --hostname github.com' }),
      host({ involved: list([summary(2)]) }, { host: 'ghe.example' }),
      host({ involved: failedList('unavailable') }, { forge: 'gitlab', host: 'gitlab.example' }),
    )
    expect(reviewFailures(undefined, null)).toEqual([])
    expect(reviewFailures(lists, null)).toEqual([
      { forge: 'github', host: 'github.com', failure: { code: 'unauthenticated', message: 'down' }, signIn: 'gh auth login --hostname github.com' },
      { forge: 'gitlab', host: 'gitlab.example', failure: { code: 'unavailable', message: 'down' }, signIn: null },
    ])
    expect(reviewFailures(lists, 'gitlab.example').map(failure => failure.host)).toEqual(['gitlab.example'])
    expect(reviewFailures(lists, 'ghe.example')).toEqual([])
  })
})

describe('review scopes', () => {
  it('names the repository of a scope and tells two scopes apart by host and repository', () => {
    const repository = { host: 'github.com', owner: 'octo', name: 'demo' }
    expect(scopeRepository(null)).toBeNull()
    expect(scopeRepository({ host: 'github.com' })).toBeNull()
    expect(scopeRepository(repository)).toBe(repository)
    expect(sameScope(null, null)).toBe(true)
    expect(sameScope(null, repository)).toBe(false)
    expect(sameScope({ host: 'github.com' }, null)).toBe(false)
    expect(sameScope({ host: 'github.com' }, { host: 'github.com' })).toBe(true)
    expect(sameScope({ host: 'github.com' }, { host: 'ghe.example' })).toBe(false)
    expect(sameScope({ host: 'github.com' }, repository)).toBe(false)
    expect(sameScope(repository, { ...repository })).toBe(true)
    expect(sameScope(repository, { ...repository, host: 'ghe.example' })).toBe(false)
    expect(sameScope(repository, { ...repository, owner: 'acme' })).toBe(false)
    expect(sameScope(repository, { ...repository, name: 'other' })).toBe(false)
  })
})

describe('reviewListsComplete', () => {
  it('holds once no read is in flight and no list is unread or failed', () => {
    expect(reviewListsComplete(undefined)).toBe(false)
    expect(reviewListsComplete(frame(host({ authored: list([summary(1)]), involved: list([]) })))).toBe(true)
    expect(reviewListsComplete({ ...frame(host({ authored: list([summary(1)]) })), reading: true })).toBe(false)
    expect(reviewListsComplete(frame(host({ authored: list([summary(1)]), involved: list(null) })))).toBe(false)
    expect(reviewListsComplete(frame(host({ authored: list([summary(1)], { failure: { code: 'unavailable', message: 'down' } }) })))).toBe(false)
  })
})

describe('mergeRepositories', () => {
  it('merges lists without duplicates, whatever their case, by host, then owner, then name', () => {
    const on = (host: string, owner: string, name: string): { host: string; owner: string; name: string } => ({ host, owner, name })
    expect(mergeRepositories()).toEqual([])
    expect(mergeRepositories(
      [on('github.com', 'octo', 'demo'), on('github.com', 'acme', 'widgets')], [on('github.com', 'Octo', 'Demo')],
      [on('gitlab.example', 'acme', 'gears'), on('github.com', 'acme', 'gears')],
    )).toEqual([
      on('github.com', 'acme', 'gears'), on('github.com', 'acme', 'widgets'), on('github.com', 'Octo', 'Demo'), on('gitlab.example', 'acme', 'gears'),
    ])
  })
})

describe('reviewRepositories', () => {
  it('lists each repository the lists name once with its host, by host, then owner, then name, skipping lists not read yet', () => {
    expect(reviewRepositories(undefined)).toEqual([])
    const repositories = reviewRepositories(frame(
      host({ authored: list([summary(1), inRepository(2, 'Octo', 'Demo')]), involved: failedList('unavailable') }),
      host({ 'review-requested': list([inRepository(3, 'acme', 'widgets')]) }, { host: 'ghe.example' }),
    ))
    expect(repositories).toEqual([{ host: 'ghe.example', owner: 'acme', name: 'widgets' }, { host: 'github.com', owner: 'Octo', name: 'Demo' }])
  })
})

describe('reviewHint', () => {
  const approved = { verdict: 'approved', reviewedSha: 'a'.repeat(40) } as const
  const changesRequested = { verdict: 'changes-requested', reviewedSha: null } as const
  it.each([
    ['a review asked again after the user requested changes', { viewerReview: changesRequested, viewerRequest: { team: null } },
      'involved', { key: 'reviewPage.hint.rerequested', params: {}, tone: 'error' }],
    ['a review asked of a team', { viewerReview: changesRequested, viewerRequest: { team: 'octo/core' } },
      'review-requested', { key: 'reviewPage.hint.rerequested', params: {}, tone: 'error' }],
    ['a review asked only of a team', { viewerRequest: { team: 'octo/core' } }, 'review-requested',
      { key: 'reviewPage.hint.team', params: { team: 'octo/core' }, tone: undefined }],
    ['the user\'s approval of the head', { viewerReview: approved, viewerRequest: { team: null } }, 'involved',
      { key: 'reviewPage.hint.approvedByYou', params: {}, tone: 'success' }],
    ['a draft the user approved at an older commit', { viewerReview: { ...approved, reviewedSha: 'b'.repeat(40) }, draft: true },
      'involved',
      { key: 'change.state.draft', params: {}, tone: undefined }],
    ['the user\'s own changes requested', { reviewDecision: 'changes-requested', viewerReview: changesRequested },
      'authored', { key: 'reviewPage.hint.changesRequested', params: {}, tone: 'error' }],
    ['the user\'s own approved change request', { reviewDecision: 'approved' }, 'authored',
      { key: 'reviewPage.hint.approved', params: {}, tone: 'success' }],
  ] as const)('names %s', (_label, overrides, filter, hint) => {
    expect(reviewHint(summary(7, overrides), filter)).toEqual(hint)
  })

  it('names nothing for a review decision outside the user\'s own lists, or without a decision', () => {
    expect(reviewHint(summary(7, { reviewDecision: 'approved' }), 'involved')).toBeUndefined()
    expect(reviewHint(summary(7, { reviewDecision: 'review-required' }), 'authored')).toBeUndefined()
  })
})

describe('summaryTone', () => {
  it('draws a listed change request as open, draft, or blocked', () => {
    expect(summaryTone(summary(7))).toBe('open')
    expect(summaryTone(summary(7, { draft: true }))).toBe('draft')
    expect(summaryTone(summary(7, { checksRollup: 'failure' }))).toBe('blocked')
    expect(summaryTone(summary(7, { reviewDecision: 'changes-requested' }))).toBe('blocked')
  })
})

describe('pastedUrl', () => {
  it('reads one absolute HTTP(S) URL as a link to open and other text as a search', () => {
    expect(pastedUrl('  https://github.com/octo/demo/pull/7 ')).toBe('https://github.com/octo/demo/pull/7')
    expect(pastedUrl('HTTP://GitHub.com/octo')).toBe('http://github.com/octo')
    expect(pastedUrl('github.com/octo/demo/pull/7')).toBeUndefined()
    expect(pastedUrl('https://github.com/a https://github.com/b')).toBeUndefined()
    expect(pastedUrl('http://[not-a-host')).toBeUndefined()
  })
})

describe('descriptionMarkdown', () => {
  it('turns HTML images into Markdown images with their alternative text and loads signed attachments from their signed URLs', () => {
    const body = [
      'Before <img width="200" alt="Screen [shot]" src="https://github.com/user-attachments/assets/1"> after',
      '<IMG src=\'https://example.test/b.png\' alt=\'Diagram\'/>',
      '<img src="https://example.test/c.png">',
      '![kept](https://github.com/user-attachments/assets/1)',
    ].join('\n')
    expect(descriptionMarkdown(body, { 'https://github.com/user-attachments/assets/1': 'https://signed.test/1?jwt=x' })).toBe([
      'Before ![Screen shot](https://signed.test/1?jwt=x) after',
      '![Diagram](https://example.test/b.png)',
      '![](https://example.test/c.png)',
      '![kept](https://signed.test/1?jwt=x)',
    ].join('\n'))
    expect(descriptionMarkdown('Plain <b>text</b>', {})).toBe('Plain <b>text</b>')
  })
})

describe('createReviewStore', () => {
  it('starts with nothing selected and records the reader\'s choices, its conversations, and the changes view\'s choices', () => {
    const store = createReviewStore().create()
    const { actions } = store
    expect(store.getSnapshot()).toEqual({
      selected: null, tab: 'summary', listHidden: false, statusHidden: false, folded: {}, scope: null, repositories: [], states: ['open'],
      order: 'updated', author: null, authors: [], query: '', directOnly: false, conversations: {}, view: 'detailed', unseenQuotes: {}, byTab: {},
    })
    actions.tabbed('chat')
    actions.select('https://github.com/octo/demo/pull/7')
    expect(store.getSnapshot()).toMatchObject({ selected: 'https://github.com/octo/demo/pull/7', tab: 'summary' })
    actions.tabbed('changes')
    actions.toggledList()
    actions.toggledStatus()
    actions.folded('authored')
    actions.scopedTo({ host: 'github.com', owner: 'octo', name: 'demo' })
    actions.searched('parser')
    actions.toggledDirect()
    expect(store.getSnapshot()).toMatchObject({
      tab: 'changes', listHidden: true, statusHidden: true, folded: { authored: true }, scope: { host: 'github.com', owner: 'octo', name: 'demo' },
      query: 'parser', directOnly: true,
    })
    actions.folded('authored')
    actions.toggledList()
    actions.toggledStatus()
    actions.toggledDirect()
    actions.scopedTo({ host: 'gitlab.example' })
    expect(store.getSnapshot().scope).toEqual({ host: 'gitlab.example' })
    actions.scopedTo(null)
    expect(store.getSnapshot())
      .toMatchObject({ listHidden: false, statusHidden: false, folded: { authored: false }, scope: null, directOnly: false })

    const first = brandString<SessionId>('s1')
    const second = brandString<SessionId>('s2')
    actions.conversed('https://github.com/octo/demo/pull/7', first)
    actions.conversed('https://github.com/octo/demo/pull/8', second)
    actions.conversed('https://github.com/octo/demo/pull/7', null)
    expect(store.getSnapshot().conversations).toEqual({ 'https://github.com/octo/demo/pull/8': second })

    actions.navigated('review:https://github.com/octo/demo/pull/7', 1)
    actions.toggledSplit('review:https://github.com/octo/demo/pull/7')
    expect(store.getSnapshot().byTab['review:https://github.com/octo/demo/pull/7']).toMatchObject({ split: false, navigated: 1 })
  })

  it('records the repositories of every repository\'s lists: a read under way adds to the record, a complete read replaces it', () => {
    const store = createReviewStore().create()
    const { actions } = store
    const demo = { host: 'github.com', owner: 'octo', name: 'demo' }
    const widgets = { host: 'github.com', owner: 'acme', name: 'widgets' }
    actions.listed([demo], [], false)
    actions.listed([widgets], [], false)
    expect(store.getSnapshot().repositories).toEqual([widgets, demo])
    const recorded = store.getSnapshot().repositories
    // The same repositories again leave the record as it is.
    actions.listed([demo, widgets], [], true)
    expect(store.getSnapshot().repositories).toBe(recorded)
    actions.listed([demo], [], true)
    expect(store.getSnapshot().repositories).toEqual([demo])
    // The same repository on another host is another repository.
    actions.listed([{ ...demo, host: 'ghe.example' }], [], true)
    expect(store.getSnapshot().repositories).toEqual([{ host: 'ghe.example', owner: 'octo', name: 'demo' }])
  })

  it('shows the changes tab with one commit chosen in the changes view of a change request', () => {
    const store = createReviewStore().create()
    const seven = 'https://github.com/octo/demo/pull/7'
    expect(changesTabOf(seven)).toBe(`review:${seven}`)
    // The changes view records its choices when the detail first shows.
    store.actions.navigated(changesTabOf(seven), 1)
    store.actions.openedCommit(seven, 'a'.repeat(40))
    expect(store.getSnapshot().tab).toBe('changes')
    expect(store.getSnapshot().byTab[changesTabOf(seven)]?.commits).toEqual({ from: 'a'.repeat(40), to: 'a'.repeat(40) })
  })

  it('shows the list in the view the reader chose', () => {
    const store = createReviewStore().create()
    store.actions.viewed('compact')
    expect(store.getSnapshot().view).toBe('compact')
    store.actions.viewed('detailed')
    expect(store.getSnapshot().view).toBe('detailed')
  })

  it('counts the quotes added to each change request\'s conversation until its chat tab shows', () => {
    const store = createReviewStore().create()
    const { actions } = store
    const seven = 'https://github.com/octo/demo/pull/7'
    const eight = 'https://github.com/octo/demo/pull/8'
    actions.quoted(seven)
    actions.select(seven)
    actions.quoted(seven)
    actions.tabbed('changes')
    actions.quoted(eight)
    expect(store.getSnapshot().unseenQuotes).toEqual({ [seven]: 2, [eight]: 1 })

    actions.tabbed('chat')
    expect(store.getSnapshot().unseenQuotes).toEqual({ [seven]: 0, [eight]: 1 })
    // A quote into the conversation the reader is looking at is seen at once; another change request's still counts.
    actions.quoted(seven)
    actions.quoted(eight)
    expect(store.getSnapshot().unseenQuotes).toEqual({ [seven]: 0, [eight]: 2 })

    // With nothing selected the chat tab clears no count.
    actions.select(null)
    actions.tabbed('chat')
    expect(store.getSnapshot().unseenQuotes).toEqual({ [seven]: 0, [eight]: 2 })
  })
})

describe('review list states, orders, and authors', () => {
  it('merges the items of several hosts and states in the chosen order', () => {
    const lists = frame(
      host({ authored: list([
        summary(1, { updatedAt: '2026-10-03T00:00:00Z', createdAt: '2026-09-01T00:00:00Z' }),
        summary(2, { state: 'merged', updatedAt: '2026-10-01T00:00:00Z', createdAt: '2026-09-03T00:00:00Z' }),
      ]) }),
      host({ authored: list([summary(3, { updatedAt: '2026-10-02T00:00:00Z', createdAt: '2026-09-02T00:00:00Z' })]) }, { host: 'ghe.example' }),
    )
    const numbers = (order: 'updated' | 'newest' | 'oldest'): (number | undefined)[] | undefined =>
      reviewSections(lists, false, null, order)[0]?.items?.map(item => item.summary.ref.number)
    expect([numbers('updated'), numbers('newest'), numbers('oldest')]).toEqual([[1, 3, 2], [2, 3, 1], [1, 3, 2]])
  })

  it('lists the authors the lists name once each, by name without regard to case', () => {
    const by = (login: string): Partial<ChangeRequestSummary> => ({ author: { login, avatarUrl: null, bot: false } })
    const lists = frame(
      host({ authored: list([summary(1, by('zed')), summary(2, by('Amy')), summary(3, { author: null })]), involved: list(null) }),
      host({ involved: list([summary(4, by('amy')), summary(5, by('zed'))]) }, { host: 'ghe.example' }),
    )
    expect(reviewAuthors(lists)).toEqual(['Amy', 'amy', 'zed'])
    expect(reviewAuthors(undefined)).toEqual([])
    expect(mergeAuthors(['b', 'a'], ['a', 'C'])).toEqual(['a', 'b', 'C'])
    // Two logins that differ only by case keep one order, whichever comes first.
    expect([mergeAuthors(['amy', 'Amy']), mergeAuthors(['Amy', 'amy'])]).toEqual([['Amy', 'amy'], ['Amy', 'amy']])
  })

  it('gives a merged or closed item its own tone and neither a hint nor a checks mark', () => {
    const merged = summary(1, { state: 'merged', draft: true, checksRollup: 'failure', viewerRequest: { team: 'octo/core' } })
    expect([summaryTone(merged), reviewHint(merged, 'review-requested'), summaryChecks(merged)]).toEqual(['merged', undefined, undefined])
    expect(summaryTone(summary(2, { state: 'closed' }))).toBe('closed')
    expect(summaryChecks(summary(3, { checksRollup: 'failure' }))).toBe('failure')
    expect(summaryChecks(summary(4, { checksRollup: 'none' }))).toBeUndefined()
  })

  it('keeps the states in list order with at least one shown, and records the order, the author, and the authors named', () => {
    const store = createReviewStore().create()
    const { actions } = store
    actions.toggledState('closed')
    actions.toggledState('merged')
    expect(store.getSnapshot().states).toEqual(['open', 'merged', 'closed'])
    actions.toggledState('open')
    actions.toggledState('closed')
    // The last shown state stays shown.
    actions.toggledState('merged')
    expect(store.getSnapshot().states).toEqual(['merged'])
    actions.ordered('oldest')
    actions.authoredBy('amy')
    expect(store.getSnapshot()).toMatchObject({ order: 'oldest', author: 'amy' })
    actions.authoredBy(null)
    expect(store.getSnapshot().author).toBeNull()
    // A read under way adds to the authors, a complete read replaces them, and the same names leave the record as it is.
    actions.listed([], ['zed'], false)
    actions.listed([], ['Amy'], false)
    expect(store.getSnapshot().authors).toEqual(['Amy', 'zed'])
    const recorded = store.getSnapshot().authors
    actions.listed([], ['zed', 'Amy'], true)
    expect(store.getSnapshot().authors).toBe(recorded)
    actions.listed([], ['zed'], true)
    expect(store.getSnapshot().authors).toEqual(['zed'])
  })
})
