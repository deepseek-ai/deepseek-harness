/**
 * The review page's detail of one change request: its header with state, repository, labels, title, author, times, and
 * branches; the merge action beside the actions that open the change request on its code host, copy its link, and read
 * it again; and the summary, changes, and chat tabs with the Status button at the end of their row, which carries the
 * worst outcome of the merge state, the checks, and the review. The summary shows the description and the activity,
 * beside the status column where the detail is wide enough and the reader has not folded the column away; elsewhere
 * the Status button opens the status blocks in a panel over the tab. While the change request is read, a skeleton of
 * the same layout stands in for it. The header starts with the control that hides or shows the list column, or goes
 * back to it where the page shows one column; that control names the page while the list column, whose heading names
 * it, does not show, and its accessible name then starts with that name. Where the page shows one column, the header
 * folds to its first row and the tabs: by the button at the end of that row, and by itself once the shown tab's content
 * has scrolled.
 */

import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject, type UIEvent,
} from 'react'
import clsx from 'clsx'
import {
  Button, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconChevronLeftOutlineRegular, IconChevronUpOutlineRegular,
  IconCopyOutlineRegular, IconEllipsisOutlineRegular, MarkdownText, Menu, MenuItemButton, Tooltip, type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  ChangeRequestActivity, ChangeRequestDescription, ChangeRequestSnapshot, ChangeRequestStateChange, ForgeDescription, ForgeFailure,
} from '@deepseek-ai/dsh-experimental-forge/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { ForgeReviewChangeRequest } from '../../types.ts'
import loading from '../ChangesLoading.module.css'
import { ChangeRequestPrimary, StatusMark, type ChangeRequestActions } from '../ChangeRequestCard.tsx'
import { openOnLabel } from '../forge-copy.ts'
import { formatAgo } from '../format.ts'
import { ChangeRequestGlyph, ForgeGlyph, ListPanelGlyph } from '../glyphs.tsx'
import { RefreshGlyph } from '../RefreshGlyph.tsx'
import type { StreamRead } from './host-stream.ts'
import type { ForgePanelKey, NS } from '../locales.ts'
import { useOverlayDismiss } from '../overlay-dismiss.ts'
import { descriptionMarkdown } from './review-lists.ts'
import type { ReviewTab } from './review-store.ts'
import { ReviewActivity } from './ReviewActivity.tsx'
import { ReviewLabels } from './ReviewLabels.tsx'
import { ActivitySkeleton, DescriptionSkeleton, HeaderSkeleton, StatusSkeleton } from './ReviewSkeleton.tsx'
import { ReviewStatus } from './ReviewStatus.tsx'
import { TONE_LABEL, type ChangeRequestTone } from '../status.ts'
import css from './ReviewPage.module.css'

type Translate = PropsLocale<typeof NS>['t']

/** How long before signed image addresses expire the description is read again, in milliseconds. */
const IMAGE_RENEWAL_MS = 30_000

/** How long the copy action shows that it copied, in milliseconds. */
const COPIED_MS = 1500

const FAILURE: Record<ForgeFailure['code'], ForgePanelKey> = {
  'not-found': 'reviewPage.notFound',
  'unauthenticated': 'change.failure.unauthenticated',
  'rate-limited': 'change.failure.rateLimited',
  'too-large': 'change.failure.unavailable',
  'stale': 'change.failure.unavailable',
  'unsupported': 'change.failure.unavailable',
  'tool-missing': 'change.failure.unavailable',
  'unavailable': 'change.failure.unavailable',
}

const TAB_ORDER: readonly ReviewTab[] = ['summary', 'changes', 'chat']

/**
 * Least width of the detail, in pixels, at which the status column docks beside the summary. The column takes up to
 * 340px and a 24px gap, so a narrower detail would leave the description under about 400px: 276px in a 680px detail.
 */
const DOCK_MIN = 800

/** What the summary tab reads and writes on the code host. */
export interface ReviewSummaryFace {
  /** Read the description and labels of a change request. */
  readonly readDescription: (url: string, signal: AbortSignal) => Promise<RemoteResult<ChangeRequestDescription>>
  /** Read the activity of a change request; null for a provider that reads none. */
  readonly readActivity: (url: string, signal: AbortSignal) => Promise<RemoteResult<ChangeRequestActivity | null>>
  /** Add a comment to a change request's conversation. */
  readonly addComment: (url: string, body: string) => Promise<RemoteResult<void>>
}

