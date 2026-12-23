// @vitest-environment jsdom
import { contextMenuHook, responsiveHooks, themeHooks } from '@deepseek-ai/dsh-client-test-runtime'
import type { GlobalStandardProps, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createContext, useContext, type ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionListState, SessionSnapshot } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  allowAllAccess, bindSnapshotSelector, makeTranslate, RemoteError, sessionSnapshot as sessionFixture,
} from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { EnvironmentId, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import { EMPTY_CONVERSATION_SNAPSHOT } from '../src/client/contract/snapshot.ts'
import type { ConversationSnapshot } from '../src/client/contract/snapshot.ts'
import { createConversationStore } from '../src/client/stores.ts'
import { SessionInputShell } from '../src/client/input/facade.ts'
import { en, zh } from '../src/client/locales.ts'
import { ConversationContent } from '../src/client/skeleton/ConversationContent.tsx'
import { ConversationHeader } from '../src/client/skeleton/ConversationHeader.tsx'
import { ConversationMainPanel } from '../src/client/skeleton/ConversationMainPanel.tsx'
import { ConversationSession, ConversationSessionHeader } from '../src/client/skeleton/ConversationSession.tsx'
import { conversationPhase } from '../src/client/contract/snapshot.ts'
import { HeroShell } from '../src/client/skeleton/EmptyHero.tsx'
import './control-row-dom.ts'
import { InputBar } from '../src/client/skeleton/InputBar.tsx'
import type { InputBarProps } from '../src/client/skeleton/InputBar.tsx'
import type {
  ComposerBarOwnerProps, ConversationContentInputProps, ConversationContentProps,
  WorkspaceSelectedHandler, WorkspaceSessionAdopter,
  ConversationHeaderLineageOwnerProps, ConversationSessionHeaderSlotProps, ConversationSessionSlotProps, ConversationSlotProps,
  ConversationViewActionsOwnerProps, ConversationViewsProps, HeroFrameOwnerProps,
} from '../src/client/contract/slots.ts'
import type { ViewTab } from '../src/client/contract/views.ts'
import { createComposerFileIntake } from '../src/client/input/file-intake.ts'

// Every session-scope fixture carries the resource hook the resources plugin merges into GlobalStandardProps.
const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined })) as GlobalStandardProps['useResource']

const FactoryViewsTestContext = createContext<ConversationViewsProps | undefined>(undefined)

function StableConversationViews() {
  const props = useContext(FactoryViewsTestContext)
  if (props === undefined) throw new Error('Factory views test context is missing')
  return <>{props.renderSlot('conversation.session', {})}</>
}

// jsdom implements no Range geometry (Lexical's scroll-into-view measures the
// caret with one once the surface is genuinely contenteditable).
Range.prototype.getBoundingClientRect = () => ({
  top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}),
})


function fakeWiring() {
  const sink = vi.fn(() => Promise.resolve({ kind: 'success' as const }))
  const shell = new SessionInputShell({ actx: {} as Context, defaultSink: sink, commandAttachments: { serialize: () => Promise.resolve([]), release: () => {}, unsupportedNotice: (token: string) => `${token.trim()} attachments-unsupported` } })
  return { wiring: shell, sink, shell }
}

/** jsdom has no ResizeObserver; the root publishes its width and the composer
 * seat its height through one. Observed targets are recorded so a case can
 * fire the callback against a chosen element. */
const resizeObservers: { callback: ResizeObserverCallback; targets: Element[] }[] = []
class ResizeObserverStub {
  targets: Element[] = []
  constructor(callback: ResizeObserverCallback) {
    resizeObservers.push({ callback, targets: this.targets })
  }

  observe(target: Element): void { this.targets.push(target) }
  unobserve(): void {}
  disconnect(): void { this.targets.length = 0 }
}

/** Fires every recorded observer whose target list includes the element. */
function fireResize(el: Element, inlineSize = 0): void {
  const size = [{ inlineSize, blockSize: 0 }]
  const change: ResizeObserverEntry = {
    target: el, contentRect: new DOMRectReadOnly(0, 0, inlineSize, 0),
    borderBoxSize: size, contentBoxSize: size, devicePixelContentBoxSize: size,
  }
  for (const entry of resizeObservers) {
    if (entry.targets.includes(el)) entry.callback([change], undefined as never)
  }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resizeObservers.length = 0
})
beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
})

const t: ConversationContentProps['t'] = makeTranslate(zh, commonZh)

const sid = (id: string) => id as SessionId
const wid = (id: string) => id as WorkspaceId
const SID = sid('s1')

type SessionSlotProps = ConversationSessionSlotProps

const useChat: SessionSlotProps['useChat'] = () => { throw new Error('unused') }
const useTrajectory: SessionSlotProps['useTrajectory'] = () => { throw new Error('unused') }

