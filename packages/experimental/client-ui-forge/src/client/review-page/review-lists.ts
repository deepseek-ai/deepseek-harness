/**
 * What the review page's list column shows from the Host's list frames: one section per list with its items and the
 * text they are searched by, the hint each item carries, the repositories the lists name by host, and the hosts whose
 * read failed.
 */

import type {
  ChangeRequestState, ChangeRequestSummary, ForgeFailure, ForgeViewerFilter, ForgeViewerOrder,
} from '@deepseek-ai/dsh-experimental-forge/types'
import type { SearchKeys } from '@deepseek-ai/dsh-util-text-search'
import type { ForgeReviewFrame } from '../../types.ts'
import type { ForgePanelKey } from '../locales.ts'
import { toneOf, type ChangeRequestTone } from '../status.ts'

/** The lists in the order the page shows them. */
export const REVIEW_FILTERS: readonly ForgeViewerFilter[] = ['review-requested', 'authored', 'involved']

/** The states in the order the menu offers them and a choice of several names them. */
export const REVIEW_STATES: readonly ChangeRequestState[] = ['open', 'merged', 'closed']

/** The orders in the order the menu offers them. */
export const REVIEW_ORDERS: readonly ForgeViewerOrder[] = ['updated', 'newest', 'oldest']

/** Compare two listed change requests in a list order. */
const BY_ORDER: Readonly<Record<ForgeViewerOrder, (left: ChangeRequestSummary, right: ChangeRequestSummary) => number>> = {
  updated: (left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt),
  newest: (left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt),
  oldest: (left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt),
}

/** One listed change request with the host it was listed on. */
export interface ReviewItem {
  /** The change request. */
  readonly summary: ChangeRequestSummary
  /** Forge family of the provider that listed it. */
  readonly forge: string
  /** Host it was listed on. */
  readonly host: string
}

/** One list section. */
export interface ReviewSection {
  /** The list. */
  readonly filter: ForgeViewerFilter
  /** Items of every host and state in the lists' order; null before any host read the list. */
  readonly items: readonly ReviewItem[] | null
  /** Size of the whole list summed over the hosts read. */
  readonly total: number
  /** Whether some host listed fewer change requests than its total. */
  readonly truncated: boolean
  /** Whether some host has neither read the list nor failed to, so its change requests are still to come. */
  readonly pending: boolean
}

/** A repository the lists name, on the host that listed it. */
export interface ReviewRepository {
  /** Host the repository was listed on. */
  readonly host: string
  /** Owner or namespace. */
  readonly owner: string
  /** Repository name. */
  readonly name: string
}

/** What the reader narrowed the lists to: every repository of one host, or one repository. */
export type ReviewScope = { readonly host: string } | ReviewRepository

/** A host whose latest read of some list failed. */
export interface ReviewHostFailure {
  /** Forge family of the provider that lists on the host. */
  readonly forge: string
  /** The host. */
  readonly host: string
  /** The first failure among the host's lists, in page order. */
  readonly failure: ForgeFailure
  /** The command that signs the provider's CLI in to the host, or null when the failure is another or the provider names none. */
  readonly signIn: string | null
}

/**
 * The repository a scope names.
 * @param scope - the reader's scope, or null for every repository of every host.
 * @returns the repository, or null for a scope that names a host only or none.
 */
export function scopeRepository(scope: ReviewScope | null): ReviewRepository | null {
  return scope !== null && 'name' in scope ? scope : null
}

/**
 * Whether two scopes narrow the lists to the same host or repository.
 * @param left - one scope, or null for none.
 * @param right - the other scope, or null for none.
 * @returns whether they are the same.
 */
export function sameScope(left: ReviewScope | null, right: ReviewScope | null): boolean {
  if (left === null || right === null) return left === right
  const one = scopeRepository(left)
  const other = scopeRepository(right)
  return left.host === right.host && one?.owner === other?.owner && one?.name === other?.name
}

/**
 * Build the list sections from one frame.
 * @param frame - the latest frame, or undefined before the first.
 * @param directOnly - whether the review-requested list leaves out requests made only of one of the user's teams.
 * @param host - the host the reader narrowed the lists to, or null for every host of the frame.
 * @param order - the order the lists were read in, which the items of several hosts and states are merged in.
 * @returns one section per list some host offers, in page order, each with every item in `order`.
 */