/** Props of the detail. */
export interface ReviewDetailProps extends ReviewSummaryFace {
  /** URL of the change request. */
  readonly url: string
  /** The change request stream. */
  readonly read: StreamRead<ForgeReviewChangeRequest>
  /** Shown tab. */
  readonly tab: ReviewTab
  /** Show a tab. */
  readonly onTab: (tab: ReviewTab) => void
  /** Show the changes tab with one commit chosen, named as the activity names it. */
  readonly onOpenCommit: (sha: string) => void
  /** The page's list controls, or undefined for a right-Sidebar resource tab without a list column. */
  readonly navigation?: {
    /** Whether the list column hides. */
    readonly listHidden: boolean
    /** Hide or show the list column. */
    readonly onToggleList: () => void
    /** Leave the detail for the list, where the page shows one column. */
    readonly onBack: () => void
  } | undefined
  /** Whether the reader folded the status column away, where the detail is wide enough to show it beside the summary. */
  readonly statusHidden: boolean
  /** Fold the status column away, or show it again. */
  readonly onToggleStatus: () => void
  /** Current epoch milliseconds for relative times. */
  readonly now: number
  /** Active UI language for numeric formatting. */
  readonly locale: string
  /** The card actions, acting on this change request. */
  readonly actions: ChangeRequestActions
  /** Open the providers' host lists, offered for a URL no provider serves; undefined while they cannot be opened. */
  readonly onAddHost: (() => void) | undefined
  /** The changes tab's content, kept while the detail shows so pending review comments survive tab switches. */
  readonly renderChanges: (frame: ForgeReviewChangeRequest) => ReactNode
  /** The chat tab's content. */
  readonly renderChat: (frame: ForgeReviewChangeRequest) => ReactNode
  /** Quotes added to the conversation while the chat tab was not shown. */
  readonly unseenQuotes: number
  /** Whether the page's primary pointer is coarse, which keeps the reviewer search from focusing its field. */
  readonly coarsePointer: boolean
  /** Forge panel copy. */
  readonly t: Translate
}

/** How far, in pixels, a tab's content scrolls down before the header folds. */
const FOLD_AFTER = 48

/** A tab whose content scrolls under the header. The chat keeps its content at its end and scrolls inside its own view. */
type ScrolledTab = Exclude<ReviewTab, 'chat'>

/** Whether the header is folded on each tab. */
type HeaderFolds = Readonly<Record<ReviewTab, boolean>>

/** What the scrolls of one tab's content remember between events. Nothing draws it. */
interface FoldMemory {
  /**
   * While the header is unfolded: the position the content must scroll {@link FOLD_AFTER} past before the header
   * folds, which is the lowest one since the header unfolded. Null stands for the next position, which is where the
   * reader unfolded the header.
   */
  lowest: number | null
  /** While the header is folded: whether the reader's button folded it, not the content's scrolling. */
  byButton: boolean
}

/**
 * The fold of the two tabs that draw anew each time they show: the summary from its top, so unfolded, and the chat
 * with its content kept at its end, so folded. The changes view keeps its place across tabs, and so its fold.
 */
const FOLD_ON_ENTRY = { summary: false, chat: true } as const satisfies Partial<HeaderFolds>

/**
 * The element a scroll event moved, when it is the one a tab's content scrolls in: the panel itself on the summary
 * tab, the changes view's file list on the changes tab. Lines of code and tables scroll inside the panel too, and the
 * panel returns to its top when the summary leaves it; none of those says where the shown tab's content is.
 * @param tab - the shown tab.
 * @param event - a scroll inside the tab panel.
 * @returns the element, or null for any other scroll.
 */
function scrolledContent(tab: ScrolledTab, event: UIEvent<HTMLElement>): HTMLElement | null {
  // A scroll event inside the panel comes from an element.
  const target = event.target as HTMLElement
  if (tab === 'summary') return target === event.currentTarget ? target : null
  return target.hasAttribute('data-forge-changes-scroll') ? target : null
}

/**
 * Fold the detail's header by the shown tab's content: folded once the content has scrolled down, unfolded once it
 * is back at its top, and either way by the reader's button until the content scrolls on. The stylesheet draws the
 * fold only where the page shows one column.
 * @param tab - the shown tab.
 * @returns whether the header is folded, the button's action, and the handler of scrolls inside the tab panel.
 */
