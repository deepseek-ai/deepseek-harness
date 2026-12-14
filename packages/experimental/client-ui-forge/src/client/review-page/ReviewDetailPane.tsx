/**
 * The review page's change request detail: its conversation, its summary, changes, and chat tabs, and the changes view
 * of one change request.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-store'
import type { FactoryComponentPropsOf, HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
import type { ForgeReviewThread } from '@deepseek-ai/dsh-experimental-forge/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ForgeExtensionState, ForgeReviewChangeRequest } from '../../types.ts'
import type { ChangeRequestActions } from '../ChangeRequestCard.tsx'
import type { ForgeLensDescription } from '../changes-service.ts'
import { ChangesView, type ChangesTabInjected, type ChangesViewTab } from '../ChangesTab.tsx'
import { useMinuteClock } from '../minute-clock.ts'
import { useHostStream, type StreamRead } from './host-stream.ts'
import { ReviewChat, useReviewConversation, type ReviewChatFace } from './ReviewChat.tsx'
import { ReviewDetail, type ReviewSummaryFace } from './ReviewDetail.tsx'
import type { QuoteCopy, ReviewSelection } from '../review.ts'
import type { HostStream, StreamSnapshot } from '../source.ts'
import type { ChangesPanelState } from '../status.ts'
import { changesTabOf, type ReviewTab } from './review-store.ts'
import type { ReviewChangesFace, ReviewPageProps } from './ReviewPage.tsx'

/** Quote copy of the review detail, which quotes into the change request's conversation. */
const CHAT_QUOTE_COPY: QuoteCopy = { add: 'reviewPage.addToChat', added: 'reviewPage.addedToChat', failed: 'reviewPage.addToChatFailed' }

/** Selector hooks over a fixed value, for the parts of the changes view the page does not offer. */
function fixedHook<T>(value: T): SnapshotSelectorHook<T> {
  return selector => selector(value)
}

const NO_LENSES = fixedHook<readonly ForgeLensDescription[]>([])
const NO_EXTENSIONS = fixedHook<StreamSnapshot<ForgeExtensionState | null>>({ state: null, disconnected: false })
/* v8 ignore next -- the detail's panel facts never report a disconnect, so the changes view never reconnects */
const NO_RECONNECT = (): void => {}
/* v8 ignore next -- the changes view renders plugin slots only for a target, and the review detail passes none */
const NO_SLOT = (): null => null

/** The changes view of one change request, kept while its URL stays shown. */
function ReviewChanges({ frame, visible, bindCommands, changes, queueId, useStore, actions, t }: {
  readonly frame: ForgeReviewChangeRequest
  readonly visible: boolean
  /** Receives the view's refresh, which the detail's header runs. */
  readonly bindCommands: ChangesViewTab['actions']['bindCommands']
  readonly changes: Omit<ChangesTabInjected, 'keyedHooks' | 'hooks' | 'reconnect' | 'changeActions'>
  readonly queueId?: string | undefined
  readonly useStore: ReviewPageProps['useStore']
  readonly actions: ReviewPageProps['actions']
  readonly t: ReviewPageProps['t']
}): ReactNode {
  const { url } = frame
  // Pending review comments live as long as this signal: until the page shows another change request or unmounts.
  const [lifetime, setLifetime] = useState<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    setLifetime(controller)
    return () => { controller.abort() }
  }, [url])
  const tab = useMemo((): ChangesViewTab | null => lifetime === null ? null : {
    id: changesTabOf(url), visible, navigation: { address: url, params: undefined, revision: 1 }, signal: lifetime.signal,
    actions: { bindCommands },
  }, [url, visible, lifetime, bindCommands])
  const source = useMemo(() => ({ kind: 'change' as const, url }), [url])
  const snapshot = useMemo((): { readonly state: ChangesPanelState; readonly disconnected: boolean } => ({
    state: { checkout: { state: 'none' }, repository: frame.ref.repository, local: null, changeRequests: [frame] }, disconnected: false,
  }), [frame])
  if (tab === null) return null
  const reviewQueueId = queueId === undefined ? undefined : `${queueId}:${changesTabOf(url)}`
  return (
    <ChangesView {...changes} tab={tab} source={source} target={null} toolbarRefresh={false} snapshot={snapshot} annotations={undefined}
      openFile={undefined} quoteCopy={CHAT_QUOTE_COPY} reviewQueueId={reviewQueueId}
      reconnect={NO_RECONNECT} useLenses={NO_LENSES} useExtensions={NO_EXTENSIONS} renderSlot={NO_SLOT}
      useStore={useStore} actions={actions} t={t} />
  )
}

/** The page store handles the detail's page occurrence reads. */
export type ReviewDetailPageFace = Pick<ReviewPageProps, 'useStore' | 'actions'>