export function reviewSections(
  frame: ForgeReviewFrame | undefined, directOnly: boolean, host: string | null, order: ForgeViewerOrder,
): readonly ReviewSection[] {
  if (frame === undefined) return []
  const sections: ReviewSection[] = []
  for (const filter of REVIEW_FILTERS) {
    const lists = frame.hosts.flatMap((entry) => {
      const list = entry.lists[filter]
      return list === undefined || (host !== null && entry.host !== host) ? [] : [{ host: entry, list }]
    })
    if (lists.length === 0) continue
    let items: ReviewItem[] | null = null
    let total = 0
    let truncated = false
    let pending = false
    for (const { host: entry, list } of lists) {
      if (list.items === null) {
        pending ||= list.failure === null
        continue
      }
      total += list.total
      truncated ||= list.total > list.items.length
      items ??= []
      for (const summary of list.items) {
        if (filter === 'review-requested' && directOnly && summary.viewerRequest !== null && summary.viewerRequest.team !== null) continue
        items.push({ summary, forge: entry.forge, host: entry.host })
      }
    }
    items?.sort((left, right) => BY_ORDER[order](left.summary, right.summary))
    sections.push({ filter, items, total, truncated, pending })
  }
  return sections
}

/**
 * List the hosts whose latest read of some list failed, so the page reports each once.
 * @param frame - the latest frame, or undefined before the first.
 * @param host - the host the reader narrowed the lists to, or null for every host of the frame.
 * @returns the hosts in frame order, each with the first failure among its lists.
 */
export function reviewFailures(frame: ForgeReviewFrame | undefined, host: string | null): readonly ReviewHostFailure[] {
  return (frame?.hosts ?? []).flatMap((entry) => {
    if (host !== null && entry.host !== host) return []
    const failure = REVIEW_FILTERS.map(filter => entry.lists[filter]?.failure ?? null).find(found => found !== null)
    return failure === undefined ? [] : [{ forge: entry.forge, host: entry.host, failure, signIn: entry.signIn }]
  })
}

/**
 * The text a listed change request is searched by under the client search rule: its title, number, repository, author,
 * and host each match as a substring or a word-start fuzzy subsequence.
 * @param item - the listed change request.
 * @returns the search keys.
 */
export function reviewSearchKeys(item: ReviewItem): SearchKeys {
  const { repository, number } = item.summary.ref
  return { fuzzy: [item.summary.title, `#${number}`, `${repository.owner}/${repository.name}`, item.summary.author?.login, item.host] }
}

/**
 * List the repositories the lists name, by host, then owner, then name.
 * @param frame - the latest frame, or undefined before the first.
 * @returns distinct repositories.
 */
export function reviewRepositories(frame: ForgeReviewFrame | undefined): readonly ReviewRepository[] {
  return mergeRepositories((frame?.hosts ?? []).flatMap(host =>
    Object.values(host.lists).flatMap(list => (list.items ?? []).map(({ ref: { repository } }) =>
      ({ host: host.host, owner: repository.owner, name: repository.name })))))
}

/**
 * Whether a frame holds every list of every host from a settled read, so the repositories it names are all the lists
 * name.
 * @param frame - the latest frame, or undefined before the first.
 * @returns true once no read is in flight and no list is unread or failed.
 */
export function reviewListsComplete(frame: ForgeReviewFrame | undefined): boolean {
  return frame !== undefined && !frame.reading
    && frame.hosts.every(host => Object.values(host.lists).every(list => list.items !== null && list.failure === null))
}

/**
 * List the authors the lists name.
 * @param frame - the latest frame, or undefined before the first.
 * @returns distinct logins, as {@link mergeAuthors} orders them.
 */
export function reviewAuthors(frame: ForgeReviewFrame | undefined): readonly string[] {
  return mergeAuthors((frame?.hosts ?? []).flatMap(host =>
    Object.values(host.lists).flatMap(list => (list.items ?? []).flatMap(item => item.author === null ? [] : [item.author.login]))))
}

/** Order two different logins by name without regard to case, and two that differ only by case with the capital first. */
function byLogin(left: string, right: string): number {
  const one = left.toLowerCase()
  const other = right.toLowerCase()
  if (one !== other) return one < other ? -1 : 1
  return left < right ? -1 : 1
}

/**
 * Merge author logins into one list without duplicates, by name without regard to case.
 * @param groups - lists of logins.
 * @returns the distinct logins, sorted.
 */
export function mergeAuthors(...groups: readonly (readonly string[])[]): string[] {
  return [...new Set(groups.flat())].sort(byLogin)
}

/** A repository's place in the order {@link mergeRepositories} sorts by, which is also its identity. */
function repositoryKey({ host, owner, name }: ReviewRepository): string {
  return `${host}\n${owner}/${name}`.toLowerCase()
}

/**
 * Merge repositories into one list without duplicates, by host, then owner, then name.
 * @param groups - lists of repositories.
 * @returns the distinct repositories, sorted as {@link reviewRepositories} sorts.
 */
export function mergeRepositories(...groups: readonly (readonly ReviewRepository[])[]): readonly ReviewRepository[] {
  const seen = new Map<string, ReviewRepository>()
  for (const { host, owner, name } of groups.flat()) seen.set(repositoryKey({ host, owner, name }), { host, owner, name })
  return [...seen].sort(([left], [right]) => left.localeCompare(right)).map(([, repository]) => repository)
}