function useHeaderFold(tab: ReviewTab): {
  readonly folded: boolean
  readonly toggle: () => void
  readonly scrolled: (event: UIEvent<HTMLElement>) => void
} {
  const [folds, setFolds] = useState<HeaderFolds>({ ...FOLD_ON_ENTRY, changes: false })
  const [shown, setShown] = useState(tab)
  // Decided while rendering, so a tab never draws a frame with the fold it had when it last showed.
  if (shown !== tab) {
    setShown(tab)
    setFolds(current => ({ ...current, ...FOLD_ON_ENTRY }))
  }
  const folded = folds[tab]
  const memory = useRef<Record<ScrolledTab, FoldMemory>>({
    summary: { lowest: 0, byButton: false }, changes: { lowest: 0, byButton: false },
  })
  const setFolded = (next: boolean): void => { setFolds(current => ({ ...current, [tab]: next })) }
  const toggle = (): void => {
    if (tab !== 'chat') {
      const seen = memory.current[tab]
      if (folded) seen.lowest = null
      else seen.byButton = true
    }
    setFolded(!folded)
  }
  const scrolled = (event: UIEvent<HTMLElement>): void => {
    if (tab === 'chat') return
    const content = scrolledContent(tab, event)
    if (content === null) return
    const seen = memory.current[tab]
    const top = content.scrollTop
    if (folded) {
      // Back at its top. After the reader's button folded the header, content that no longer overflows did not scroll
      // there: the fold made its box tall enough to hold it, and the reader's fold stays.
      if (top <= 0 && (!seen.byButton || content.scrollHeight > content.clientHeight)) {
        seen.lowest = 0
        setFolded(false)
      }
      return
    }
    const from = Math.min(seen.lowest ?? top, top)
    seen.lowest = from
    // Folding makes the content's box taller, though never taller than the window. Content too short to stay at
    // this position in a box that tall would be pushed back to its top, which unfolds the header, and would fold it
    // again at the next scroll.
    if (top > from + FOLD_AFTER && content.scrollHeight - window.innerHeight >= top) {
      seen.byButton = false
      setFolded(true)
    }
  }
  return { folded, toggle, scrolled }
}

/** One description read, keyed by URL, update time, and attempt. */
interface DescriptionRead {
  readonly key: string
  readonly description: ChangeRequestDescription | null
  readonly failure: string | null
}

/** The description read for one change request, read again when it changes and before its signed images expire. */
function useDescription(url: string, updatedAt: string | null, read: ReviewDetailProps['readDescription']): {
  readonly description: ChangeRequestDescription | null
  readonly failure: string | null
  readonly retry: () => void
} {
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<DescriptionRead | null>(null)
  const key = `${url}\n${updatedAt ?? ''}\n${attempt}`
  useEffect(() => {
    const controller = new AbortController()
    void read(url, controller.signal).then((result) => {
      if (controller.signal.aborted) return
      setState(previous => result.ok
        ? { key, description: result.value, failure: null }
        : { key, description: previous?.key.startsWith(`${url}\n`) === true ? previous.description : null, failure: result.error.message })
    })
    return () => { controller.abort() }
  }, [url, key, read])
  const expireAt = state?.description?.imagesExpireAt ?? null
  useEffect(() => {
    if (expireAt === null) return
    const delay = Math.max(0, Date.parse(expireAt) - Date.now() - IMAGE_RENEWAL_MS)
    if (!Number.isFinite(delay)) return
    const timer = setTimeout(() => { setAttempt(value => value + 1) }, delay)
    return () => { clearTimeout(timer) }
  }, [expireAt])
  const current = state !== null && state.key.startsWith(`${url}\n`) ? state : null
  return { description: current?.description ?? null, failure: current?.failure ?? null, retry: () => { setAttempt(value => value + 1) } }
}

/**
 * Tell whether the tab panel is wide enough to dock the status column, as a value that renders again when it changes.
 * The width decides which elements exist: a column inside the summary, or a panel over the tab that a press elsewhere
 * closes, with the Status button's expanded state. A container query cannot choose between those, so the width is
 * measured; the column's height limit is layout alone and lives in the stylesheet.
 * @returns the function that takes the panel element, and whether the column docks.
 */