/** Services the review detail Factory receives from the forge panel. */
export interface ForgeReviewDetailInjected extends ReviewSummaryFace {
  readonly hooks: {
    readonly locale: HostObservable<string>
    readonly pluginNavigation: HostObservable<boolean>
  }
  readonly openChangeRequest: (url: string, signal: AbortSignal) => HostStream<ForgeReviewChangeRequest>
  readonly subscribeReset: (listener: () => void) => () => void
  readonly actionsFor: (url: string, showChanges: () => void) => ChangeRequestActions
  readonly changes: ReviewChangesFace
  readonly chat: ReviewChatFace
  readonly quoteReview: (sessionId: SessionId, selection: ReviewSelection) => boolean
  readonly quoteThread: (sessionId: SessionId, thread: ForgeReviewThread, url: string, range: string | null) => boolean
  readonly openHostSettings: () => void
}

/** State the page keeps while showing one change request. */
interface ReviewDetailPageViewData {
  readonly url: string
  readonly read: StreamRead<ForgeReviewChangeRequest>
  readonly tab: ReviewTab
  readonly statusHidden: boolean
  readonly now: number
  readonly locale: string
  readonly cardActions: ChangeRequestActions
  readonly conversationId: SessionId | undefined
  readonly onConversation: (sessionId: SessionId | null) => void
  readonly unseenQuotes: number
  readonly coarsePointer: boolean
}

/** The page's occurrence input: the page keeps the shown state and its own store handles. */
export interface ForgeReviewDetailPageInput extends ReviewDetailPageViewData {
  /** The detail fills the review page beside the list column. */
  readonly placement: 'page'
  /** The page's list controls. */
  readonly navigation: {
    readonly listHidden: boolean
    readonly onToggleList: () => void
    readonly onBack: () => void
  }
  /** The page store handles for the detail's occurrence state. */
  readonly page: ReviewDetailPageFace
}

/** The resource tab's occurrence input. */
export interface ForgeReviewDetailTabInput {
  /** Web URL of the change request. */
  readonly url: string
  /** The detail fills a right-Sidebar resource tab. */
  readonly placement: 'tab'
  /** Whether the host shows the tab. */
  readonly visible: boolean
  /** Stable identity of this resource tab occurrence. */
  readonly tabId: string
}

/** Inputs of the detail Factory occurrences. */
export type ForgeReviewDetailInput = ForgeReviewDetailPageInput | ForgeReviewDetailTabInput

/** Complete props of the detail Factory component. */
export type ReviewDetailPaneProps = FactoryComponentPropsOf<'forge.review.detail'>

/** Services the detail view reads from its Factory injection. */
type ReviewDetailServices = Pick<ReviewDetailPaneProps,
  'changes' | 'chat' | 'quoteReview' | 'quoteThread' | 'readDescription' | 'readActivity' | 'addComment'
  | 'openHostSettings' | 't' | 'usePluginNavigation' | 'renderSlot' | 'SessionProvider'>

/**
 * Render one occurrence of the review detail Factory.
 * @param props - the occurrence input, injected services, store, and standard hooks.
 * @returns the detail.
 */
export function ReviewDetailPane(props: ReviewDetailPaneProps): ReactNode {
  if (props.placement === 'tab') return <ReviewTabDetail key={props.url} {...props} />
  const {
    url, read, tab, navigation, statusHidden, now, locale, cardActions, conversationId, onConversation, unseenQuotes, coarsePointer,
    page, renderSlot, SessionProvider,
  } = props
  return (
    <ReviewDetailView key={url} url={url} read={read} tab={tab} navigation={navigation} statusHidden={statusHidden}
      now={now} locale={locale} cardActions={cardActions} conversationId={conversationId} onConversation={onConversation}
      unseenQuotes={unseenQuotes} coarsePointer={coarsePointer} useStore={page.useStore} actions={page.actions}
      services={props} renderSlot={renderSlot} SessionProvider={SessionProvider} hostVisible queueId={undefined} />
  )
}

/** Build the resource tab's own occurrence state. */
function ReviewTabDetail(props: Extract<ReviewDetailPaneProps, { placement: 'tab' }>): ReactNode {
  const { url, visible, tabId, useStore, actions, useLocale, useMediaQuery, openChangeRequest, subscribeReset, actionsFor } = props
  const tab = useStore(state => state.tab)
  const statusHidden = useStore(state => state.statusHidden)
  const conversationId = useStore(state => state.conversations[url])
  const unseenQuotes = useStore(state => state.unseenQuotes[url] ?? 0)
  useEffect(() => { actions.select(url) }, [actions, url])
  const read = useHostStream(openChangeRequest, url, subscribeReset)
  const locale = useLocale(value => value)
  const coarsePointer = useMediaQuery('(pointer: coarse)')
  const now = useMinuteClock()
  const onConversation = useCallback((sessionId: SessionId | null): void => { actions.conversed(url, sessionId) }, [actions, url])
  const showChanges = useCallback((): void => { actions.tabbed('changes') }, [actions])
  const cardActions = useMemo(() => actionsFor(url, showChanges), [actionsFor, url, showChanges])
  return (
    <ReviewDetailView key={url} url={url} read={read} tab={tab} navigation={undefined} statusHidden={statusHidden}
      now={now} locale={locale} cardActions={cardActions} conversationId={conversationId} onConversation={onConversation}
      unseenQuotes={unseenQuotes} coarsePointer={coarsePointer} useStore={useStore} actions={actions} services={props}
      renderSlot={props.renderSlot} SessionProvider={props.SessionProvider} hostVisible={visible} queueId={tabId} />
  )
}