/** The hint an item carries: a dictionary key and its values. */
export interface ReviewHint {
  /** Dictionary key of the hint text. */
  readonly key: ForgePanelKey
  /** Values interpolated into the text. */
  readonly params: Readonly<Record<string, string>>
  /** `error` for a hint that asks for the user's action, `success` for an approval, otherwise none. */
  readonly tone: 'error' | 'success' | undefined
}

/**
 * Pick the one hint an open item shows, most urgent first: the user requested changes and a review is asked again, a
 * review asked of one of the user's teams, the user approved the latest commit, a draft, and on the user's own change
 * requests the review decision. A merged or closed item shows none, since no step of its review is left.
 * @param summary - the item.
 * @param filter - the list the item shows in.
 * @returns the hint, or undefined without one.
 */
export function reviewHint(summary: ChangeRequestSummary, filter: ForgeViewerFilter): ReviewHint | undefined {
  if (summary.state !== 'open') return undefined
  const { viewerReview, viewerRequest } = summary
  if (viewerReview?.verdict === 'changes-requested' && viewerRequest !== null) {
    return { key: 'reviewPage.hint.rerequested', params: {}, tone: 'error' }
  }
  if (viewerRequest !== null && viewerRequest.team !== null) {
    return { key: 'reviewPage.hint.team', params: { team: viewerRequest.team }, tone: undefined }
  }
  if (viewerReview?.verdict === 'approved' && viewerReview.reviewedSha === summary.headSha) {
    return { key: 'reviewPage.hint.approvedByYou', params: {}, tone: 'success' }
  }
  if (summary.draft) return { key: 'change.state.draft', params: {}, tone: undefined }
  if (filter !== 'authored') return undefined
  if (summary.reviewDecision === 'changes-requested') return { key: 'reviewPage.hint.changesRequested', params: {}, tone: 'error' }
  if (summary.reviewDecision === 'approved') return { key: 'reviewPage.hint.approved', params: {}, tone: 'success' }
  return undefined
}

/**
 * The time a listed change request shows: the one its lists are ordered by.
 * @param summary - the listed change request.
 * @param order - the order of the lists.
 * @returns the ISO 8601 creation time in the two creation orders, else the update time.
 */
export function summaryTime(summary: ChangeRequestSummary, order: ForgeViewerOrder): string {
  return order === 'updated' ? summary.updatedAt : summary.createdAt
}

/**
 * The tone of a listed change request as its glyph draws it.
 * @param summary - the item.
 * @returns the tone.
 */
export function summaryTone(summary: ChangeRequestSummary): ChangeRequestTone {
  return toneOf({ state: summary.state, draft: summary.draft, checksRollup: summary.checksRollup, reviewDecision: summary.reviewDecision,
    mergeability: 'unknown' })
}

/**
 * The checks outcome the glyph of a listed change request marks.
 * @param summary - the item.
 * @returns the outcome of an open item whose head commit has checks, else undefined.
 */
export function summaryChecks(summary: ChangeRequestSummary): Exclude<ChangeRequestSummary['checksRollup'], 'none'> | undefined {
  if (summary.state !== 'open' || summary.checksRollup === 'none') return undefined
  return summary.checksRollup
}

/**
 * Read the search text as a change request URL to open directly.
 * @param query - search text.
 * @returns the URL, or undefined when the text is not one absolute HTTP(S) URL.
 */
export function pastedUrl(query: string): string | undefined {
  const text = query.trim()
  if (!/^https?:\/\/\S+$/i.test(text)) return undefined
  try {
    return new URL(text).href
  } catch (error) {
    void error // Text that only looks like a URL is searched for instead.
    return undefined
  }
}

/** An HTML image tag with its source in double or single quotes. */
const HTML_IMAGE = /<img\b[^>]*?\bsrc\s*=\s*(["'])([\s\S]*?)\1[^>]*>/gi

/**
 * Prepare a change request description for Markdown rendering: an HTML image becomes a Markdown image, which the
 * renderer shows while it drops other HTML, and each attachment address the host signed is replaced by its signed URL.
 * @param body - the description as written.
 * @param images - signed URL of each attachment address.
 * @returns the Markdown to render.
 */
export function descriptionMarkdown(body: string, images: Readonly<Record<string, string>>): string {
  const markdown = body.replace(HTML_IMAGE, (tag: string, _quote: string, source: string) => {
    const alt = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag)
    const text = (alt?.[1] ?? alt?.[2] ?? '').replace(/[[\]]/g, '')
    return `![${text}](${source})`
  })
  let replaced = markdown
  for (const [address, signed] of Object.entries(images)) replaced = replaced.split(address).join(signed)
  return replaced
}