function usePanelRoom(): { readonly attach: (element: HTMLElement | null) => void; readonly wide: boolean } {
  const [element, attach] = useState<HTMLElement | null>(null)
  const [wide, setWide] = useState(false)
  useLayoutEffect(() => {
    if (element === null) return
    // One read before the first paint, so a wide detail never draws without its column first. Later widths come with
    // the observer's entries, which cost no layout read.
    setWide(element.getBoundingClientRect().width >= DOCK_MIN)
    const observer = new ResizeObserver((entries) => {
      // One element is observed and it is one box, so this sets the width of the latest entry.
      for (const entry of entries) for (const box of entry.borderBoxSize) setWide(box.inlineSize >= DOCK_MIN)
    })
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [element])
  return { attach, wide }
}

/**
 * Keep the keyboard on the page when a status region leaves it. The docked column and the panel over the tab replace
 * each other as the detail's width changes, and a row in either can open another tab. If the focus is inside the
 * region as it leaves, the Status button, which stays, takes it; the focus would otherwise fall to the document, and
 * the next Tab would start from the top of the page.
 * @param props.region - the element of the region.
 * @param props.opener - the Status button.
 * @param props.children - the region.
 * @returns the region.
 */
function StatusRegion({ region, opener, children }: {
  readonly region: RefObject<HTMLElement | null>
  readonly opener: RefObject<HTMLElement | null>
  readonly children: ReactNode
}): ReactNode {
  // React undoes the layout effects of a component that leaves before it removes the component's elements, so the
  // focus is still where the reader left it.
  useLayoutEffect(() => () => {
    if (region.current?.contains(document.activeElement) === true) opener.current?.focus({ preventScroll: true })
  }, [region, opener])
  return children
}

/** The states the state menu lists, in its order. */
const MENU_STATES = ['draft', 'open', 'closed'] as const

/** The state each change of state leads to. */
const STATE_AFTER: Record<ChangeRequestStateChange, typeof MENU_STATES[number]> = {
  ready: 'open',
  reopen: 'open',
  draft: 'draft',
  close: 'closed',
}

/**
 * The state chip of the detail header: where the change request is in its life. Where the code host lets the reader
 * change the state and the surface can ask for it, the chip opens the state menu; any other chip only names the state.
 */
function StateChip({ frame, snapshot, name, changeState, t }: {
  readonly frame: ForgeReviewChangeRequest
  readonly snapshot: ChangeRequestSnapshot
  readonly name: string
  readonly changeState: ChangeRequestActions['changeState']
  readonly t: Translate
}): ReactNode {
  const life = snapshot.state === 'open' && snapshot.draft ? 'draft' : snapshot.state
  const changes = snapshot.stateChanges ?? []
  const body = <><ChangeRequestGlyph tone={life} size={14} />{t(TONE_LABEL[life])}</>
  if (changeState === undefined || changes.length === 0) return <span className={css.stateChip} data-tone={life}>{body}</span>
  return <StateMenu frame={frame} life={life} changes={changes} name={name} changeState={changeState} t={t}>{body}</StateMenu>
}

/**
 * The state chip as a menu of the states, with the current one checked. Choosing another state asks the code host for
 * the change at once, except that closing waits for a second, confirming row.
 */
function StateMenu({ frame, life, changes, name, changeState, children, t }: {
  readonly frame: ForgeReviewChangeRequest
  readonly life: ChangeRequestTone
  readonly changes: readonly ChangeRequestStateChange[]
  readonly name: string
  readonly changeState: NonNullable<ChangeRequestActions['changeState']>
  readonly children: ReactNode
  readonly t: Translate
}): ReactNode {
  const [open, setOpen] = useState(false)
  // Whether the reader chose Closed and the menu waits for the confirmation.
  const [closing, setClosing] = useState(false)
  // One request at a time: the chip stays disabled until the previous one settles.
  const [busy, setBusy] = useState(false)
  const close = useCallback((): void => {
    setOpen(false)
    setClosing(false)
  }, [])
  const run = useCallback((change: ChangeRequestStateChange): void => {
    close()
    setBusy(true)
    void changeState(frame, change).finally(() => { setBusy(false) })
  }, [changeState, close, frame])
  const select = useCallback((id: string): void => {
    const change = changes.find(candidate => STATE_AFTER[candidate] === id)
    if (change === 'close') setClosing(true)
    else if (change === undefined) setClosing(false)
    else run(change)
  }, [changes, run])
  const confirmClose = useCallback((): void => { run('close') }, [run])
  const items = useMemo((): MenuEntry[] => MENU_STATES
    .filter(state => state === life || changes.some(change => STATE_AFTER[change] === state))
    .map(state => ({ id: state, label: t(TONE_LABEL[state]) })), [changes, life, t])
  return (
    <Menu
      open={open}
      onClose={close}
      portal
      items={items}
      selectedId={closing ? 'closed' : life}
      onSelect={select}
      anchor={(
        <button type="button" className={clsx(css.stateChip, css.stateChipButton)} data-tone={life} aria-haspopup="menu" aria-expanded={open}
          disabled={busy} data-forge-review-state="" onClick={() => { if (open) close(); else setOpen(true) }}>
          {children}
          <IconChevronDownOutlineRegular size={12} />
        </button>
      )}
    >
      {closing && (
        <MenuItemButton separatorBefore danger onSelect={confirmClose}>{t('reviewPage.closeConfirm', { name })}</MenuItemButton>
      )}
    </Menu>
  )
}

/** The button that marks a draft ready for review. */
function ReadyButton({ frame, markReady, t }: {
  readonly frame: ForgeReviewChangeRequest
  readonly markReady: NonNullable<ChangeRequestActions['markReady']>
  readonly t: Translate
}) {
  // One request at a time: the action stays disabled until the previous one settles.
  const [busy, setBusy] = useState(false)
  const submit = useCallback((): void => {
    setBusy(true)
    void markReady(frame).finally(() => { setBusy(false) })
  }, [frame, markReady])
  return (
    <Button size="sm" variant="outline" className={css.readyAction} disabled={busy} onClick={submit}>
      {t('change.markReady')}
    </Button>
  )
}

/** The ready-for-review action of an open draft, when the surface offers it. */
function MarkReady({ frame, actions, t }: {
  readonly frame: ForgeReviewChangeRequest
  readonly actions: ChangeRequestActions
  readonly t: Translate
}): ReactNode {
  const { markReady } = actions
  if (markReady === undefined) return null
  return (
    <div className={css.primary}>
      <ReadyButton frame={frame} markReady={markReady} t={t} />
    </div>
  )
}

/**
 * The actions that leave the page or read again: open the change request on its code host, copy its link, and read its
 * status again. They show as three icon buttons; where the header is narrow its style shows them folded into one menu
 * instead, so both forms render.
 */
function LinkActions({ url, forge, actions, onRefresh, t }: {
  readonly url: string
  readonly forge: ForgeDescription | null
  readonly actions: ChangeRequestActions
  /** Read the status again; a promise it returns settles when the read ends. */
  readonly onRefresh: () => void | Promise<void>
  readonly t: Translate
}): ReactNode {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => { setCopied(false) }, COPIED_MS)
    return () => { clearTimeout(timer) }
  }, [copied])
  const openLabel = openOnLabel(t, forge?.label ?? null)
  const copy = useCallback((): void => {
    actions.copyLink(url)
    setCopied(true)
  }, [actions, url])
  const refresh = useCallback((): void => {
    setRefreshing(true)
    void Promise.resolve(onRefresh()).finally(() => { setRefreshing(false) })
  }, [onRefresh])
  const close = useCallback((): void => { setOpen(false) }, [])
  const select = useCallback((id: string): void => {
    setOpen(false)
    if (id === 'open') actions.openLink(url)
    else if (id === 'copy') copy()
    else refresh()
  }, [actions, copy, refresh, url])
  const items: MenuEntry[] = [
    { id: 'open', label: openLabel },
    { id: 'copy', label: t('change.copy') },
    { id: 'refresh', label: t('reviewPage.refresh') },
  ]
  return (
    <>
      <span className={css.linkActions} data-forge-review-actions="">
        <Tooltip label={openLabel} side="bottom">
          <button type="button" className={css.iconButton} aria-label={openLabel} onClick={() => { actions.openLink(url) }}>
            <ForgeGlyph forge={forge?.forge ?? null} size={16} />
          </button>
        </Tooltip>
        <Tooltip label={t(copied ? 'reviewPage.copied' : 'reviewPage.copyLink')} side="bottom">
          <button type="button" className={css.iconButton} aria-label={t('reviewPage.copyLink')} onClick={copy}>
            {copied ? <IconCheckOutlineRegular size={16} className={css.copied} /> : <IconCopyOutlineRegular size={16} />}
          </button>
        </Tooltip>
        <Tooltip label={t('reviewPage.refresh')} side="bottom" align="end">
          <button type="button" className={css.iconButton} aria-label={t('reviewPage.refresh')} onClick={refresh}>
            <RefreshGlyph busy={refreshing} size={16} />
          </button>
        </Tooltip>
      </span>
      <span className={css.moreAction}>
        <Menu
          open={open}
          onClose={close}
          portal
          align="end"
          anchor={(
            <Tooltip label={t('reviewPage.more')} side="bottom">
              <button type="button" className={css.iconButton} aria-label={t('reviewPage.more')} aria-haspopup="menu" aria-expanded={open}
                onClick={() => { setOpen(!open) }}>
                <IconEllipsisOutlineRegular size={16} />
              </button>
            </Tooltip>
          )}
          items={items}
          onSelect={select}
        />
      </span>
    </>
  )
}