function workspace(id = 'w1'): WorkspaceView {
  return {
    workspaceId: wid(id), defaultEnvironmentId: `env-${id}` as EnvironmentId, path: `/projects/${id}`, title: id, sessionIds: [],
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

const workspaceState = (items: readonly WorkspaceView[]): WorkspaceSnapshot => ({
  items, archivedSessionIds: [], pinnedSessionIds: [],
  deletingSessionIds: [], capabilities: { sessionDelete: false }, state: 'idle', phase: 'ready', error: null,
})

function sessionSnapshotOf(overrides: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return { ...sessionFixture(SID), ...overrides }
}

function mount(
  snapshot: SessionSnapshot,
  workspaceRows: WorkspaceView[] = [{ ...workspace('one'), sessionIds: [SID] }],
  retargetWorkspace = vi.fn<WorkspaceSelectedHandler>(async () => {}),
  options: {
    /** Explicit undefined exercises the shell before a Session is selected. */
    sessionId?: SessionId | undefined
    /** When true, mimic overlay:true chain siblings (hidden fallback + takeover). */
    overlayTakeover?: boolean
    /** The session list summary's `blank` flag — independent of the snapshot's. */
    summaryBlank?: boolean
    /** Drop the session's summary row entirely (a session the list has not caught up with). */
    omitSummaryRow?: boolean
    /** Classify the selected child as a subagent or side conversation instead of an ordinary fork. */
    summaryOrigin?: 'subagent' | 'side'
    /** Insert a first-level subagent between the root and selected child. */
    nestedSubagent?: boolean
    /** A composer block another plugin raised for this session. */
    composerBlock?: { reason: string }
    /** What a registered mark of the workspace control renders; absent while no mark is registered. */
    workspaceMark?: ReactNode
    /** Mutable view ledger used by registration-order regressions. */
    viewTabs?: ViewTab[]
    /** Persisted ids of unpinned View tabs. */
    unpinnedViews?: readonly string[]
    /** Whether the View actions list has registrations. */
    entryActions?: boolean
    /** Isolate header capability checks from the composer's required layout observers. */
    headerOnly?: boolean
    /** Render the content as an embedded occurrence instead of the main one. */
    embedded?: boolean
  } = {},
) {
  const sessionId = 'sessionId' in options ? options.sessionId : SID
  const root = sid('root')
  const parent = sid('parent')
  const rootRow = { id: root, displayTitle: 'Root', running: false, retainedBy: {}, blank: false, updatedAt: 1 }
  const parentRow = {
    id: parent, displayTitle: 'Parent', parentId: root, origin: 'subagent' as const,
    running: false, retainedBy: {}, blank: false, updatedAt: 2,
  }
  const childRow = {
    id: SID, displayTitle: 'Child', parentId: options.nestedSubagent === true ? parent : root,
    cwd: '/projects/one', running: false, retainedBy: { mainView: 1 }, blank: options.summaryBlank ?? false, updatedAt: 3,
    ...(options.summaryOrigin === undefined ? {} : { origin: options.summaryOrigin }),
  }
  const listed = options.omitSummaryRow !== true
  const sessions = createSnapshotStore<SessionListState>({
    ids: listed
      ? [root, ...options.nestedSubagent === true ? [parent] : [], SID]
      : [root],
    byId: {
      [root]: rootRow,
      ...listed && options.nestedSubagent === true && { [parent]: parentRow },
      ...listed && { [SID]: childRow },
    },
    phase: 'ready', projectionsBySession: {},
  })
  const workspaces = createSnapshotStore<WorkspaceSnapshot>(workspaceState(workspaceRows))
  const session = createSnapshotStore<SessionSnapshot>(snapshot)
  const useSession = bindSnapshotSelector(session)
  const conversation = createSnapshotStore<ConversationSnapshot>(EMPTY_CONVERSATION_SNAPSHOT)
  const useConversation = bindSnapshotSelector(conversation)
  const useSessionStatus = bindSnapshotSelector(
    createSnapshotStore<SessionStatusSnapshot>(new Map()),
  )
  const store = createConversationStore().create()
  store.actions.setDraft('ordinary draft')
  const { wiring, sink } = fakeWiring()
  wiring.setDraft(store.store.getSnapshot().draft)
  const useInput = bindSnapshotSelector(wiring.state)
  const inputActions = wiring.actions
  const stop = vi.fn()
  const open = vi.fn()
  const slotCalls: string[] = []
  const headerFactory = vi.fn<ConversationSessionHeaderSlotProps['renderFactorySlot']>(() => null)
  const lineageOwners: ConversationHeaderLineageOwnerProps[] = []
  const viewTabs = options.viewTabs ?? [
    { id: 'chat', label: 'Chat' },
    { id: 'trajectory', label: 'Trajectory' },
  ]
  const useConversationViews: SessionSlotProps['useConversationViews'] = selector => selector(viewTabs)
  /** Owner share handed to the two composer tool-row seats, per render. */
  const seatOwners: { key: string; owner: unknown }[] = []
  let pickerOwner: unknown
  const frameOwners: HeroFrameOwnerProps[] = []
  let actionsOwner: ConversationViewActionsOwnerProps | undefined
  const setPinned = vi.fn<(id: string, pinned: boolean) => void>()
  const renderSlot = ((key: string, owner: object, opts?: { only?: string; fallback?: ReactNode; children?: ReactNode }) => {
    slotCalls.push(key)
    if (key === 'conversation.input.model' || key === 'conversation.input.plan') {
      seatOwners.push({ key, owner })
    }
    if (key === 'conversation.hero.workspace') { pickerOwner = owner; return null }
    if (key === 'conversation.hero.frame') {
      // A hoc slot with no layers renders its content unchanged.
      frameOwners.push(owner as HeroFrameOwnerProps)
      return <div data-testid="hero-frame">{opts?.children}</div>
    }
    if (key === 'conversation.hero.headline') return <span data-testid="hero-headline">{opts?.children}</span>
    if (key === 'conversation.session.header.views.actions') {
      actionsOwner = owner as ConversationViewActionsOwnerProps
      return <button type="button" role="menuitem" onClick={actionsOwner.onDismiss}>Header view action</button>
    }
    if (key === 'conversation.session.header.lineage') {
      lineageOwners.push(owner as ConversationHeaderLineageOwnerProps)
      return opts?.fallback ?? null
    }
    if (key === 'conversation.header') {
      return <ConversationHeader {...runtimeProps} renderSlot={renderSlot as never} />
    }
    if (key === 'conversation.session.header') {
      return (
        <ConversationSessionHeader
          hideChrome={(owner as Pick<ConversationSessionHeaderSlotProps, 'hideChrome'>).hideChrome}
          sessionId={SID}
          SessionProvider={({ children }) => children}
          useSession={useSession}
          useConversation={useConversation}
          useConversationViews={useConversationViews}
          useEntryPins={selector => selector(options.unpinnedViews ?? [])}
          useEntryActions={selector => selector(options.entryActions ?? false)}
          setPinned={setPinned}
          useChat={useChat}
          useTrajectory={useTrajectory}
          useSessions={props.useSessions}
          usePanelInfo={props.usePanelInfo}
          useContextMenu={contextMenuHook()} {...responsiveHooks()} {...themeHooks()} useResource={useResource}
          useSessionStatus={useSessionStatus}
          useSessionRetainInfo={() => undefined}
          useWorkspaces={props.useWorkspaces}
          {...allowAllAccess}
          useProjection={(() => undefined)}
          useInput={useInput}
          inputActions={inputActions}
          useStore={bindSnapshotSelector(store)}
          actions={store.actions}
          renderSlot={renderSlot as never}
          renderFactorySlot={headerFactory}
          open={open}
          selectView={(view) => { store.actions.setView(view) }}
          t={t}
        />
      )
    }
    if (key === 'conversation.session') {
      return (
        <ConversationSession
          sessionId={SID}
          SessionProvider={({ children }) => children}
          useSession={useSession}
          useConversation={useConversation}
          useConversationViews={useConversationViews}
          useInspectCall={selector => selector(undefined)}
          useInspectRequest={selector => selector(undefined)}
          useChat={useChat}
          useTrajectory={useTrajectory}
          useSessions={props.useSessions}
          usePanelInfo={props.usePanelInfo}
          useContextMenu={contextMenuHook()} {...responsiveHooks()} {...themeHooks()} useResource={useResource}
          useSessionStatus={useSessionStatus}
          useSessionRetainInfo={() => undefined}
          useWorkspaces={props.useWorkspaces}
          {...allowAllAccess}
          useProjection={(() => undefined)}
          useInput={useInput}
          inputActions={inputActions}
          useStore={bindSnapshotSelector(store)}
          actions={store.actions}
          renderSlot={renderSlot as never}
          bindDraftPersistence={write => wiring.bindDraftPersistence(write)}
          openView={(view, focus) => { store.actions.openView(view, focus) }}
        />
      )
    }
    if (key === 'conversation.composer.bar') {
      // The real entry, mounted the way the outlet composes it: standard kit
      // (shared with the root's props below) + this entry's inject + owner.
      const bar = owner as ComposerBarOwnerProps
      return (
        <InputBar
          sessionId={SID}
          SessionProvider={({ children }) => children}
          useContextMenu={contextMenuHook()} {...responsiveHooks()} {...themeHooks()} useResource={useResource}
          useSession={useSession}
          useConversation={useConversation}
          useSessions={props.useSessions}
          usePanelInfo={props.usePanelInfo}
          useSessionStatus={useSessionStatus}
          useSessionRetainInfo={() => undefined}
          useWorkspaces={props.useWorkspaces}
          {...allowAllAccess}
          useProjection={(() => undefined)}
          useInput={useInput}
          inputActions={inputActions}
          keyboard={wiring}
          addFiles={() => null}
          useFileUploads={bindSnapshotSelector(createSnapshotStore({}))}
          retryFileUpload={undefined}
          registerFileIntake={createComposerFileIntake()}
          removeAttachment={() => {}}
          resolveDraftAttachments={() => []}
          toggleCommandMenu={vi.fn()}
          useBusyEnter={bindSnapshotSelector(createSnapshotStore<'queue' | 'steer'>('queue'))}
          retry={undefined}
          resumeQueue={undefined}
          useStopShortcut={bindSnapshotSelector(createSnapshotStore<readonly string[]>([]))}
          useNotices={bindSnapshotSelector(wiring.notices)}
          useLexicon={bindSnapshotSelector(wiring.lexicon)}
          useMenuLauncher={bindSnapshotSelector(createSnapshotStore<string | null>(null))}
          stop={stop}
          t={t}
          renderSlotChain={(_key, _owner, options) => options?.fallback}
          renderSlot={((key: string, seatOwner: object) => {
            // The bar's own seats: recorded so a case can assert what share
            // each tool-row control received.
            seatOwners.push({ key, owner: seatOwner })
            return null
          }) as InputBarProps['renderSlot']}
          {...bar}
        />
      )
    }
    // The mark list sits inside a button, so its outlet is an inline element.
    if (key === 'conversation.hero.workspace.mark') return <span data-testid={`view-${key}`}>{options.workspaceMark}</span>
    return <div data-testid={`view-${opts?.only ?? key}`} />
  }) as ConversationContentProps['renderSlot']
  const renderSlotChain = ((_key, _owner, opts) => (
    options.overlayTakeover === true
      ? (
        <>
          <div data-chain-overlay-fallback="conversation.composer" style={{ display: 'none' }}>
            {opts?.fallback ?? null}
          </div>
          <div data-testid="composer-takeover">TAKEOVER</div>
        </>
      )
      : (opts?.fallback ?? null)
  )) as ConversationContentProps['renderSlotChain']
  const SessionProvider: ConversationContentProps['SessionProvider'] = ({ children }) => children
  const moveDraft = vi.fn<WorkspaceSessionAdopter>()
  const renderFactorySlot = ((_name: string, input: ConversationContentInputProps, factoryOptions?: {
    slots?: Record<string, (props: never) => ReactNode>
  }) => {
    if (options.headerOnly) return null
    const common: ConversationViewsProps = {
      sessionId: SID,
      SessionProvider,
      useSession,
      useConversation,
      useChat,
      useTrajectory,
      useSessions: bindSnapshotSelector(sessions),
      usePanelInfo: selector => selector({ activePanelId: null }),
      useContextMenu: contextMenuHook(),
      ...responsiveHooks(), ...themeHooks(),
      useResource,
      useSessionStatus,
      useSessionRetainInfo: () => undefined,
      useWorkspaces: bindSnapshotSelector(workspaces),
      ...allowAllAccess,
      useProjection: (() => undefined),
      useComposerBlock: select => select(options.composerBlock),
      useWorkspaceMark: select => select('workspaceMark' in options),
      useInput,
      inputActions,
      renderSlot,
      renderSlotChain,
      renderFactorySlot,
      moveDraft,
      t,
    }
    const useFactorySlot = ((name: string, fallback: (props: never) => ReactNode) => (
      name === 'views' ? StableConversationViews : factoryOptions?.slots?.[name] ?? fallback
    )) as ConversationContentProps['useFactorySlot']
    return (
      <FactoryViewsTestContext.Provider value={common}>
        <ConversationContent
          {...({ ...common, ...runtimeProps, ...input, ...options.embedded === true && { variant: 'embedded' as const }, useFactorySlot })}
        />
      </FactoryViewsTestContext.Provider>
    )
  }) as ConversationSlotProps['renderFactorySlot']
  const runtimeProps: PropsRuntime<'main.conversation'> & Pick<ConversationSlotProps, 'SessionProvider'> = {
    usePanelInfo: selector => selector({ activePanelId: null }),
    sessionId,
    SessionProvider,
    openWorkspace: retargetWorkspace,
    useSession: sessionId === undefined ? () => undefined : useSession,
    useConversation: sessionId === undefined ? () => undefined : useConversation,
    useSessions: bindSnapshotSelector(sessions),
    useSessionStatus,
    useSessionRetainInfo: () => undefined,
    useContextMenu: contextMenuHook(),
    ...responsiveHooks(), ...themeHooks(),
    useResource,
    useWorkspaces: bindSnapshotSelector(workspaces),
    ...allowAllAccess,
    useProjection: (() => undefined),
    useInput,
    inputActions,
  }
  const props: ConversationSlotProps = { ...runtimeProps, renderSlot, renderFactorySlot }
  const view = render(<ConversationMainPanel {...props} />)
  return {
    view, store, wiring, sink, retargetWorkspace, moveDraft, session, conversation, slotCalls, headerFactory, lineageOwners, seatOwners,
    open,
    pickerOwner: () => pickerOwner,
    frameOwner: () => frameOwners.at(-1),
    setPinned,
    actionsOwner: () => {
      if (actionsOwner === undefined) throw new Error('View actions not rendered')
      return actionsOwner
    },
    rerender: () => { view.rerender(<ConversationMainPanel {...props} />) },
  }
}

describe('Hero chrome', () => {
  it('renders the English preview badge through the hero locale seat', () => {
    const renderSlot = vi.fn<(key: string, owner: object, opts?: { fallback?: ReactNode }) => ReactNode>(() => null)
    const view = render(<HeroShell t={makeTranslate(en, commonEn)} renderSlot={renderSlot as never} />)
    expect(view.getByText('Into the Unknown')).toBeTruthy()
    expect(view.getByText('Preview')).toBeTruthy()
    expect(renderSlot).toHaveBeenCalledOnce()
    expect(renderSlot.mock.calls[0]?.[0]).toBe('conversation.hero.brand.mark')
    // The occupant receives only the requested edge; it styles its own mark.
    expect(renderSlot.mock.calls[0]?.[1]).toEqual({ size: 34 })
    expect(renderSlot.mock.calls[0]?.[2]?.fallback).toBeTruthy()
  })

  it('shows an owner headline instead of the default headline and preview badge', () => {
    const view = render(<HeroShell t={makeTranslate(en, commonEn)} renderSlot={(() => null) as never} headline="Review demo #42" />)
    expect(view.getByText('Review demo #42')).toBeTruthy()
    expect(view.queryByText('Into the Unknown')).toBeNull()
    expect(view.queryByText('Preview')).toBeNull()
  })

  it('keeps the preview badge beside what a headline layer renders in place of the default headline', () => {
    const renderSlot = (key: string) => key === 'conversation.hero.headline' ? <span>Good morning</span> : null
    const view = render(<HeroShell t={makeTranslate(en, commonEn)} renderSlot={renderSlot as never} standalone />)
    expect(view.queryByText('Into the Unknown')).toBeNull()
    expect(view.getByText('Preview').parentElement).toBe(view.getByText('Good morning').parentElement)
  })

  it('keeps an owner headline out of the headline slot', () => {
    const renderSlot = vi.fn<(key: string) => ReactNode>(() => null)
    const view = render(
      <HeroShell t={makeTranslate(en, commonEn)} renderSlot={renderSlot as never} headline="Review demo #42" standalone />,
    )
    expect(view.getByText('Review demo #42')).toBeTruthy()
    expect(renderSlot.mock.calls.map(([key]) => key)).not.toContain('conversation.hero.headline')
  })
})

describe('ConversationRoot resident composer', () => {
  it('keeps global header navigation without selecting a Session', () => {
    const b = mount(sessionSnapshotOf(), [], undefined, { sessionId: undefined })
    expect(b.view.container.querySelector('header')).not.toBeNull()
    expect(b.view.getByTestId('view-conversation.header.leading')).toBeTruthy()
    expect(b.slotCalls).not.toContain('conversation.session.header')
    expect(b.view.queryByRole('tablist')).toBeNull()
    expect(b.view.queryByTestId('view-conversation.session.header.corner')).toBeNull()
  })

  it('does not redispatch composer child slots for an unrelated Session publication', () => {
    const b = mount(sessionSnapshotOf())
    const childKeys = new Set([
      'conversation.input.overlay',
      'conversation.input.left',
      'conversation.input.right',
      'conversation.composer.dock',
    ])
    const dispatchCount = () => b.slotCalls.filter(key => childKeys.has(key)).length
    const before = dispatchCount()

    act(() => {
      const current = b.session.getSnapshot()
      b.session.set({ ...current, hasMore: !current.hasMore })
    })

    expect(dispatchCount()).toBe(before)
  })

  it('renders the composer inert with the blocker\u2019s own reason', () => {
    const b = mount(sessionSnapshotOf(), undefined, undefined, {
      composerBlock: { reason: 'select a model first' },
    })
    const box = b.view.getByRole('textbox')
    // One disabled composer with the blocker's placeholder, never a second
    // tree: the DOM survives the block being raised and cleared.
    expect(box.getAttribute('aria-disabled')).toBe('true')
    expect(box.getAttribute('data-placeholder')).toBe('select a model first')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(b.sink).not.toHaveBeenCalled()

    // The model seat stays live. Locking it too would leave the composer
    // asking for the one thing it prevents — every block this contract has is
    // cleared by choosing a model.
    const seat = (key: string) => b.seatOwners.filter(call => call.key === key).at(-1)?.owner
    expect(seat('conversation.input.model')).toEqual({ locked: false })
    expect(seat('conversation.input.plan')).toEqual({ locked: true })
  })

  it('lets the no-workspace posture win over a block', () => {
    // Picking a workspace is the earlier prerequisite; naming a model first
    // would send the user somewhere they cannot act yet.
    const b = mount(sessionSnapshotOf({ blank: true }), [], undefined, {
      summaryBlank: true,
      composerBlock: { reason: 'select a model first' },
    })
    const box = b.view.getByRole('textbox')
    expect(box.getAttribute('aria-disabled')).not.toBe('true')
    expect(box.getAttribute('contenteditable')).not.toBe('true')
    expect(box.getAttribute('aria-haspopup')).toBe('menu')
    expect(box.getAttribute('data-placeholder')).not.toBe('select a model first')
    const modelSeat = b.seatOwners.filter(call => call.key === 'conversation.input.model').at(-1)?.owner
    expect(modelSeat).toEqual({ locked: true })
  })

  it('keeps composer text in the machine, mirrors to the Conversation store, and submits through the sink', () => {
    const b = mount(sessionSnapshotOf())
    const box = b.view.getByRole('textbox')
    expect(b.wiring.snapshot.draft).toBe('ordinary draft')
    act(() => { b.wiring.setDraft('ordinary revised') })
    expect(b.store.store.getSnapshot().draft).toEqual({ text: 'ordinary revised', references: [] })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(b.sink).toHaveBeenCalledWith('ordinary revised', [], 'queue', expect.any(AbortSignal), expect.any(Function))
    // The current crumb is plain text (a drag surface on darwin), not a button.
    expect(b.view.queryByRole('button', { name: 'Child' })).toBeNull()
    expect(b.view.getByText('Child').tagName).toBe('SPAN')
    expect(b.view.queryByText('Root')).toBeNull()
  })

  it('shows hierarchy only for subagents and opens their ordinary owner', () => {
    const b = mount(sessionSnapshotOf(), undefined, undefined, { summaryOrigin: 'subagent' })
    const root = b.view.getByRole('button', { name: 'Root' })
    expect(b.view.queryByRole('button', { name: 'Child' })).toBeNull()
    expect(b.view.getByText('Child').tagName).toBe('SPAN')
    fireEvent.click(root)
    expect(b.open).toHaveBeenCalledWith(sid('root'))
  })

  it('leads a side conversation back to its source without the subagent lineage', () => {
    const b = mount(sessionSnapshotOf(), undefined, undefined, { summaryOrigin: 'side' })
    fireEvent.click(b.view.getByRole('button', { name: 'Root' }))
    expect(b.open).toHaveBeenCalledWith(sid('root'))
    expect(b.view.getByText('Child').tagName).toBe('SPAN')
    expect(b.lineageOwners.map(owner => owner.lineageSessionId)).toEqual([SID])
  })

  it('keeps intermediate subagent breadcrumbs navigable and the current crumb read-only', () => {
    const b = mount(sessionSnapshotOf(), undefined, undefined, {
      summaryOrigin: 'subagent',
      nestedSubagent: true,
    })
    expect(b.view.getByRole('button', { name: 'Root' })).toBeTruthy()
    fireEvent.click(b.view.getByRole('button', { name: 'Parent' }))
    expect(b.open).toHaveBeenCalledWith(sid('parent'))
    expect(b.view.queryByRole('button', { name: 'Child' })).toBeNull()
    expect(b.view.getByText('Child').tagName).toBe('SPAN')
    expect(b.lineageOwners.slice(-2).map(owner => owner.lineageSessionId)).toEqual([
      sid('parent'),
      SID,
    ])
    expect(b.lineageOwners.at(-2)?.openTitle).toEqual(expect.any(Function))
    expect(b.lineageOwners.at(-1)?.openTitle).toBeUndefined()
  })

  it('active phase: fixed header outside the scrollport; sticky composer seat inside it', () => {
    const b = mount(sessionSnapshotOf())
    const host = b.view.container.querySelector('[data-conversation-scroll]')
    const seat = b.view.container.querySelector('[data-composer-seat]')
    const header = b.view.container.querySelector('header')
    const textarea = b.view.container.querySelector<HTMLDivElement>('[data-composer-input]')
    expect(host).not.toBeNull()
    expect(seat).not.toBeNull()
    expect(header).not.toBeNull()
    // Header is column chrome above the scrollport; the seat sticks inside it.
    expect(host?.contains(header)).toBe(false)
    expect(host?.contains(seat)).toBe(true)
    expect(seat?.contains(textarea)).toBe(true)
    expect(b.slotCalls).toContain('conversation.session.header.lineage')
    expect(b.slotCalls).toContain('conversation.header.leading')
    expect(b.slotCalls).toContain('conversation.session.header.actions')
    expect(b.slotCalls).toContain('conversation.session.header.utilities')
    expect(b.slotCalls).toContain('conversation.session.header.corner')
    expect(b.headerFactory).toHaveBeenCalledWith('contextMenu.button', expect.objectContaining({
      target: { kind: 'sessionHeader', value: { sessionId: SID } }, label: zh['header.more'], size: 'sm',
    }))
  })

  it('sticky composer seat wraps the whole overlay chain, not only the fallback stack', () => {
    const b = mount(sessionSnapshotOf(), undefined, undefined, { overlayTakeover: true })
    const seat = b.view.container.querySelector('[data-composer-seat]')
    const takeover = b.view.getByTestId('composer-takeover')
    const fallback = b.view.container.querySelector('[data-chain-overlay-fallback="conversation.composer"]')
    expect(seat?.contains(takeover)).toBe(true)
    expect(seat?.contains(fallback)).toBe(true)
  })

  it('hero phase: keeps sidebar controls accessible while hiding conversation chrome', () => {
    const b = mount(
      sessionSnapshotOf({ blank: true }),
      [
        { ...workspace('one'), sessionIds: [SID] },
        { ...workspace('second'), title: 'Selected Folder' },
      ],
    )
    // Hero chrome is present and the selected View slot remains absent.
    const host = b.view.container.querySelector('[data-conversation-scroll]')
    const header = b.view.container.querySelector('header')
    expect(host).not.toBeNull()
    expect(header?.getAttribute('aria-hidden')).not.toBe('true')
    expect(b.view.getByTestId('view-conversation.session.header.corner')).toBeTruthy()
    expect(b.view.queryByRole('tablist')).toBeNull()
    expect(b.slotCalls).not.toContain('conversation.session.header.utilities')
    expect(b.headerFactory).not.toHaveBeenCalled()
    expect(b.slotCalls).not.toContain('conversation.session.header.actions')
    expect(b.view.getByText('探索未至之境')).toBeTruthy()
    expect(b.view.getByText('预览版')).toBeTruthy()
    expect(b.view.queryByTestId('view-chat')).toBeNull()
    // The same machine-backed textarea is live in the hero, and the
    // persistence mirror stays bound (ConversationSession mounts chrome-hidden
    // for blank sessions): hero typing reaches the Conversation store.
    const box = b.view.getByRole('textbox')
    expect(host?.contains(box)).toBe(true)
    act(() => { b.wiring.setDraft('draft in hero') })
    expect(b.store.store.getSnapshot().draft).toEqual({ text: 'draft in hero', references: [] })
    // Picker: open through the chip; a pick switches to the other
    // workspace's blank session (draft carry is apply-layer wiring).
    fireEvent.click(b.view.getByRole('button', { name: '选择工作区' }))
    const owner = b.pickerOwner() as { open: boolean; onPick(id: WorkspaceId): void }
    expect(owner.open).toBe(true)
    act(() => { owner.onPick(wid('second')) })
    expect(b.retargetWorkspace).toHaveBeenCalledWith(wid('second'), b.moveDraft)
    expect(b.view.getByText('Selected Folder')).toBeTruthy()
  })

  it('keeps a rejected first prompt engaging instead of returning to the Hero', () => {
    const failed = sessionSnapshotOf({
      blank: true,
      promptAttempted: true,
      awaitingFirstTurn: true,
      promptError: {
        op: 'send',
        error: new RemoteError('session/agent-busy', 'busy', { reason: 'busy' }),
      },
    })

    expect(conversationPhase(failed, EMPTY_CONVERSATION_SNAPSHOT)).toBe('engaging')
    const b = mount(failed, undefined, undefined, { summaryBlank: true })
    expect(b.view.container.querySelector('[data-phase]')?.getAttribute('data-phase')).toBe('active')
    expect(b.view.queryByText('探索未至之境')).toBeNull()
  })

  it('settling phase: a summary that does not prove the session blank hides the composer while it opens', () => {
    const b = mount(sessionSnapshotOf({ blank: true, openState: 'loading' }))
    const root = b.view.container.querySelector('[data-phase]')
    expect(root?.getAttribute('data-phase')).toBe('settling')
    expect(b.view.queryByTestId('hero-headline')).toBeNull()
  })

  it('settling phase: a session the list has no row for settles conservatively', () => {
    const b = mount(
      sessionSnapshotOf({ blank: true, openState: 'loading' }),
      undefined,
      undefined,
      { omitSummaryRow: true },
    )
    const root = b.view.container.querySelector('[data-phase]')
    expect(root?.getAttribute('data-phase')).toBe('settling')
  })

  it('startup auto-selection: a summary-proven blank session opens straight into the hero', () => {
    const b = mount(
      sessionSnapshotOf({ blank: true, openState: 'loading' }),
      undefined,
      undefined,
      { summaryBlank: true },
    )
    // The summary already proves the outcome, so the settling hide would only
    // blank the column for the history round-trip.
    const root = b.view.container.querySelector('[data-phase]')
    expect(root?.getAttribute('data-phase')).toBe('hero')
    expect(b.view.getByText('探索未至之境')).toBeTruthy()
    expect(b.view.getByRole('textbox')).toBeTruthy()
  })

  it('same textarea DOM node survives the hero → active flip into the sticky scrollport', () => {
    const b = mount(sessionSnapshotOf({ blank: true }))
    const frame = b.view.getByTestId('hero-frame')
    expect(b.frameOwner()).toEqual({ hero: true })
    const before = b.view.getByRole('textbox')
    act(() => { b.wiring.setDraft('kept across flip') })
    // First message landed: content exists, phase leaves blank. Composer
    // already sat in the resident scrollport during hero, so the textarea
    // node and InputHub draft both survive.
    b.session.set(sessionSnapshotOf({ blank: false }))
    b.rerender()
    const after = b.view.getByRole('textbox')
    expect(after).toBe(before)
    expect(b.wiring.snapshot.draft).toBe('kept across flip')
    expect(b.store.store.getSnapshot().draft).toEqual({ text: 'kept across flip', references: [] })
    expect(b.view.container.querySelector('[data-conversation-scroll]')?.contains(after)).toBe(true)
    expect(b.view.queryByTestId('hero-headline')).toBeNull()
    // The frame wraps the scroll body in every phase, so leaving the home does not remount it.
    expect(b.view.getByTestId('hero-frame')).toBe(frame)
    expect(frame.contains(after)).toBe(true)
    expect(b.frameOwner()).toEqual({ hero: false })
    expect(b.view.getByTestId('view-chat')).toBeTruthy()
  })

  it('wraps the scroll body in the hero frame', () => {
    const b = mount(sessionSnapshotOf({ blank: true }))
    const scroll = b.view.container.querySelector('[data-conversation-scroll]')
    expect(scroll?.parentElement).toBe(b.view.getByTestId('hero-frame'))
  })

  it('passes the main home headline text to headline layers and keeps the preview badge beside them', () => {
    const b = mount(sessionSnapshotOf({ blank: true }))
    const headline = b.view.getByTestId('hero-headline')
    expect(headline.textContent).toBe('探索未至之境')
    expect(b.view.getByText('预览版').parentElement).toBe(headline.parentElement)
  })

  it('keeps an embedded home headline out of the headline slot', () => {
    const b = mount(sessionSnapshotOf({ blank: true }), undefined, undefined, { embedded: true })
    expect(b.view.getByText('探索未至之境')).toBeTruthy()
    expect(b.view.queryByTestId('hero-headline')).toBeNull()
    expect(b.slotCalls).not.toContain('conversation.hero.headline')
  })

  it('keeps the Chat fallback selected by id when a view is inserted before it', () => {
    const viewTabs: ViewTab[] = [
      { id: 'chat', label: 'Chat' },
      { id: 'trajectory', label: 'Trajectory' },
    ]
    const b = mount(sessionSnapshotOf(), undefined, undefined, { viewTabs })
    // A removed dynamic view leaves its persisted id behind. The visible
    // fallback is Chat and must stay Chat when another lower-order view lands.
    act(() => { b.store.actions.setView('removed-view') })
    expect(b.view.getByTestId('view-chat')).toBeTruthy()

    viewTabs.unshift({ id: 'new-view', label: 'New view' })
    b.rerender()

    expect(b.view.getByTestId('view-chat')).toBeTruthy()
    expect(b.view.queryByTestId('view-new-view')).toBeNull()
    expect(b.view.getByRole('tab', { name: 'Chat' }).getAttribute('aria-selected')).toBe('true')
    expect(b.view.getByRole('tab', { name: 'New view' }).getAttribute('aria-selected')).toBe('false')
    // The browser drag lane anchors its header tab-strip probe on this marker.
    expect(b.view.getByRole('tablist').hasAttribute('data-conversation-tabs')).toBe(true)
  })

  it('keeps Chat outside at the narrowest width even when it registers after other Views', () => {
    const viewTabs = ['trajectory', 'timeline', 'chat', 'notes'].map(id => ({ id, label: id }))
    const b = mount(sessionSnapshotOf(), undefined, undefined, { viewTabs, entryActions: true })
    act(() => { fireResize(b.view.getByRole('tablist').parentElement!, 180) })
    expect(within(b.view.getByRole('tablist')).getAllByRole('tab').map(tab => tab.textContent)).toEqual(['chat'])
    fireEvent.click(b.view.getByRole('button', { name: zh['session.moreViews'] }))
    expect(b.actionsOwner().entries.map(entry => entry.id)).toEqual(['trajectory', 'timeline', 'notes'])
    act(() => { b.actionsOwner().onOpen('trajectory') })
    expect(b.view.getByRole('tab', { name: 'chat' })).toBeTruthy()
    expect(b.view.queryByRole('tab', { name: 'trajectory' })).toBeNull()
    expect(b.actionsOwner().entries.find(entry => entry.id === 'trajectory')?.active).toBe(true)
  })

  it('keeps every preferred View outside when ResizeObserver is unavailable', () => {
    vi.stubGlobal('ResizeObserver', undefined)
    const viewTabs = ['chat', 'trajectory', 'timeline'].map(id => ({ id, label: id }))
    const b = mount(sessionSnapshotOf(), undefined, undefined, { viewTabs, entryActions: true, headerOnly: true })
    expect(within(b.view.getByRole('tablist')).getAllByRole('tab').map(tab => tab.textContent)).toEqual(['chat', 'trajectory', 'timeline'])
    fireEvent.click(b.view.getByRole('button', { name: zh['session.moreViews'] }))
    expect(b.actionsOwner().entries).toEqual([])
  })

  it('keeps an unpinned View selected without exposing its tab', () => {
    const viewTabs: ViewTab[] = [
      { id: 'chat', label: 'Chat' },
      { id: 'trajectory', label: 'Trajectory' },
      { id: 'timeline', label: 'Timeline' },
    ]
    const b = mount(sessionSnapshotOf(), undefined, undefined, { viewTabs, unpinnedViews: ['chat', 'trajectory', 'removed-view'] })
    act(() => { b.store.actions.setView('trajectory') })
    const tabs = (): HTMLElement[] => within(b.view.getByRole('tablist')).getAllByRole('tab')
    expect(tabs().map(tab => [tab.textContent, tab.getAttribute('aria-selected')])).toEqual([
      ['Chat', 'false'], ['Timeline', 'false'],
    ])
    expect(b.view.getByTestId('view-trajectory')).toBeTruthy()
    act(() => { b.store.actions.setView('chat') })
    expect(tabs().map(tab => tab.textContent)).toEqual(['Chat', 'Timeline'])
  })

  it('keeps the tab row and More after the tabs while every other View is unpinned', () => {
    const b = mount(sessionSnapshotOf(), undefined, undefined, { unpinnedViews: ['trajectory'], entryActions: true })
    const tablist = b.view.getByRole('tablist')
    expect(within(tablist).getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Chat'])
    const more = b.view.getByRole('button', { name: zh['session.moreViews'] })
    expect(tablist.nextElementSibling?.contains(more)).toBe(true)
    expect(more.getAttribute('aria-haspopup')).toBe('menu')
    expect(b.view.queryByRole('menu')).toBeNull()
  })

  it('offers a View tab tooltip only when the label is expected to overflow', () => {
    const b = mount(sessionSnapshotOf(), undefined, undefined, {
      viewTabs: [
        { id: 'chat', label: 'Chat' },
        { id: 'short', label: '轨迹' },
        { id: 'long-cjk', label: '很长的视图名称' },
        { id: 'long-latin', label: 'A very long view name' },
      ],
      headerOnly: true,
    })
    const tooltipFor = (label: string): string | null => {
      const span = within(b.view.getByRole('tab', { name: label })).getByText(label)
      fireEvent.pointerEnter(span)
      const tooltip = screen.queryByRole('tooltip', { hidden: true })?.textContent ?? null
      fireEvent.pointerLeave(span)
      return tooltip
    }
    expect(tooltipFor('Chat')).toBeNull()
    expect(tooltipFor('轨迹')).toBeNull()
    expect(tooltipFor('很长的视图名称')).toBe('很长的视图名称')
    expect(tooltipFor('A very long view name')).toBe('A very long view name')
  })

  it('reuses the width budget on View roster and selection changes without a window resize listener', () => {
    const readWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
    const viewTabs: ViewTab[] = [
      { id: 'chat', label: 'Chat' },
      { id: 'trajectory', label: 'Trajectory' },
      { id: 'timeline', label: 'Timeline' },
      { id: 'inspector', label: 'Inspector' },
    ]
    const b = mount(sessionSnapshotOf(), undefined, undefined, { viewTabs, entryActions: true })
    const external = () => within(b.view.getByRole('tablist')).getAllByRole('tab').map(tab => tab.textContent)
    const row = b.view.getByRole('tablist').parentElement!
    // Every preferred View stays outside until the first delivery; the budget never reads layout.
    expect(external()).toEqual(['Chat', 'Trajectory', 'Timeline', 'Inspector'])
    act(() => { fireResize(row, 480) })
    expect(external()).toEqual(['Chat', 'Trajectory', 'Timeline'])
    fireEvent.click(b.view.getByRole('button', { name: zh['session.moreViews'] }))
    expect(b.actionsOwner().entries.map(entry => entry.id)).toEqual(['inspector'])
    act(() => { b.actionsOwner().onOpen('inspector') })
    expect(external()).toEqual(['Chat', 'Trajectory', 'Timeline'])
    expect(b.actionsOwner().entries.find(entry => entry.id === 'inspector')?.active).toBe(true)
    expect(b.view.getByRole('button', { name: zh['session.moreViews'] })).toBeTruthy()
    fireEvent(window, new Event('resize'))
    act(() => { b.store.actions.setView('timeline') })
    expect(external()).toEqual(['Chat', 'Trajectory', 'Timeline'])
    viewTabs.splice(1, 1)
    act(() => { b.store.actions.setView('chat') })
    expect(external()).toEqual(['Chat', 'Timeline', 'Inspector'])
    expect(readWidth.mock.contexts).not.toContain(row)
    expect(b.actionsOwner().entries).toEqual([])
    expect(b.setPinned).not.toHaveBeenCalled()
  })

  it('folds and restores Views on container resize without changing selection, and disconnects on unmount', () => {
    const liveWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
    const viewTabs = ['chat', 'trajectory', 'timeline', 'inspector', 'notes'].map(id => ({ id, label: id }))
    const b = mount(sessionSnapshotOf(), undefined, undefined, { viewTabs, entryActions: true })
    const row = b.view.getByRole('tablist').parentElement!
    const external = () => within(b.view.getByRole('tablist')).getAllByRole('tab').map(tab => tab.textContent)
    expect(external()).toEqual(viewTabs.map(tab => tab.label))
    act(() => { b.store.actions.setView('notes') })
    liveWidth.mockClear()
    // 287.6px rounds to 288px (two Views); do not re-read a changed DOM during delivery.
    act(() => { fireResize(row, 287.6) })
    expect(external()).toEqual(['chat', 'trajectory'])
    fireEvent.click(b.view.getByRole('button', { name: zh['session.moreViews'] }))
    expect(b.actionsOwner().entries.map(entry => entry.id)).toEqual(['timeline', 'inspector', 'notes'])
    expect(b.actionsOwner().entries.find(entry => entry.id === 'notes')?.active).toBe(true)
    act(() => { fireResize(row, 1000) })
    expect(liveWidth.mock.contexts).not.toContain(row)
    expect(external()).toEqual(viewTabs.map(tab => tab.label))
    expect(b.view.getByRole('tab', { name: 'notes' }).getAttribute('aria-selected')).toBe('true')
    expect(b.actionsOwner().entries).toEqual([])
    expect(b.setPinned).not.toHaveBeenCalled()
    const observers = resizeObservers.filter(observer => observer.targets.includes(row))
    expect(observers).toHaveLength(1)
    b.view.unmount()
    expect(observers[0]!.targets).toEqual([])
  })

  it('keeps all five Views outside when the sampled width budget is sufficient', () => {
    const viewTabs = ['chat', 'trajectory', 'timeline', 'inspector', 'notes'].map(id => ({ id, label: id }))
    const b = mount(sessionSnapshotOf(), undefined, undefined, { viewTabs, entryActions: true })
    act(() => { fireResize(b.view.getByRole('tablist').parentElement!, 1000) })
    expect(within(b.view.getByRole('tablist')).getAllByRole('tab').map(tab => tab.textContent))
      .toEqual(viewTabs.map(tab => tab.label))
    fireEvent.click(b.view.getByRole('button', { name: zh['session.moreViews'] }))
    expect(b.actionsOwner().entries).toEqual([])
  })

  it('omits More while the View actions list has no registrations', () => {
    const b = mount(sessionSnapshotOf())
    expect(b.view.getByRole('tablist')).toBeTruthy()
    expect(b.view.queryByRole('button', { name: zh['session.moreViews'] })).toBeNull()
  })

  it('omits the tab row and More while Chat is the only registered View', () => {
    const b = mount(sessionSnapshotOf(), undefined, undefined, { viewTabs: [{ id: 'chat', label: 'Chat' }], entryActions: true })
    expect(b.view.queryByRole('tablist')).toBeNull()
    expect(b.view.queryByRole('button', { name: zh['session.moreViews'] })).toBeNull()
  })

  it('hands the More menu the non-Chat Views with their pin state and this Session\'s selection', () => {
    const b = mount(sessionSnapshotOf(), undefined, undefined, { unpinnedViews: ['trajectory'], entryActions: true })
    const more = b.view.getByRole('button', { name: zh['session.moreViews'] })
    fireEvent.click(more)
    expect(more.getAttribute('aria-expanded')).toBe('true')
    expect(within(b.view.getByRole('menu')).getByRole('menuitem', { name: 'Header view action' })).toBeTruthy()
    expect(b.actionsOwner().entries).toEqual([{ id: 'trajectory', label: 'Trajectory', pinned: false, active: false }])
    b.actionsOwner().onPinnedChange('trajectory', true)
    expect(b.setPinned).toHaveBeenCalledExactlyOnceWith('trajectory', true)
    act(() => { b.actionsOwner().onOpen('trajectory') })
    expect(b.view.getByTestId('view-trajectory')).toBeTruthy()
    expect(b.view.queryByRole('tab', { name: 'Trajectory' })).toBeNull()
    expect(b.actionsOwner().entries).toEqual([{ id: 'trajectory', label: 'Trajectory', pinned: false, active: true }])
    fireEvent.click(b.view.getByRole('menuitem', { name: 'Header view action' }))
    expect(b.view.queryByRole('menu')).toBeNull()
    expect(more.getAttribute('aria-expanded')).toBe('false')
  })

  it('rolls the pending workspace label back when switching fails', async () => {
    const selectWorkspace = vi.fn<WorkspaceSelectedHandler>(async () => { throw new Error('connect failed') })
    const b = mount(
      sessionSnapshotOf({ blank: true }),
      [
        { ...workspace('one'), sessionIds: [SID] },
        { ...workspace('second'), title: 'Selected Folder' },
      ],
      selectWorkspace,
    )
    fireEvent.click(b.view.getByRole('button', { name: '选择工作区' }))
    const owner = b.pickerOwner() as { onPick(id: WorkspaceId): void }
    await act(async () => { owner.onPick(wid('second')); await Promise.resolve() })
    expect(selectWorkspace).toHaveBeenCalledWith(wid('second'), b.moveDraft)
    expect(b.view.queryByText('Selected Folder')).toBeNull()
    expect(b.view.getByText('one')).toBeTruthy()
  })

  it('blank session keeps the interactive picker chip (workspace switchable until the first message)', () => {
    const b = mount(sessionSnapshotOf({ blank: true }))
    const chip = b.view.getByRole('button', { name: '选择工作区' })
    expect((chip as HTMLButtonElement).disabled).toBe(false)
    expect(b.slotCalls).toContain('conversation.hero.workspace')
    // The agent-preset chip sits in the same row, for the same reason: both
    // choices are only open before the first message.
    expect(b.slotCalls).toContain('conversation.hero.agentPreset')
    expect(b.slotCalls).toContain('conversation.hero.options')
  })

  it('keeps the workspace control the element it is today while no mark is registered', () => {
    const b = mount(sessionSnapshotOf({ blank: true }))
    const chip = b.view.getByRole('button', { name: '选择工作区' })
    expect(b.slotCalls).not.toContain('conversation.hero.workspace.mark')
    // The button's own attributes and its three children: nothing names or holds a mark.
    expect(chip.getAttributeNames().sort()).toEqual(['aria-expanded', 'aria-haspopup', 'aria-label', 'class', 'type'])
    expect([...chip.children].map(child => child.tagName.toLowerCase())).toEqual(['svg', 'span', 'svg'])
    expect(chip.textContent).toBe('one')
    expect(chip.tabIndex).toBe(0)
  })

  it('seats registered marks inside the workspace control before its folder, and starts its name with their text', () => {
    const b = mount(sessionSnapshotOf({ blank: true }), undefined, undefined, { workspaceMark: <span>Build machine</span> })
    const chip = b.view.getByRole('button', { name: 'Build machine 选择工作区' })
    const marks = within(chip).getByTestId('view-conversation.hero.workspace.mark')
    // One control: the marks are content of the button, in a seat without a box, before the folder icon.
    expect([...chip.children].map(child => child.tagName.toLowerCase())).toEqual(['span', 'svg', 'span', 'svg'])
    expect(chip.firstElementChild).toBe(marks.parentElement)
    expect(chip.getAttribute('aria-labelledby')).toBe(`${marks.parentElement!.id} ${chip.id}`)
    expect(chip.getAttribute('aria-label')).toBe('选择工作区')
    expect(chip.querySelectorAll('button, [tabindex]')).toHaveLength(0)
    // A click anywhere in it, also on a mark, is the control's one action.
    fireEvent.click(within(chip).getByText('Build machine'))
    expect(chip.getAttribute('aria-expanded')).toBe('true')
  })

  it('keeps the workspace control\'s own name when the registered marks render nothing for this Session', () => {
    const b = mount(sessionSnapshotOf({ blank: true }), undefined, undefined, { workspaceMark: null })
    const chip = b.view.getByRole('button', { name: '选择工作区' })
    expect(b.slotCalls).toContain('conversation.hero.workspace.mark')
    expect(chip.textContent).toBe('one')
  })

  it('shows no mark on the placeholder control, and none while a picked workspace waits for its Session', async () => {
    const mark = <span>Build machine</span>
    // No Session yet: the control is the placeholder, which names no workspace to mark.
    const cold = mount(sessionSnapshotOf(), [], undefined, { sessionId: undefined, workspaceMark: mark })
    expect(cold.slotCalls).not.toContain('conversation.hero.workspace.mark')
    cold.view.unmount()
    // A blank Session whose workspace is gone from the list shows the placeholder as well.
    const orphan = mount(sessionSnapshotOf({ blank: true }), [], undefined, { workspaceMark: mark })
    expect(orphan.slotCalls).not.toContain('conversation.hero.workspace.mark')
    orphan.view.unmount()

    // A picked workspace is named at once, before the Session moves into it: the mark describes the Session it
    // would leave, so it goes until the move settles.
    const pending = new Promise<void>(() => {})
    const b = mount(
      sessionSnapshotOf({ blank: true }),
      [{ ...workspace('one'), sessionIds: [SID] }, workspace('second')],
      vi.fn<WorkspaceSelectedHandler>(async () => { await pending }),
      { workspaceMark: mark },
    )
    expect(b.view.getByRole('button', { name: 'Build machine 选择工作区' })).toBeTruthy()
    fireEvent.click(b.view.getByRole('button', { name: 'Build machine 选择工作区' }))
    const owner = b.pickerOwner() as { onPick(id: WorkspaceId): void }
    await act(async () => { owner.onPick(wid('second')); await Promise.resolve() })
    const chip = b.view.getByRole('button', { name: '选择工作区' })
    expect(chip.textContent).toBe('second')
    expect(within(chip).queryByText('Build machine')).toBeNull()
  })

  it('seats the New Session options after the agent-preset chip, and only for a Session', () => {
    const b = mount(sessionSnapshotOf({ blank: true }))
    const preset = within(b.view.container).getByTestId('view-conversation.hero.agentPreset')
    const options = within(b.view.container).getByTestId('view-conversation.hero.options')
    expect(options.parentElement?.previousElementSibling).toBe(preset)

    const cold = mount(sessionSnapshotOf(), [], undefined, { sessionId: undefined })
    expect(cold.slotCalls).toContain('conversation.hero.agentPreset')
    expect(cold.slotCalls).not.toContain('conversation.hero.options')
  })

  it('prompt failure renders the promptError strip (ordinary failure, no transaction UI)', () => {
    const b = mount(sessionSnapshotOf({
      promptError: { op: 'send', error: { code: 'offline', message: 'Message send failed' } as never },
    }))
    expect(b.view.getByRole('alert').textContent).toContain('Message send failed (offline)')
    expect(b.view.queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it('marks the body with its occurrence variant for stylesheets scoped to the main Conversation', () => {
    const b = mount(sessionSnapshotOf())
    const content = b.view.container.querySelector('[data-conversation-content]') as HTMLElement
    expect(content.getAttribute('data-conversation-variant')).toBe('main')
  })

  it('publishes the column width as a px variable on the body for the shared width axis', () => {
    const b = mount(sessionSnapshotOf())
    const content = b.view.container.querySelector('[data-conversation-content]') as HTMLElement
    const readWidth = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get')
    act(() => { fireResize(content, 1199.75) })
    expect(content.style.getPropertyValue('--dsh-conversation-column-width')).toBe('1200px')
    expect(readWidth.mock.contexts).not.toContain(content)
    // No dragged preference: the user-width override stays absent so the
    // adaptive clamp term applies.
    expect(content.style.getPropertyValue('--dsh-chat-user-width')).toBe('')
  })

  it('drag → persist → window clamp round-trip on a width handle', () => {
    const b = mount(sessionSnapshotOf())
    const content = b.view.container.querySelector('[data-conversation-content]') as HTMLElement
    Object.defineProperty(content, 'offsetWidth', { value: 1600, configurable: true })
    act(() => { fireResize(content, 1600) })
    const handle = b.view.container.querySelector('[data-width-handle="right"]') as HTMLElement
    expect(handle).not.toBeNull()
    // jsdom lacks pointer capture: emulate per-element so hasPointerCapture
    // gates pass; the finally block restores the original descriptors so the
    // stubs cannot leak into later tests.
    const names = ['setPointerCapture', 'releasePointerCapture', 'hasPointerCapture'] as const
    const originals = names.map(name =>
      [name, Object.getOwnPropertyDescriptor(Element.prototype, name)] as const)
    const captured = new Set<Element>()
    Element.prototype.setPointerCapture = function () { captured.add(this) }
    Element.prototype.releasePointerCapture = function () { captured.delete(this) }
    Element.prototype.hasPointerCapture = function () { return captured.has(this) }
    try {
      // Base resolves from the adaptive clamp: min(1600*0.64, 880) = 880.
      // Dragging the right handle outward by 25px widens by 2×25 = 50 → 930,
      // inside both bounds (max = 1600 − 176 = 1424 keeps the handles on-column).
      fireEvent.pointerDown(handle, { pointerId: 1, clientX: 800, clientY: 300 })
      fireEvent.pointerMove(handle, { pointerId: 1, clientX: 825, clientY: 300 })
      expect(handle.style.getPropertyValue('--dsh-width-handle-pointer-y')).toBe('300px')
      fireEvent.pointerUp(handle, { pointerId: 1, clientX: 825, clientY: 300 })
      expect(handle.hasAttribute('data-dragging')).toBe(false)
      expect(content.style.getPropertyValue('--dsh-chat-user-width')).toBe('930px')
      expect(localStorage.getItem('dsh.conversation.contentWidth')).toBe('930')
      // Window shrinks: the displayed width re-clamps (900 − 176 = 724) but the
      // preference stays.
      Object.defineProperty(content, 'offsetWidth', { value: 900, configurable: true })
      act(() => { fireResize(content, 900) })
      expect(content.style.getPropertyValue('--dsh-chat-user-width')).toBe('724px')
      expect(localStorage.getItem('dsh.conversation.contentWidth')).toBe('930')
      // A press without travel (a real double-click delivers two such
      // press/release rounds) must not commit the clamped display value over
      // the stored preference.
      fireEvent.pointerDown(handle, { pointerId: 1, clientX: 800, clientY: 300 })
      fireEvent.pointerUp(handle, { pointerId: 1, clientX: 800, clientY: 300 })
      expect(localStorage.getItem('dsh.conversation.contentWidth')).toBe('930')
      expect(content.style.getPropertyValue('--dsh-chat-user-width')).toBe('724px')
      // No reset affordance on the handle: double-click leaves the preference alone.
      fireEvent.doubleClick(handle)
      expect(localStorage.getItem('dsh.conversation.contentWidth')).toBe('930')
    } finally {
      for (const [name, descriptor] of originals) {
        if (descriptor === undefined) Reflect.deleteProperty(Element.prototype, name)
        else Object.defineProperty(Element.prototype, name, descriptor)
      }
    }
  })

  it('changes the width by the pointer travel, not twice it, while the scrollport pads its end for a reserve', () => {
    const b = mount(sessionSnapshotOf())
    const content = b.view.container.querySelector('[data-conversation-content]') as HTMLElement
    const scrollport = content.querySelector('[data-conversation-scroll]') as HTMLElement
    Object.defineProperty(content, 'offsetWidth', { value: 1600, configurable: true })
    act(() => { fireResize(content, 1600) })
    const handle = b.view.container.querySelector('[data-width-handle="left"]') as HTMLElement
    const names = ['setPointerCapture', 'releasePointerCapture', 'hasPointerCapture'] as const
    const originals = names.map(name =>
      [name, Object.getOwnPropertyDescriptor(Element.prototype, name)] as const)
    const captured = new Set<Element>()
    Element.prototype.setPointerCapture = function () { captured.add(this) }
    Element.prototype.releasePointerCapture = function () { captured.delete(this) }
    Element.prototype.hasPointerCapture = function () { return captured.has(this) }
    // The end inset as the layout resolves it; jsdom computes none.
    let inset = '176px'
    const computed = globalThis.getComputedStyle
    vi.spyOn(globalThis, 'getComputedStyle').mockImplementation((element, pseudo) => element === scrollport
      ? { paddingInlineEnd: inset } as CSSStyleDeclaration
      : computed(element, pseudo))
    try {
      // The reserve holds the column's end edge: 25px outward on the start handle moves the start edge 25px → 880 + 25.
      fireEvent.pointerDown(handle, { pointerId: 1, clientX: 400, clientY: 300 })
      fireEvent.pointerUp(handle, { pointerId: 1, clientX: 375, clientY: 300 })
      expect(content.style.getPropertyValue('--dsh-chat-user-width')).toBe('905px')
      // Without the inset the column is centered and both edges move: 905 + 2 × 10.
      inset = '0px'
      fireEvent.pointerDown(handle, { pointerId: 1, clientX: 400, clientY: 300 })
      fireEvent.pointerUp(handle, { pointerId: 1, clientX: 390, clientY: 300 })
      expect(content.style.getPropertyValue('--dsh-chat-user-width')).toBe('925px')
    } finally {
      for (const [name, descriptor] of originals) {
        if (descriptor === undefined) Reflect.deleteProperty(Element.prototype, name)
        else Object.defineProperty(Element.prototype, name, descriptor)
      }
    }
  })

  it('publishes the composer height and the scrollport height on the scrollport, and its width on the body', () => {
    const b = mount(sessionSnapshotOf())
    const body = b.view.container.querySelector('[data-conversation-content]') as HTMLElement
    const scrollport = b.view.container.querySelector('[data-conversation-scroll]') as HTMLElement
    const seat = b.view.container.querySelector('[data-composer-seat]') as HTMLElement
    Object.defineProperty(seat, 'offsetHeight', { value: 152, configurable: true })
    Object.defineProperty(scrollport, 'clientHeight', { value: 480, configurable: true })
    Object.defineProperty(scrollport, 'clientWidth', { value: 1153, configurable: true })
    fireResize(seat)
    expect(scrollport.style.getPropertyValue('--dsh-composer-height')).toBe('152px')
    expect(scrollport.style.getPropertyValue('--dsh-conversation-viewport-height')).toBe('480px')
    expect(body.style.getPropertyValue('--dsh-conversation-viewport-width')).toBe('1153px')
    expect(scrollport.style.getPropertyValue('--dsh-conversation-viewport-width')).toBe('')
    // A report of the same boxes, which the observer delivers whenever either is laid out again, publishes nothing:
    // a repeated registered length would restyle every inheritor of it.
    const publish = vi.spyOn(scrollport.style, 'setProperty')
    const write = vi.spyOn(body.style, 'setProperty')
    fireResize(seat)
    expect(publish).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
    // Each measurement is republished on its own change only; a report at the same width, as when only the
    // composer grows, leaves the body's property alone.
    Object.defineProperty(seat, 'offsetHeight', { value: 180, configurable: true })
    fireResize(seat)
    expect(publish.mock.calls).toEqual([['--dsh-composer-height', '180px']])
    expect(write).not.toHaveBeenCalled()
    Object.defineProperty(scrollport, 'clientHeight', { value: 452, configurable: true })
    Object.defineProperty(scrollport, 'clientWidth', { value: 993, configurable: true })
    fireResize(seat)
    expect(publish.mock.calls).toEqual([
      ['--dsh-composer-height', '180px'], ['--dsh-conversation-viewport-height', '452px'],
    ])
    expect(write.mock.calls).toEqual([['--dsh-conversation-viewport-width', '993px']])
  })

  it('forwards wheel scrolling from a width handle to the transcript', () => {
    const b = mount(sessionSnapshotOf())
    const scrollport = b.view.container.querySelector('[data-conversation-scroll]') as HTMLElement
    const handle = b.view.container.querySelector('[data-width-handle="right"]') as HTMLElement
    const scrollBy = vi.fn()
    Object.defineProperty(scrollport, 'clientHeight', { value: 480, configurable: true })
    Object.defineProperty(scrollport, 'scrollBy', { value: scrollBy, configurable: true })
    scrollport.style.lineHeight = '20px'

    fireEvent.wheel(handle, { deltaY: 120, deltaMode: 0 })
    expect(scrollBy).toHaveBeenLastCalledWith({ top: 120 })

    fireEvent.wheel(handle, { deltaY: 3, deltaMode: 1 })
    expect(scrollBy).toHaveBeenLastCalledWith({ top: 60 })
    scrollport.style.lineHeight = 'normal'
    fireEvent.wheel(handle, { deltaY: 3, deltaMode: 1 })
    expect(scrollBy).toHaveBeenLastCalledWith({ top: 48 })
    fireEvent.wheel(handle, { deltaY: -1, deltaMode: 2 })
    expect(scrollBy).toHaveBeenLastCalledWith({ top: -480 })
    const calls = scrollBy.mock.calls.length
    fireEvent.wheel(handle, { deltaY: 0, deltaMode: 0 })
    fireEvent.wheel(handle, { ctrlKey: true, deltaY: 120, deltaMode: 0 })
    expect(scrollBy).toHaveBeenCalledTimes(calls)
  })

  it('does not check capture, measure, style, or schedule width-handle moves before dragging', () => {
    const b = mount(sessionSnapshotOf())
    const handle = b.view.container.querySelector('[data-width-handle="right"]') as HTMLElement
    const capture = vi.fn(() => false)
    Object.defineProperty(handle, 'hasPointerCapture', { value: capture })
    const measure = vi.spyOn(handle, 'getBoundingClientRect')
    const style = vi.spyOn(handle.style, 'setProperty')
    const schedule = vi.spyOn(globalThis, 'requestAnimationFrame')
    try {
      fireEvent.pointerMove(handle, { pointerId: 1, clientX: 800, clientY: 300 })
      fireEvent.pointerMove(handle, { pointerId: 1, clientX: 802, clientY: 302 })
      expect(capture).not.toHaveBeenCalled()
      expect(measure).not.toHaveBeenCalled()
      expect(style).not.toHaveBeenCalled()
      expect(schedule).not.toHaveBeenCalled()
    } finally {
      schedule.mockRestore()
      style.mockRestore()
      measure.mockRestore()
    }
  })

  it('starts width dragging only from the primary pointer button', () => {
    const b = mount(sessionSnapshotOf())
    const handle = b.view.container.querySelector('[data-width-handle="right"]') as HTMLElement
    const captured = new Set<number>()
    Object.defineProperties(handle, {
      setPointerCapture: { configurable: true, value: (pointerId: number) => { captured.add(pointerId) } },
      releasePointerCapture: { configurable: true, value: (pointerId: number) => { captured.delete(pointerId) } },
      hasPointerCapture: { configurable: true, value: (pointerId: number) => captured.has(pointerId) },
    })
    fireEvent.pointerDown(handle, { pointerId: 1, button: 1, clientX: 800, clientY: 300 })
    expect(handle.hasAttribute('data-dragging')).toBe(false)
    fireEvent.pointerDown(handle, { pointerId: 2, button: 0, clientX: 800, clientY: 300 })
    expect(handle.hasAttribute('data-dragging')).toBe(true)
    fireEvent.pointerCancel(handle, { pointerId: 2 })
    expect(handle.hasAttribute('data-dragging')).toBe(false)
    fireEvent.pointerMove(handle, { pointerId: 2, clientX: 825, clientY: 300 })
    expect(handle.style.getPropertyValue('--dsh-width-handle-pointer-y')).toBe('')
  })

  it('hero phase renders no width handles (no transcript to size)', () => {
    const b = mount(sessionSnapshotOf({ blank: true }))
    expect(b.view.container.querySelector('[data-width-handle]')).toBeNull()
  })
})