/** One occurrence's detail view, with the changes queue identity kept apart from its state identity. */
function ReviewDetailView({
  url, read, tab, navigation, statusHidden, now, locale, cardActions, conversationId, onConversation, unseenQuotes, coarsePointer,
  useStore, actions, services, renderSlot, SessionProvider, hostVisible, queueId,
}: ReviewDetailPageViewData & {
  readonly navigation: ForgeReviewDetailPageInput['navigation'] | undefined
  readonly useStore: ReviewPageProps['useStore']
  readonly actions: ReviewPageProps['actions']
  readonly services: ReviewDetailServices
  readonly renderSlot: ReviewDetailPaneProps['renderSlot']
  readonly SessionProvider: ReviewDetailPaneProps['SessionProvider']
  readonly hostVisible: boolean
  readonly queueId: string | undefined
}): ReactNode {
  const { changes, chat, quoteReview, quoteThread, readDescription, readActivity, addComment, t, usePluginNavigation } = services
  const hostSettings = usePluginNavigation(value => value)
  const conversation = useReviewConversation(read.frame, conversationId, onConversation, chat)
  const { start } = conversation
  const quoteChanges = useMemo(() => {
    const quote = async (insert: (sessionId: SessionId) => boolean): Promise<boolean> => {
      const retained = await start()
      if (retained === undefined || !insert(retained.sessionId)) return false
      actions.quoted(url)
      return true
    }
    return {
      ...changes,
      addReviewToInput: async (selection: ReviewSelection) => await quote(sessionId => quoteReview(sessionId, selection)),
      addThreadToInput: async (thread: ForgeReviewThread, threadUrl: string, range: string | null) =>
        await quote(sessionId => quoteThread(sessionId, thread, threadUrl, range)),
    }
  }, [changes, start, quoteReview, quoteThread, actions, url])
  const tabbed = useCallback((value: ReviewTab): void => { actions.tabbed(value) }, [actions])
  const openedCommit = useCallback((sha: string): void => { actions.openedCommit(url, sha) }, [actions, url])
  const toggledStatus = useCallback((): void => { actions.toggledStatus() }, [actions])
  // The header's refresh reads the status again and, through the command the changes view binds, the changes.
  const changesRefresh = useRef<(() => void) | undefined>(undefined)
  const bindChanges = useCallback<ChangesViewTab['actions']['bindCommands']>((commands) => {
    changesRefresh.current = commands.refresh
    return () => { changesRefresh.current = undefined }
  }, [])
  const detailActions = useMemo((): ChangeRequestActions => ({
    ...cardActions,
    retry: async () => {
      changesRefresh.current?.()
      await cardActions.retry()
    },
  }), [cardActions])
  const showChangesTab = useCallback((frame: ForgeReviewChangeRequest): ReactNode => (
    <ReviewChanges frame={frame} visible={tab === 'changes' && hostVisible} bindCommands={bindChanges} changes={quoteChanges}
      queueId={queueId} useStore={useStore} actions={actions} t={t} />
  ), [actions, bindChanges, hostVisible, quoteChanges, queueId, tab, useStore, t])
  const showChatTab = useCallback((frame: ForgeReviewChangeRequest): ReactNode => (
    <ReviewChat frame={frame} sessionId={conversationId} conversation={conversation} onConversation={onConversation} chat={chat}
      renderSlot={renderSlot} SessionProvider={SessionProvider} t={t} />
  ), [SessionProvider, chat, conversation, conversationId, onConversation, renderSlot, t])
  return (
    <ReviewDetail
      url={url}
      read={read}
      tab={tab}
      onTab={tabbed}
      onOpenCommit={openedCommit}
      navigation={navigation}
      statusHidden={statusHidden}
      onToggleStatus={toggledStatus}
      now={now}
      locale={locale}
      actions={detailActions}
      readDescription={readDescription}
      readActivity={readActivity}
      addComment={addComment}
      onAddHost={hostSettings ? services.openHostSettings : undefined}
      renderChanges={showChangesTab}
      renderChat={showChatTab}
      unseenQuotes={unseenQuotes}
      coarsePointer={coarsePointer}
      t={t}
    />
  )
}