/** The summary tab: the description and the activity, beside the docked status column when there is one. */
function Summary({ frame, snapshot, description, readActivity, addComment, onOpenChanges, onOpenCommit, now, actions, status, t }: {
  readonly frame: ForgeReviewChangeRequest
  readonly snapshot: ChangeRequestSnapshot
  readonly description: ReturnType<typeof useDescription>
  readonly readActivity: ReviewDetailProps['readActivity']
  readonly addComment: ReviewDetailProps['addComment']
  readonly onOpenChanges: () => void
  readonly onOpenCommit: ReviewDetailProps['onOpenCommit']
  readonly now: number
  readonly actions: ChangeRequestActions
  /** The docked status column, or null while the status is folded away or opens over the tab. */
  readonly status: ReactNode
  readonly t: Translate
}): ReactNode {
  const labels = useMemo(() => ({
    code: {
      copyLabel: t('reviewPage.markdown.copy'),
      copiedLabel: t('reviewPage.markdown.copied'),
      toolbarLabels: { codeLabel: t('reviewPage.markdown.code'), wrapLabel: t('reviewPage.markdown.wrap'), unwrapLabel: t('reviewPage.markdown.unwrap') },
    },
    footnotes: t('reviewPage.markdown.footnotes'),
  }), [t])
  const read = description.description
  const markdown = useMemo(() => read === null ? null : descriptionMarkdown(read.body, read.images), [read])
  return (
    <div className={clsx(css.summary, status !== null && css.summaryDocked)}>
      <div className={css.document}>
        <section aria-label={t('reviewPage.description')}>
          <h3 className={css.caption}>{t('reviewPage.description')}</h3>
          {markdown === null
            ? description.failure === null
              ? <DescriptionSkeleton />
              : (
                <div className={css.notice} role="status">
                  <span>{t('reviewPage.descriptionFailed', { message: description.failure })}</span>
                  <Button size="sm" variant="outline" onClick={description.retry}>{t('retry')}</Button>
                </div>
              )
            : markdown.trim() === ''
              ? <p className={css.muted}>{t('reviewPage.descriptionEmpty')}</p>
              : <MarkdownText text={markdown} labels={labels} omitHtml />}
        </section>
        {/* A submitted review or a new comment changes the activity, and each moves one of the two values. */}
        <ReviewActivity url={frame.url} revision={`${snapshot.updatedAt}\n${frame.reviewRevision}`} forge={frame.forge?.label ?? null}
          read={readActivity} comment={addComment} onOpenChanges={onOpenChanges} onOpenCommit={onOpenCommit} openLink={actions.openLink}
          now={now} markdown={labels} t={t} />
      </div>
      {status}
    </div>
  )
}

/**
 * Render the detail of one change request.
 * @param props - the change request stream, the tab, actions, the pointer accuracy, and copy.
 * @returns the detail.
 */
export function ReviewDetail({
  url, read, tab, onTab, onOpenCommit, navigation, statusHidden, onToggleStatus, now, locale, actions,
  readDescription, readActivity, addComment, onAddHost, renderChanges, renderChat, unseenQuotes, coarsePointer, t,
}: ReviewDetailProps): ReactNode {
  const frame = read.frame
  const snapshot = frame?.snapshot ?? null
  const description = useDescription(url, snapshot?.updatedAt ?? null, readDescription)
  const fold = useHeaderFold(tab)
  const foldId = useId()
  // The changes view is the detail's largest subtree. It is the same element while its inputs are the same, so a
  // render of the detail for another reason, such as the header's fold, does not render the view again.
  const changes = useMemo(() => frame === undefined ? null : renderChanges(frame), [frame, renderChanges])
  const room = usePanelRoom()
  // The status docks beside the summary where the detail has the width; on the other tabs and in a narrower detail the
  // Status button opens it over the tab instead.
  const docks = tab === 'summary' && room.wide
  const [floating, setFloating] = useState(false)
  const statusShown = docks ? !statusHidden : floating
  const statusToggle = useRef<HTMLButtonElement>(null)
  const statusFloat = useRef<HTMLDivElement>(null)
  const statusDock = useRef<HTMLElement>(null)
  const statusId = useId()
  const closeFloating = useCallback((): void => { setFloating(false) }, [])
  const dismiss = useOverlayDismiss(!docks && floating, closeFloating, statusFloat, statusToggle)
  // The floating panel belongs to the tab and the width it opened at.
  useEffect(() => { setFloating(false) }, [tab, docks])
  // The list column's heading names the page. While that column does not show, the control that brings it back does.
  let listToggle: ReactNode = null
  if (navigation !== undefined) {
    const pageName = <span className={css.pageName}>{t('reviewPage.title')}</span>
    // A control's accessible name is its content: the page name where it is drawn, then the action, which is never
    // drawn. The space between them is a text node of the control itself, because a name computed from content drops
    // the white space at the edges of each child and joins inline children without any.
    const action = (text: string): ReactNode => <>{' '}<span className={css.visuallyHidden}>{text}</span></>
    const toggleLabel = t(navigation.listHidden ? 'reviewPage.showList' : 'reviewPage.hideList')
    listToggle = (
      <>
        <button type="button" className={clsx(css.iconButton, css.backButton, css.namedButton)} onClick={navigation.onBack}>
          <IconChevronLeftOutlineRegular size={16} />
          {pageName}
          {action(t('reviewPage.back'))}
        </button>
        <Tooltip label={toggleLabel} side="bottom">
          <button type="button" className={clsx(css.iconButton, css.listToggle, navigation.listHidden && css.namedButton)}
            aria-pressed={!navigation.listHidden} onClick={navigation.onToggleList}>
            <ListPanelGlyph />
            {navigation.listHidden && pageName}
            {action(toggleLabel)}
          </button>
        </Tooltip>
      </>
    )
  }
  const forge = frame?.forge ?? null
  const retryDetail = useCallback((): void => {
    if (read.stopped !== null) read.retry()
    else void actions.retry()
  }, [actions, read])
  const openDetail = useCallback((): void => { actions.openLink(url) }, [actions, url])
  const openChanges = useCallback((): void => { onTab('changes') }, [onTab])
  if (frame === undefined || snapshot === null) {
    const failure = frame?.update !== undefined && frame.update !== null && 'failure' in frame.update ? frame.update.failure : undefined
    const stopped = read.stopped !== null
    const links = <LinkActions url={url} forge={forge} actions={actions} onRefresh={stopped ? read.retry : actions.retry} t={t} />
    if (!stopped && failure === undefined) {
      // Nothing is read yet: the layout of the detail in skeleton rows, with the actions that need only the URL.
      return (
        <div className={css.detail} data-forge-review-detail={url} aria-busy="true">
          <span className={css.visuallyHidden} role="status">{t('reviewPage.detailLoading')}</span>
          <header className={css.detailHeader}>
            <div className={css.detailBar}>
              {listToggle}
              <span className={clsx(loading.fill, css.skeletonChip)} aria-hidden="true" />
              <span className={clsx(loading.fill, css.skeletonRepository)} aria-hidden="true" />
              <span className={css.labelsSlot} />
              <span className={css.headerActions}>{links}</span>
            </div>
            <HeaderSkeleton />
          </header>
          <div ref={room.attach} className={css.panel}>
            <div className={clsx(css.summary, room.wide && !statusHidden && css.summaryDocked)}>
              <div className={css.document}>
                <section aria-label={t('reviewPage.description')}>
                  <h3 className={css.caption}>{t('reviewPage.description')}</h3>
                  <DescriptionSkeleton />
                </section>
                <section className={css.activity} aria-label={t('reviewPage.activity')}>
                  <h3 className={css.caption}>{t('reviewPage.activity')}</h3>
                  <ActivitySkeleton />
                </section>
              </div>
              {room.wide && !statusHidden && <StatusSkeleton />}
            </div>
          </div>
        </div>
      )
    }
    let body: ReactNode
    if (read.stopped?.code === 'forgePanel/unrecognized-url') {
      body = (
        <>
          <p className={css.emptyTitle}>{t('reviewPage.unrecognized')}</p>
          <p className={css.emptyHint}>{t('reviewPage.unrecognizedHint')}</p>
          {onAddHost !== undefined && (
            <div className={css.actions}><Button size="sm" variant="outline" onClick={onAddHost}>{t('reviewPage.addHost')}</Button></div>
          )}
        </>
      )
    } else {
      body = (
        <>
          <p className={css.emptyTitle}>{failure === undefined ? t('reviewPage.loadFailed') : t(FAILURE[failure.code])}</p>
          {failure !== undefined && failure.message !== '' && <p className={css.emptyHint}>{failure.message}</p>}
          <div className={css.actions}>
            <Button size="sm" variant="outline" onClick={retryDetail}>{t('retry')}</Button>
            <Button size="sm" variant="outline" onClick={openDetail}>{openOnLabel(t, forge?.label ?? null)}</Button>
          </div>
        </>
      )
    }
    return (
      <div className={css.detail} data-forge-review-detail={url}>
        <div className={css.detailBar}>{listToggle}<span className={css.headerActions}>{links}</span></div>
        <div className={css.centered} role="status">{body}</div>
      </div>
    )
  }
  const { repository, number } = frame.ref
  const name = t('change.number', { number })
  const created = description.description === null ? undefined : formatAgo(description.description.createdAt, now, t)
  const updated = formatAgo(snapshot.updatedAt, now, t)
  const statusLabel = t('change.status')
  const blocks = (
    <ReviewStatus frame={frame} snapshot={snapshot} name={name} now={now} actions={actions} locale={locale}
      coarsePointer={coarsePointer} t={t} />
  )
  const docked = docks && !statusHidden
    ? (
      <StatusRegion region={statusDock} opener={statusToggle}>
        <aside ref={statusDock} id={statusId} className={css.facts} aria-label={t('reviewPage.status')}>{blocks}</aside>
      </StatusRegion>
    )
    : null
  const toggleStatus = (): void => {
    if (docks) onToggleStatus()
    else setFloating(!floating)
  }
  const tabLabel = (value: ReviewTab): ReactNode => value === 'changes'
    ? <>{t('reviewPage.tab.changes')}<span className={css.added}>{`+${snapshot.additions.toLocaleString(locale)}`}</span>
      <span className={css.deleted}>{`−${snapshot.deletions.toLocaleString(locale)}`}</span></>
    : value === 'summary' ? t('reviewPage.tab.summary')
      : <>{t('reviewPage.tab.chat')}{unseenQuotes > 0 && (
        <span className={css.tabBadge} aria-label={t('reviewPage.chatQuotes', { count: unseenQuotes })}>{unseenQuotes}</span>
      )}</>
  const foldLabel = t(fold.folded ? 'reviewPage.unfoldHeader' : 'reviewPage.foldHeader')
  return (
    <div className={css.detail} data-forge-review-detail={url}>
      <header className={css.detailHeader} data-folded={fold.folded ? '' : undefined}>
        <div className={css.detailBar}>
          {listToggle}
          <StateChip frame={frame} snapshot={snapshot} name={name} changeState={actions.changeState} t={t} />
          <a className={css.repository} href={snapshot.url} target="_blank" rel="noreferrer"
            onClick={(event) => { event.preventDefault(); actions.openLink(snapshot.url) }}>
            <span className={css.repositoryName}>{`${repository.owner}/${repository.name}`}</span>
            <span className={css.number}>{name}</span>
          </a>
          <span className={css.labelsSlot}>
            {description.description !== null && (
              <ReviewLabels labels={description.description.labels} truncated={description.description.labelsTruncated} t={t} />
            )}
          </span>
          <span className={css.headerActions}>
            {snapshot.state === 'open' && snapshot.draft
              ? <MarkReady frame={frame} actions={actions} t={t} />
              : (
                <ChangeRequestPrimary entry={frame} snapshot={snapshot} name={name} actions={actions} className={css.primary} blocked
                  t={t} />
              )}
            <LinkActions url={snapshot.url} forge={forge} actions={actions} onRefresh={actions.retry} t={t} />
            <Tooltip label={foldLabel} side="bottom" align="end">
              <button type="button" className={clsx(css.iconButton, css.foldToggle)} aria-label={foldLabel} aria-expanded={!fold.folded}
                aria-controls={foldId} data-forge-review-header-fold="" onClick={fold.toggle}>
                {fold.folded ? <IconChevronDownOutlineRegular size={16} /> : <IconChevronUpOutlineRegular size={16} />}
              </button>
            </Tooltip>
          </span>
        </div>
        <div className={css.headerFold} id={foldId}>
          <div className={css.headerFoldBody}>
            <h1 className={css.detailTitle}>{snapshot.title}</h1>
            <div className={css.detailMeta}>
              {snapshot.author !== null && <span>{snapshot.author}</span>}
              {created !== undefined && <><span aria-hidden="true">·</span><span>{t('reviewPage.created', { time: created })}</span></>}
              {updated !== undefined && <><span aria-hidden="true">·</span><span>{t('reviewPage.updated', { time: updated })}</span></>}
              <span aria-hidden="true">·</span>
              <span className={css.branches}>{`${snapshot.headBranch} → ${snapshot.baseBranch}`}</span>
            </div>
          </div>
        </div>
        <div className={css.tabRow}>
          <div className={css.tabs} role="tablist" aria-label={t('reviewPage.tabs')}>
            {TAB_ORDER.map(value => (
              <button key={value} type="button" role="tab" className={css.tab} aria-selected={tab === value} id={`forge-review-tab-${value}`}
                aria-controls="forge-review-panel" onClick={() => { onTab(value) }}>
                {tabLabel(value)}
              </button>
            ))}
          </div>
          {/* The button is its mark alone, so the tooltip and the accessible name say what it opens. */}
          <Tooltip label={statusLabel} side="bottom" align="end" portal delayMs={500} disabled={statusShown}>
            <button ref={statusToggle} type="button" className={css.statusToggle} aria-label={statusLabel} aria-expanded={statusShown}
              aria-controls={statusShown ? statusId : undefined} data-forge-review-status-toggle={docks ? 'docked' : 'floating'}
              onClick={toggleStatus} onPointerDownCapture={dismiss.onPointerDownCapture} onKeyDown={dismiss.onKeyDown}>
              <StatusMark snapshot={snapshot} />
            </button>
          </Tooltip>
        </div>
      </header>
      <div className={css.panelHost}>
        <div ref={room.attach} className={clsx(css.panel, tab !== 'summary' && css.panelFill)} role="tabpanel" id="forge-review-panel"
          aria-labelledby={`forge-review-tab-${tab}`} onScrollCapture={fold.scrolled}>
          {tab === 'summary' && (
            <Summary frame={frame} snapshot={snapshot} description={description} readActivity={readActivity} addComment={addComment}
              onOpenChanges={openChanges} onOpenCommit={onOpenCommit} now={now} actions={actions} status={docked} t={t} />
          )}
          <div className={css.changes} hidden={tab !== 'changes'}>{changes}</div>
          {tab === 'chat' && renderChat(frame)}
        </div>
        {!docks && floating && (
          <StatusRegion region={statusFloat} opener={statusToggle}>
            <div ref={statusFloat} id={statusId} className={css.statusFloat} role="group" aria-label={t('reviewPage.status')} tabIndex={-1}
              data-forge-review-status-float="" onPointerDownCapture={dismiss.onPointerDownCapture} onKeyDown={dismiss.onKeyDown}>
              {blocks}
            </div>
          </StatusRegion>
        )}
      </div>
    </div>
  )
}
