// @vitest-environment jsdom
import { contextMenuHook, responsiveHooks, themeHooks } from '@deepseek-ai/dsh-client-test-runtime'

import { ChatViewport } from '../src/client/chat/use-chat-viewport.ts'
import type { ProcessGroupData } from '../src/client/contract/process-groups.ts'
import type { InboxState } from '@deepseek-ai/dsh-agent/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import type { GlobalStandardProps, PropsRenderFactories, PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StrictMode, useEffect, useMemo } from 'react'
import { useMarkdownDelegate, type MarkdownDelegateFenceInfo, type MarkdownMenuTarget } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  AssistantMessageNode, ChatFlowHookContext, ChatFlowOwnerProps, ChatFlowSlotProps,
  ChatNode, ChatNodeHookContext, ChatNodeOwnerProps, ChatSnapshot, UserActionOwnerProps, UserBeforeOwnerProps,
  ChatViewSlotProps, CommandNode, CompactionSummaryNode, ContextMessageNode, ConversationNode,
  ModelRetryNode, StartedToolCall, SteeringMessageNode,
  ToolCallBlock, ToolResultNode, TurnErrorNode, TurnMaxTokensNode,
  TranscriptViewMode, UserContentInput, UserMessageNode,
} from '@deepseek-ai/dsh-client-ui-chat/client'
import {
  EMPTY_INBOX_DISPLAY,
  type InboxDisplay,
  type PendingSubmission,
  type SessionListState,
  type SessionSnapshot,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type {
  ConversationFocus, ConversationGroupedView,
  ConversationSnapshot, ConversationViewSnapshotStore, GroupKey, GroupSnapshot,
  MessageImagesOwnerProps, NodeKey, TurnLocation,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { SessionSeq, type SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { KeyedSnapshotSelectorHook, SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots/client'
import { allowAllAccess, bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { ConnectionState } from '@deepseek-ai/dsh-client-connection/client'
import { EMPTY_CONVERSATION_SNAPSHOT } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import { createChatStore } from '../src/client/stores.ts'
import { derivePresentationPolicy, type CollapseTiming, type FoldedReplies } from '../src/client/presentation-policy.ts'
import { CHAT_FLOW_INJECT, CHAT_NODE_INJECT } from '../src/client/apply.ts'
import { ChatView } from '../src/client/chat/ChatView.tsx'
import { ChatFlow } from '../src/client/chat/ChatFlow.tsx'
import { en, zh, pt } from '../src/client/locale.ts'
import { AssistantNodeView } from '../src/client/chat/AssistantNodeView.tsx'
import { CommandNodeView, ManualCompactionNodeView } from '../src/client/chat/CommandNodeView.tsx'
import {
  CompactionNodeView, ContextMessageNodeView, InheritedHistoryNodeView, RetryNodeView, TurnErrorNodeView,
  TurnMaxTokensNodeView, UnknownNodeView, UserMessageNodeView,
} from '../src/client/chat/MessageItem.tsx'
import { TurnTailNodeView } from '../src/client/chat/TurnTailNodeView.tsx'
import { TurnProcessNodeView } from '../src/client/chat/TurnProcessNodeView.tsx'
import { SystemPromptNodeView } from '../src/client/chat/SystemPromptRow.tsx'
import { formatRunDuration as durationParts } from '../src/client/chat/message-chrome.ts'
import { ChatSnapshotBuilder } from '../src/client/conversation-nodes/chat-snapshot-builder.ts'
import { ProcessState } from '../src/client/conversation-nodes/process-groups.ts'
import type { TurnProcessSpec } from '../src/client/contract/turn-process.ts'
import { chatSnapshotFixture, type ChatFixtureInput } from './chat-snapshot-fixture.client.ts'
import { installTurnNavigatorObserver } from './turn-navigator-fixture.ts'
import { renderReasoningSlot } from './reasoning-component-fixture.tsx'
import { createUserContentFixture } from './user-content-component-fixture.tsx'
import { ConversationGroupStore } from '../../ui-conversation/src/client/conversation/group-store.ts'

function installGroupedSnapshot(
  builder: ChatSnapshotBuilder, state: ProcessState, groups: ConversationGroupStore<ProcessGroupData>, source: ChatSnapshot,
): ChatSnapshot {
  const snapshot = builder.replace({ nodes: source.nodes.values(), timeline: source.timeline })
  const input = builder.groupInput()
  state.accept(input)
  const update = state.output()
  if (update !== null) groups.prepareAndInstall(update, input.readNode)
  builder.publish()
  groups.publish()
  return snapshot
}

// Every session-scope fixture carries the resource hook the resources plugin merges into GlobalStandardProps.
const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined })) as GlobalStandardProps['useResource']

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
// Keyless create() persists under the bare declared key; clear between cases
// so one harness's selection cannot rehydrate into the next.
beforeEach(() => {
  localStorage.clear()
  installTurnNavigatorObserver()
})

const SID = 's1' as SessionId
type RoutedChatNodeOwner = Parameters<NodeRenderer>[1]

function testInboxView(partial: Partial<InboxDisplay> = {}): InboxDisplay {
  const queue = partial.queue ?? []
  const admitting = partial.admitting ?? []
  const steering = partial.steering ?? []
  return {
    queue,
    admitting,
    steering,
    latestLocalChat: partial.latestLocalChat ?? null,
    steeringId: partial.steeringId ?? null,
    hasUnsettled: partial.hasUnsettled ?? (queue.length > 0 || admitting.length > 0 || steering.length > 0),
  }
}

function sessionSnapshot(overrides: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    sessionId: SID,
    inbox: EMPTY_INBOX_DISPLAY,
    running: false,
    removed: false,
    openState: 'open',
    openError: null,
    hasMore: false,
    loadingOlder: false,
    historyLoadStatus: 'idle',
    historyWasPartial: overrides.hasMore ?? false,
    promptError: null,
    blank: false,
    subagent: null,
    lastAgentError: null,
    promptAttempted: true,
    awaitingFirstTurn: false,
    ...overrides,
  }
}

/** Scripted Session source: set() swaps the top-level object like the real Controller binding. */
function makeSessionSource(init: Partial<SessionSnapshot> = {}) {
  let snap = sessionSnapshot(init)
  const subs = new Set<() => void>()
  return {
    set: (next: Partial<SessionSnapshot>) => {
      snap = { ...snap, ...next }
      for (const fn of [...subs]) fn()
    },
    source: {
      getSnapshot: () => snap,
      subscribe: (fn: () => void) => {
        subs.add(fn)
        return () => subs.delete(fn)
      },
    },
  }
}

type ChatSlice = Omit<ChatFixtureInput, 'turnEndReasons'>
type HarnessUpdate = ChatSlice & Partial<SessionSnapshot> & { readonly chat?: ChatSnapshot }

/** Scripted Chat target source, independent from Session lifecycle state. */
function makeChatSource(init: ChatSlice = {}, snapshot?: ChatSnapshot) {
  let input = init
  let snap = snapshot ?? chatSnapshotFixture(input)
  const subs = new Set<() => void>()
  return {
    set: (next: ChatSlice) => {
      input = { ...input, ...next }
      snap = chatSnapshotFixture(input, snap)
      for (const fn of [...subs]) fn()
    },
    replace: (next: ChatSnapshot) => {
      snap = next
      for (const fn of [...subs]) fn()
    },
    source: {
      getSnapshot: () => snap,
      subscribe: (fn: () => void) => {
        subs.add(fn)
        return () => subs.delete(fn)
      },
    },
  }
}

const user = (seq: number, text: string): UserMessageNode => ({
  kind: 'user',
  seq,
  time: seq * 1000,
  content: [{ type: 'text', text }] as never,
  source: null,
})
const userInTurn = (seq: number, text: string, turn: number): ConversationNode => ({
  ...user(seq, text),
  // The production Location index owns this association. The component fixture
  // accepts the extra coordinate so component tests can build the same view.
  turn,
} as unknown as ConversationNode)
const assistant = (seq: number, text: string, turn = 1, step = 1): AssistantMessageNode => ({
  kind: 'assistant', seq, time: seq * 1_000, turn, step, blocks: [{ kind: 'text', text }],
})
const reasoningAssistant = (seq: number, text: string, turn = 1, step = 1): AssistantMessageNode => ({
  kind: 'assistant', seq, time: seq * 1_000, turn, step, blocks: [{ kind: 'reasoning', text }],
})
const context = (seq: number, text: string, turn?: number): ContextMessageNode & { turn?: number } => ({
  kind: 'context', seq, time: seq * 1_000, content: [{ type: 'text', text }], source: null,
  producer: { role: 'inject', label: null }, form: null,
  ...(turn === undefined ? {} : { turn }),
})
const steering = (seq: number, text: string, turn: number): SteeringMessageNode & { turn: number } => ({
  kind: 'steering', messageId: `steering-${String(seq)}` as SteeringMessageNode['messageId'],
  seq, time: seq * 1_000, turn, content: [{ type: 'text', text }], source: null,
})
const retry = (seq: number): ModelRetryNode => ({
  kind: 'model-retry', retryId: 'chat-view-retry' as ModelRetryNode['retryId'],
  seq, time: seq * 1_000, turn: 1, step: 0,
  retryState: 'scheduled',
  provider: 'mock', mode: 'normal', policyKey: 'mock-normal',
  retry: 1, maxRetries: 2, delayMs: 450,
  failure: { code: 'TRANSPORT', message: '连接被重置' },
})
const turnError = (seq: number, code?: string): TurnErrorNode => ({
  kind: 'turn-error', seq, time: seq * 1_000, turn: 1, step: 0,
  message: seq === 2 ? 'API key is invalid' : 'plugin exploded',
  ...(code === undefined ? {} : { code }),
})
const turnMaxTokens = (seq: number): TurnMaxTokensNode => ({
  kind: 'turn-max-tokens', seq, time: seq * 1_000, turn: 1, step: 0,
})
const toolResult = (seq: number, callId: string, name = 'bash'): ToolResultNode => ({
  kind: 'tool-result', seq, time: seq * 1_000, callId,
  name, args: PartialArguments.fromText(`{"command":"cmd-${callId}","description":"run ${callId}"}`),
  call: { name, argsRaw: `{"command":"cmd-${callId}","description":"run ${callId}"}` },
  callTime: seq * 1_000 - 500,
  content: [], isError: false, subCalls: [],
})
const runningCall = (callId: string, name = 'bash'): StartedToolCall => ({
  phase: 'start' as const, args: PartialArguments.fromText(`{"command":"cmd-${callId}"}`), callId, name, argsRaw: `{"command":"cmd-${callId}"}`, turn: 2, step: 1, time: 1_000, subCalls: [],
})
const command = (over: Partial<CommandNode> = {}): CommandNode => ({
  kind: 'command', seq: 5, time: 5_000, commandId: 'cmd-1' as CommandNode['commandId'],
  name: 'plan', args: '', outcome: { kind: 'success', text: '已进入 plan mode' },
  ...over,
})
const compaction = (over: Partial<CompactionSummaryNode> = {}): CompactionSummaryNode => ({
  kind: 'compaction', seq: 8, summaryEventSeq: 7, time: 8_000,
  shadowedItemCount: 16,
  shadowedTokenCount: 11_309,
  ...over,
})

/** Sessions-list hook for the global standard-kit seat: empty, or the rows a test lists. */
function listedSessions(byId: SessionListState['byId'] = {}) {
  const store = createSnapshotStore<SessionListState>(
    { ids: Object.keys(byId) as SessionId[], byId, phase: 'ready', projectionsBySession: {} })
  return bindSnapshotSelector(store)
}

function emptyWorkspaces() {
  const store = createSnapshotStore<WorkspaceSnapshot>({
    items: [], archivedSessionIds: [], pinnedSessionIds: [],
    deletingSessionIds: [], capabilities: { sessionDelete: false }, state: 'idle', phase: 'ready', error: null,
  })
  return bindSnapshotSelector(store)
}

function bindKeyedSnapshotSelector<Value>(
  resolve: (key: string) => ObservableSnapshot<Value>,
): KeyedSnapshotSelectorHook<Value> {
  const hooks = new WeakMap<object, SnapshotSelectorHook<Value>>()
  return ((key: string, selector?: (value: Value) => unknown, equal?: (left: unknown, right: unknown) => boolean) => {
    const source = resolve(key)
    let useValue = hooks.get(source)
    if (useValue === undefined) {
      useValue = bindSnapshotSelector(source)
      hooks.set(source, useValue)
    }
    return useValue(selector ?? ((value: Value) => value), equal)
  }) as KeyedSnapshotSelectorHook<Value>
}

declare const nodeDispatch: PropsRenderSlots<'conversation.chat.node'>['renderSlot']
declare const flowDispatch: PropsRenderSlots<'conversation.chat.flow'>['renderSlot']
type NodeRenderer = typeof nodeDispatch<'conversation.chat.node'>
type FlowRenderer = typeof flowDispatch<'conversation.chat.flow'>
type ImageRenderer = (owner: MessageImagesOwnerProps) => React.ReactNode
declare const userChainDispatch: PropsRenderSlots<'conversation.chat.user.before'>['renderSlotChain']
type UserChainRenderer = typeof userChainDispatch<'conversation.chat.user.before'>
type UserChainState = { readonly renderer: UserChainRenderer | undefined }
type HarnessStandardProps = ChatViewSlotProps & PropsRenderFactories & Pick<React.ComponentProps<typeof AssistantNodeView>, 'fileMentions'>

function isImageOwner(owner: object): owner is MessageImagesOwnerProps {
  return 'images' in owner && Array.isArray(owner.images)
    && 'loadImage' in owner && typeof owner.loadImage === 'function'
    && 'align' in owner && (owner.align === 'start' || owner.align === 'end')
}
type ToolOwner = Pick<ChatNodeOwnerProps, 'openFile' | 'inspectCall'> & {
  readonly callId: string
  readonly toolName: string
  readonly block: ToolCallBlock
}

const renderCommandSlot: React.ComponentProps<typeof CommandNodeView>['renderSlot'] =
  (_key, _owner, opts) => opts?.fallback ?? null
const renderTurnTailSlot: React.ComponentProps<typeof TurnTailNodeView>['renderSlot'] = () => null

function HarnessChatFlow({ standard, owner, hookContext, renderSlot, useConnectionState }: {
  readonly standard: HarnessStandardProps
  readonly owner: ChatFlowOwnerProps
  readonly hookContext: ChatFlowHookContext
  readonly renderSlot: ChatFlowSlotProps['renderSlot']
  readonly useConnectionState: ChatFlowSlotProps['useConnectionState']
}) {
  const hooks = useMemo(() => ({
    useGroupAction: CHAT_FLOW_INJECT.hooks.groupAction(standard, hookContext),
    useGroupHeaderAction: CHAT_FLOW_INJECT.hooks.groupHeaderAction(standard, hookContext),
  }), [standard, hookContext])
  const { renderSlot: _rootRenderSlot, __renders: _rootRenders, ...shared } = standard
  return <ChatFlow {...shared} {...owner} {...hooks} renderSlot={renderSlot}
    useConnectionState={useConnectionState} />
}

function HarnessUserOrigin({ useRenderer, owner, options }: {
  readonly useRenderer: SnapshotSelectorHook<UserChainState>
  readonly owner: UserBeforeOwnerProps
  readonly options: Parameters<UserChainRenderer>[2]
}) {
  const renderer = useRenderer(value => value.renderer)
  return renderer?.('conversation.chat.user.before', owner, options) ?? options?.fallback ?? null
}

function HarnessChatNode({
  standard, owner, hookContext, compaction, usePerformanceUsage, toolOwners, fallback, renderAssistantSlot, renderUserChain,
  renderUserActions,
}: {
  readonly standard: HarnessStandardProps
  readonly owner: RoutedChatNodeOwner
  readonly hookContext: ChatNodeHookContext
  readonly usePerformanceUsage: React.ComponentProps<typeof TurnTailNodeView>['usePerformanceUsage']
  readonly compaction: Pick<React.ComponentProps<typeof CompactionNodeView>, 'openCompaction' | 'useCompactionPreview'>
  readonly toolOwners: ToolOwner[]
  readonly fallback: React.ReactNode
  readonly renderAssistantSlot: React.ComponentProps<typeof AssistantNodeView>['renderSlot']
  readonly renderUserChain: PropsRenderSlots<'conversation.chat.user.before'>['renderSlotChain']
  readonly renderUserActions: PropsRenderSlots<'conversation.chat.user-actions'>['renderSlot']
}) {
  const hooks = useMemo(() => ({
    useTurnData: CHAT_NODE_INJECT.hooks.turnData(standard, hookContext),
    useDisclosure: CHAT_NODE_INJECT.hooks.disclosure(standard, hookContext),
    useGroupAction: CHAT_NODE_INJECT.hooks.groupAction(standard, hookContext),
  }), [standard, hookContext])
  const { renderSlot: _rootRenderSlot, __renders: _rootRenders, ...shared } = standard
  const nodeProps = { ...shared, ...owner, ...hooks }
  switch (owner.node.kind) {
    case 'user':
      return <UserMessageNodeView {...nodeProps} node={owner.node} renderSlotChain={renderUserChain} renderSlot={renderUserActions} />
    case 'steering':
      return <UserMessageNodeView {...nodeProps} node={owner.node} renderSlotChain={() => null} renderSlot={() => null} />
    case 'context':
      return <ContextMessageNodeView {...nodeProps} node={owner.node} />
    case 'assistant-step':
      return <AssistantNodeView {...nodeProps} node={owner.node} renderSlot={renderAssistantSlot} />
    case 'command':
      return <CommandNodeView {...nodeProps} node={owner.node} renderSlot={renderCommandSlot} />
    case 'manual-compaction':
      return <ManualCompactionNodeView {...nodeProps} {...compaction} node={owner.node} />
    case 'compaction':
      return <CompactionNodeView {...nodeProps} {...compaction} node={owner.node} />
    case 'model-retry':
      return <RetryNodeView {...nodeProps} node={owner.node} />
    case 'turn-error':
      return <TurnErrorNodeView {...nodeProps} node={owner.node} />
    case 'turn-max-tokens':
      return <TurnMaxTokensNodeView {...nodeProps} node={owner.node} />
    case 'inherited-history':
      return <InheritedHistoryNodeView {...nodeProps} node={owner.node} />
    case 'turn-process':
      return <TurnProcessNodeView {...nodeProps} node={owner.node} />
    case 'system-prompt':
      return <SystemPromptNodeView {...nodeProps} node={owner.node} />
    case 'turn-tail':
      return <TurnTailNodeView {...nodeProps} node={owner.node}
        usePerformanceUsage={usePerformanceUsage} renderSlot={renderTurnTailSlot} />
    case 'unknown':
      return <UnknownNodeView {...nodeProps} node={owner.node} />
    case 'tool-call': {
      const block = owner.node.data.root
      const toolName = 'kind' in block ? block.call?.name ?? '' : block.name
      const tool = { callId: block.callId, toolName, block, openFile: owner.openFile, inspectCall: owner.inspectCall }
      toolOwners.push(tool)
      return (
        <div
          data-testid={`tool-seat-${tool.callId}`}
          data-chat-anchor-key={`call:${tool.callId}`}
          data-chat-call-id={tool.callId}
        >
          {tool.toolName || '(unnamed)'}:{tool.callId}
        </div>
      )
    }
    default:
      return fallback ?? null
  }
}

function makeHarness(
  init: HarnessUpdate = {},
  sessionOverrides: Partial<SessionSnapshot> = {},
  chatSnapshot?: ChatSnapshot,
  listed: SessionListState['byId'] = {},
) {
  const {
    chat: initialChat, nodes, partial, runningCalls, turnTimings, turnEnds, turnUsages,
    ...sessionInit
  } = init
  const chatSlice: ChatSlice = {
    ...(nodes === undefined ? {} : { nodes }),
    ...(partial === undefined ? {} : { partial }),
    ...(runningCalls === undefined ? {} : { runningCalls }),
    ...(turnTimings === undefined ? {} : { turnTimings }),
    ...(turnEnds === undefined ? {} : { turnEnds }),
    ...(turnUsages === undefined ? {} : { turnUsages }),
  }
  const session = makeSessionSource({ ...sessionInit, ...sessionOverrides })
  const chatSource = makeChatSource(chatSlice, initialChat ?? chatSnapshot)
  const useChatNode = bindKeyedSnapshotSelector(
    key => chatSource.source.getSnapshot().nodes.source(key),
  )
  const useChatNodeProcess = bindKeyedSnapshotSelector(
    key => chatSource.source.getSnapshot().nodes.processSource(key),
  )
  let grouped: ConversationGroupedView<ProcessGroupData> | undefined
  const absentGroup = createSnapshotStore<GroupSnapshot<ProcessGroupData> | undefined>(undefined)
  const conversation = createSnapshotStore<ConversationSnapshot>({
    ...EMPTY_CONVERSATION_SNAPSHOT,
    views: {
      ...EMPTY_CONVERSATION_SNAPSHOT.views,
      grouped: (() => grouped) as ConversationViewSnapshotStore['grouped'],
    },
  })
  const useChatGroup = bindKeyedSnapshotSelector(
    key => grouped?.groupSource(key as GroupKey) ?? absentGroup,
  )
  const openFile = vi.fn<(path: string) => Promise<void>>().mockResolvedValue(undefined)
  const openUserFile = vi.fn<(path: string) => void>()
  const renderUserContent = createUserContentFixture({ openFile: openUserFile })
  let preparedOlder: (() => void) | null = null
  const loadOlder = vi.fn(() => {
    session.set({ loadingOlder: true, historyLoadStatus: 'loading' })
  })
  const consumeOlder = vi.fn(() => {
    if (preparedOlder === null) return false
    const consume = preparedOlder
    preparedOlder = null
    consume()
    session.set({ loadingOlder: false, historyLoadStatus: 'idle' })
    return true
  })
  const prepareOlder = (consume: () => void) => {
    preparedOlder = consume
    session.set({ loadingOlder: false, historyLoadStatus: 'pendingConsumption' })
  }
  const loadThrough = vi.fn<(seq: number) => Promise<void>>().mockResolvedValue(undefined)
  // Mutable outline holder: tests swap the value and drive a re-render via set().
  let outlineValue: unknown
  // Null is a local Session; undefined is a projection the Host has not delivered.
  let executionHost: { id: string; cwd: string } | null | undefined = null
  const openView = vi.fn<(view: string, focus: ConversationFocus) => void>()
  // In-memory scroll memory matching the apply.ts per-session map contract.
  let savedScroll: ReturnType<ChatViewSlotProps['chatScroll']['read']> = null
  const chatScroll: ChatViewSlotProps['chatScroll'] = {
    save: (position) => { savedScroll = position },
    read: () => savedScroll,
  }
  const forkAt = vi.fn()
  const openCompaction = vi.fn<(seq: number, signal: AbortSignal) => Promise<string | null>>(async () => null)
  const compactionPreview = createSnapshotStore(true)
  const compaction = { openCompaction, useCompactionPreview: bindSnapshotSelector(compactionPreview) }
  // Rows and the harness must observe the same chat-store instance.
  const chat = createChatStore().create()
  const transcriptView = createSnapshotStore<TranscriptViewMode>('compact')
  const collapseTiming = createSnapshotStore<CollapseTiming>('completion')
  const foldedReplies = createSnapshotStore<FoldedReplies>('all')
  const performanceUsage = createSnapshotStore<'compact' | 'detailed'>('detailed')
  const originRenderer = createSnapshotStore<UserChainState>({ renderer: undefined })
  const t = makeTranslate(zh, commonZh)
  const toolOwners: ToolOwner[] = []
  const usePerformanceUsage = bindSnapshotSelector(performanceUsage)
  const useOriginRenderer = bindSnapshotSelector(originRenderer)
  let nodeSlotOverride: NodeRenderer | undefined
  let imageSlotOverride: ImageRenderer | undefined
  const renderImages = (name: string, owner: object, options?: { fallback?: React.ReactNode }) => {
    if ((name !== 'conversation.chat.user.images' && name !== 'conversation.chat.message.images') || !isImageOwner(owner)) {
      throw new Error(`Unexpected Chat image Slot: ${name}`)
    }
    return imageSlotOverride?.(owner) ?? options?.fallback ?? null
  }
  const renderAssistantSlot: React.ComponentProps<typeof AssistantNodeView>['renderSlot'] = (name, owner, options) =>
    name === 'conversation.chat.message.images' ? renderImages(name, owner, options) : renderReasoningSlot(name, owner, options)
  const renderNodeSlot: NodeRenderer = (key, owner, opts) => {
    if (nodeSlotOverride !== undefined) return nodeSlotOverride(key, owner, opts)
    return <HarnessChatNode compaction={compaction} standard={props} owner={owner}
      hookContext={opts.hookContext} usePerformanceUsage={usePerformanceUsage}
      toolOwners={toolOwners} fallback={opts.fallback} renderAssistantSlot={renderAssistantSlot}
      renderUserChain={renderUserChain} renderUserActions={renderUserActions} />
  }
  const renderFlowSlot: ChatFlowSlotProps['renderSlot'] = (key: string, owner: object, opts?: {
    fallback?: React.ReactNode
    hookContext?: unknown
  }) => {
    if (key === 'conversation.chat.node') {
      return renderNodeSlot(key, owner as RoutedChatNodeOwner, opts as Parameters<NodeRenderer>[2])
    }
    throw new Error(`Undeclared flow child: ${key}`)
  }
  /** Owner props the user-actions slot received, in render order. */
  const userActionOwners: UserActionOwnerProps[] = []
  // The stub names the one owner type the view supplies; the generic seat type accepts it.
  const renderUserActions = ((key: string, owner: UserActionOwnerProps) => {
    if (key !== 'conversation.chat.user-actions') throw new Error(`Undeclared user action slot: ${key}`)
    userActionOwners.push({ messageId: owner.messageId })
    return <span data-user-action-probe={owner.messageId} />
  }) as PropsRenderSlots<'conversation.chat.user-actions'>['renderSlot']
  const renderUserChain: PropsRenderSlots<'conversation.chat.user.before'>['renderSlotChain'] = (key, owner, opts) => {
    if (key !== 'conversation.chat.user.before') throw new Error(`Undeclared user chain: ${key}`)
    return <HarnessUserOrigin useRenderer={useOriginRenderer} owner={owner as UserBeforeOwnerProps} options={opts} />
  }
  const renderFactorySlot: PropsRenderFactories['renderFactorySlot'] = (name, owner) => {
    if (name !== 'conversation.chat.user.content') throw new Error(`Unexpected Chat Factory: ${name}`)
    return renderUserContent(owner as UserContentInput, renderImages, props.t)
  }
  const fenceCalls: { owner: MarkdownDelegateFenceInfo; entryKey: string | undefined }[] = []
  const asideRenders = { count: 0 }
  const renderSlot = (
    key: string,
    owner: ChatFlowOwnerProps | MarkdownDelegateFenceInfo,
    opts: Parameters<FlowRenderer>[2] & { entryKey?: string; children?: React.ReactNode },
  ) => {
    if (key === 'conversation.chat.text-interaction') return null
    if (key === 'conversation.chat.aside') {
      asideRenders.count += 1
      return <span data-chat-aside-probe="" />
    }
    if (key === 'conversation.chat.markdown.fence' && 'lang' in owner) {
      fenceCalls.push({ owner, entryKey: opts.entryKey })
      return opts.children ?? null
    }
    if (key !== 'conversation.chat.flow' || 'lang' in owner) throw new Error(`Undeclared ChatView child: ${key}`)
    if ('renderSlot' in owner || 'useStore' in owner || 'actions' in owner) {
      throw new Error('Flow owner data must not replace its rendering or store authority')
    }
    return <HarnessChatFlow standard={props} owner={owner} hookContext={opts.hookContext} renderSlot={renderFlowSlot}
      useConnectionState={useConnectionState} />
  }
  // SessionProvider seat arrives with the session-scope child declaration;
  // ChatView never invokes it (pass-through stub).
  const connection = createSnapshotStore<ConnectionState | undefined>('connected')
  const useConnectionState = bindSnapshotSelector(connection)
  const SessionProviderStub: ChatViewSlotProps['SessionProvider'] = ({ children }) => <>{children}</>
  const props: HarnessStandardProps = {
    fileDrag,
    resolveFilePath: vi.fn((path: string) => path),
    renderFactorySlot,
    usePanelInfo: selector => selector({ activePanelId: null }),
    sessionId: SID,
    useSession: bindSnapshotSelector(session.source),
    useChat: bindSnapshotSelector(chatSource.source),
    useChatNode,
    useChatNodeBottom: bindKeyedSnapshotSelector(key => chatSource.source.getSnapshot().nodes.bottomSource(key)),
    useChatNodeProcess,
    useChatGroup,
    useConversation: bindSnapshotSelector(conversation),
    useTrajectory: (() => { throw new Error('unused') }),
    useSessions: listedSessions(listed),
    useSessionRetainInfo: () => undefined,
    useContextMenu: contextMenuHook(),
    ...responsiveHooks(), ...themeHooks(),
    useResource,
    useSessionStatus: bindSnapshotSelector(
      createSnapshotStore<SessionStatusSnapshot>(new Map()),
    ),
    useWorkspaces: emptyWorkspaces(),
    ...allowAllAccess,
    useProjection: (key: string) => {
      if (key === 'workingDirectory') return undefined
      if (key === 'workingDirectoryHost') return executionHost
      return outlineValue
    },
    useInput: (() => { throw new Error('unused') }),
    inputActions: {
      insertQuote: () => false,
      captureInsertion: () => ({ start: 0, end: 0, draftRev: 0 }),
      insertText: () => false,
      setDraft: () => {},
      persistDraft: () => {},
      addAttachments: () => true,
      removeAttachment: () => {},
      pruneAttachments: () => {},
      submit: () => {},
    },
    useStore: bindSnapshotSelector(chat),
    actions: chat.actions,
    useInteractionIds: bindSnapshotSelector(createSnapshotStore<readonly string[]>([])),
    dispatchInteraction: () => null,
    usePresentation: bindSnapshotSelector(derivePresentationPolicy(transcriptView, collapseTiming, foldedReplies)),
    // The fixture implements the concrete flow dispatch behind the generic slot signature.
    renderSlot: renderSlot as ChatViewSlotProps['renderSlot'],
    SessionProvider: SessionProviderStub,
    inspectCall: (callId: string) => { openView('trajectory', { kind: 'tool-call', callId }) },
    inspectRequest: (turn: number, step: number) => { openView('trajectory', { kind: 'request', turn, step }) },
    viewRequest: null,
    openView,
    completeViewRequest: () => {},
    openFile,
    openExternalLink: vi.fn(),
    loadOlder,
    consumeOlder,
    loadThrough,
    loadImage: vi.fn(() => Promise.reject(new Error('not used'))),
    chatScroll,
    forkAt,
    // Absent-service default; mention tests override with a real resolver.
    fileMentions: () => undefined,
    t,
  }
  const set = (next: HarnessUpdate): void => {
    const {
      chat: explicitChat, nodes, partial, runningCalls, turnTimings, turnEnds,
      ...sessionUpdate
    } = next
    if (explicitChat !== undefined) chatSource.replace(explicitChat)
    else if (nodes !== undefined || partial !== undefined || runningCalls !== undefined
      || turnTimings !== undefined || turnEnds !== undefined) {
      chatSource.set({
        ...(nodes === undefined ? {} : { nodes }),
        ...(partial === undefined ? {} : { partial }),
        ...(runningCalls === undefined ? {} : { runningCalls }),
        ...(turnTimings === undefined ? {} : { turnTimings }),
        ...(turnEnds === undefined ? {} : { turnEnds }),
      })
    }
    session.set(sessionUpdate)
  }
  return {
    set, setSession: session.set, setChat: chatSource.set, ChatView, props,
    setConnection: (state: ConnectionState) => { connection.set(state) },
    openFile, openUserFile, loadOlder, consumeOlder, prepareOlder, loadThrough, openView,
    setExecutionHost: (host: typeof executionHost) => { executionHost = host },
    setOutline: (value: unknown) => { outlineValue = value },
    chatScroll, forkAt, openCompaction, toolOwners, fenceCalls, asideRenders, userActionOwners,
    setCompactionPreview: (available: boolean) => { compactionPreview.set(available) },
    setPerformanceUsage: (mode: 'compact' | 'detailed') => { performanceUsage.set(mode) },
    setGrouped: (value: ConversationGroupedView<ProcessGroupData> | undefined) => {
      grouped = value
      conversation.set({ ...conversation.getSnapshot() })
    },
    setInheritedHistoryFolded: (folded: boolean) => {
      conversation.set({ ...conversation.getSnapshot(), inheritedHistoryFolded: folded })
    },
    setTranscriptView: (mode: TranscriptViewMode) => { transcriptView.set(mode) },
    setCollapseTiming: (timing: CollapseTiming) => { collapseTiming.set(timing) },
    setFoldedReplies: (replies: FoldedReplies) => { foldedReplies.set(replies) },
    setNodeRenderer: (renderer: NodeRenderer) => { nodeSlotOverride = renderer },
    setImageRenderer: (renderer: ImageRenderer) => { imageSlotOverride = renderer },
    setOriginRenderer: (renderer: UserChainRenderer | undefined) => { originRenderer.set({ renderer }) },
  }
}

function makeCompletionHarness(mode: TranscriptViewMode, timing: CollapseTiming = 'completion') {
  const nodes = [
    userInTurn(1, 'old question', 1), reasoningAssistant(2, 'old analysis', 1, 1),
    assistant(3, 'old answer', 1, 2),
    userInTurn(5, 'current question', 2), reasoningAssistant(6, 'current analysis', 2, 1),
  ]
  const builder = new ChatSnapshotBuilder()
  const groups = new ConversationGroupStore<ProcessGroupData>()
  const state = new ProcessState()
  const nextUser: UserMessageNode & { turn: number } = {
    ...user(9, 'next question'), turn: 3, source: { kind: 'user', rpcId: 'next-question' },
  }
  const project = (closed: boolean, nextTurn = false) => installGroupedSnapshot(builder, state, groups, chatSnapshotFixture({
    nodes: [
      ...nodes,
      ...closed ? [assistant(7, 'current answer', 2, 2)] : [],
      ...nextTurn ? [nextUser, reasoningAssistant(10, 'next analysis', 3, 1)] : [],
    ],
    turnTimings: new Map([[1, { startTime: 0 }], [2, { startTime: 5_000 }], ...nextTurn ? [[3, { startTime: 9_000 }] as const] : []]),
    turnEnds: new Map(closed ? [[1, 4], [2, 8]] : [[1, 4]]),
  }))
  const h = makeHarness({ chat: project(false) }, { running: true })
  h.setGrouped(groups)
  h.setTranscriptView(mode)
  h.setCollapseTiming(timing)
  return {
    ...h,
    complete: () => { h.set({ chat: project(true), running: false }) },
    startNext: () => { h.set({ chat: project(true, true), running: true, inbox: EMPTY_INBOX_DISPLAY }) },
    sendNext: () => { h.setSession({ inbox: testInboxView({ admitting: [{
      id: 'next-question' as never, role: 'user',
      source: { kind: 'user', rpcId: 'next-question' as PendingSubmission['requestId'] },
      content: [{ type: 'text', text: 'next question' }],
    }] }) }) },
  }
}

/** Simulate reader input (any device): a delivered position that deviates
 * from the observed-top ledger of programmatic writes. */
function readerScroll(element: HTMLElement, top: number): void {
  fireEvent.wheel(element)
  element.scrollTop = top
  fireEvent.scroll(element)
  fireEvent(element, new Event('scrollend'))
}

/** Let the public history scheduler run one frame, including React's commit of its updates. */
async function historyFrame(): Promise<void> {
  await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => { resolve() })) })
}

function turnProcessControl(container: HTMLElement): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>('[data-turn-process]')
}

function runningContent(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-chat-running] > :last-child')
}

function withClock(time: number, run: () => void): () => void {
  return () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(time)
      run()
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  }
}

function withSystemPrompt(
  snapshot: ChatSnapshot,
  builder = new ChatSnapshotBuilder(),
  text = '# System',
): ChatSnapshot {
  const turn = snapshot.timeline.turns.get(1)
  if (turn === undefined) throw new Error('fixture lacks Turn 1')
  const prompt: ChatNode<'system-prompt'> = {
    key: 'fixture:system-prompt:1',
    id: '1',
    target: 'chat',
    kind: 'system-prompt',
    anchorSeq: 1,
    location: { kind: 'turn', turn },
    visibility: 'visible',
    data: { text },
  }
  const next = builder.replace({
    nodes: [prompt, ...snapshot.nodes.values()],
    timeline: snapshot.timeline,
  })
  builder.publish()
  return next
}

function renderedFlowKinds(container: HTMLElement): Array<string | undefined> {
  return [...container.querySelectorAll<HTMLElement>('[data-chat-flow-kind]')]
    .map(row => row.dataset.chatFlowKind)
}

function mockFlowResize() {
  let notify: () => void
  let targets: Set<Element>
  class Observer implements ResizeObserver {
    readonly targets = new Set<Element>()

    constructor(readonly callback: ResizeObserverCallback) {}

    observe(element: Element) {
      this.targets.add(element)
      if (element.hasAttribute('data-chat-flow')) {
        notify = () => { this.callback([], this) }
        targets = this.targets
      }
    }

    unobserve(element: Element) { this.targets.delete(element) }
    disconnect() { this.targets.clear() }
  }
  vi.stubGlobal('ResizeObserver', Observer)
  return {
    notify: () => { notify() },
    targets: () => [...targets],
  }
}

function installScrollMetrics(element: HTMLElement, initialHeight: number, clientHeight: number) {
  let scrollHeight = initialHeight
  let scrollTop = 0
  Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => scrollHeight })
  Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => clientHeight })
  Object.defineProperty(element, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => { scrollTop = Math.max(0, Math.min(value, scrollHeight - clientHeight)) },
  })
  return {
    setHeight: (value: number) => { scrollHeight = value },
    setLayout: (height: number, top: number) => {
      scrollHeight = height
      scrollTop = Math.max(0, Math.min(top, scrollHeight - clientHeight))
    },
  }
}

function formatRunDuration(ms: number, t: Parameters<typeof durationParts>[1]): string {
  return durationParts(ms, t).map(part => part.text).join('')
}

describe('Chat node rendering', () => {

  it('uses the projected host and its directory for both image requests and file addresses', () => {
    const h = makeHarness()
    h.setExecutionHost({ id: 'build', cwd: '/srv' })
    function ImageTarget() {
      const { fileImages } = useMarkdownDelegate()
      return <img alt="chart" src={fileImages?.resolve('./chart.png')} data-address={fileImages?.resourceAddress?.('./chart.png')} />
    }
    const view = render(<ChatView {...h.props} renderSlot={(key: string) => key === 'conversation.chat.aside' ? null : <ImageTarget />} />)
    const image = view.getByAltText('chart')
    const url = new URL(image.getAttribute('src')!)
    expect(url.searchParams.get('path')).toBe('/srv/chart.png')
    expect(url.searchParams.get('host')).toBe('build')
    expect(url.searchParams.get('sessionId')).toBe(SID)
    expect(image.getAttribute('data-address')).toBe(`dsh-resource://file/session/${SID}//srv/chart.png?host=build`)
    h.setExecutionHost(undefined)
    view.rerender(<ChatView {...h.props} renderSlot={(key: string) => key === 'conversation.chat.aside' ? null : <ImageTarget />} />)
    expect(view.getByAltText('chart').hasAttribute('src')).toBe(false)
    expect(view.getByAltText('chart').hasAttribute('data-address')).toBe(false)
  })

  it('withholds Markdown file images and link previews until the execution host is known, including after a reconnect', () => {
    const h = makeHarness({ nodes: [
      userInTurn(1, 'draw', 1),
      assistant(2, '![chart](/srv/chart.png) and [other](/srv/other.png)', 1, 1),
    ] })
    h.setExecutionHost(undefined)
    const view = render(<h.ChatView {...h.props} />)
    const show = (host: Parameters<typeof h.setExecutionHost>[0]): void => {
      h.setExecutionHost(host)
      view.rerender(<h.ChatView {...h.props} />)
    }
    const expectWithheld = (): void => {
      expect(view.container.querySelector('img')).toBeNull()
      expect(view.container.innerHTML).not.toContain('/api/file')
      expect(view.container.textContent).toContain('chart')
      // A link without a thumbnail names its path in the native tooltip.
      expect(view.getByRole('button', { name: 'other' }).title).toBe('/srv/other.png')
    }
    const shownUrl = (): URL => {
      expect(view.getByRole('button', { name: 'other' }).title).toBe('')
      return new URL(view.getByAltText('chart').getAttribute('src')!)
    }

    expectWithheld()

    show(null)
    const local = shownUrl()
    expect(local.pathname).toBe('/api/file')
    expect(local.searchParams.get('path')).toBe('/srv/chart.png')
    expect(local.searchParams.has('sessionId')).toBe(false)
    expect(local.searchParams.has('host')).toBe(false)

    show({ id: 'build', cwd: '/srv' })
    const remote = shownUrl()
    expect(remote.pathname).toBe('/api/file')
    expect(remote.searchParams.get('path')).toBe('/srv/chart.png')
    expect(remote.searchParams.get('sessionId')).toBe(SID)
    expect(remote.searchParams.get('host')).toBe('build')

    // Reconnecting clears the projection store before the Host sends its values again.
    show(undefined)
    expectWithheld()
  })

  it('adapts Markdown targets with the original Session and resolves file paths when each gesture begins', () => {
    const h = makeHarness()
    const opened = vi.fn()
    let directory = '/workspace'
    h.props.useContextMenu = contextMenuHook(opened)
    h.props.resolveFilePath = path => `${directory}/${path}`
    const targets: MarkdownMenuTarget[] = [
      { kind: 'file', path: 'src/a.ts', line: 24 },
      { kind: 'file', path: 'src/b.ts' },
      { kind: 'url', url: 'https://example.com/page' },
      { kind: 'image', url: 'blob:remote' },
      { kind: 'image', url: 'blob:local', path: 'image.svg', name: 'Image', mediaType: 'image/svg+xml' },
    ]
    function References() {
      const { getTriggerProps } = useMarkdownDelegate()
      return <>{targets.map((target, index) => <button key={index} {...getTriggerProps!(target)}>{index}</button>)}</>
    }
    const view = render(<ChatView {...h.props} renderSlot={(key: string) => key === 'conversation.chat.aside' ? null : <References />} />)
    directory = '/workspace/moved'
    for (const [index, target] of targets.entries()) {
      const button = view.getByRole('button', { name: String(index) })
      button.getBoundingClientRect = () => new DOMRect(10, 20, 30, 40)
      fireEvent.contextMenu(button, { clientX: 50, clientY: 60 })
      const { kind, ...value } = target
      const expected = { kind, value: {
        sessionId: SID, ...value, ...'path' in target ? { path: `${directory}/${target.path}` } : {},
      } }
      expect(opened).toHaveBeenLastCalledWith(expected, { x: 50, y: 60 })
      fireEvent.keyDown(button, { key: 'F10', shiftKey: true })
      expect(opened).toHaveBeenLastCalledWith(expected, { x: 10, y: 60 })
    }
    expect(opened).toHaveBeenCalledTimes(10)
    expect(h.openFile).not.toHaveBeenCalled()
  })

  it('opens Markdown references to unmodified files with line navigation', () => {
    const h = makeHarness({
      nodes: [user(1, 'explain'), assistant(2, '[source](src/index.ts#L24-L30)', 1)],
      turnEnds: new Map([[1, 2]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    fireEvent.click(view.getByRole('button', { name: 'source' }))
    expect(h.openFile).toHaveBeenCalledWith('src/index.ts', { line: 24 })
  })

  it('threads the injected file-mention vocabulary into the closing prose only', () => {
    const wrote = (seq: number, callId: string): ToolResultNode => ({
      ...toolResult(seq, callId, 'write'),
    })
    const h = makeHarness({
      nodes: [
        user(1, 'build it'),
        assistant(2, 'writing `report.html` now', 1),
        wrote(3, 'w'),
        assistant(4, 'Wrote `report.html`; `notes.md` untouched.', 1),
      ],
      turnEnds: new Map([[1, 4]]),
    })
    const opened = vi.fn()
    let directory = '/workspace'
    h.props.useContextMenu = contextMenuHook(opened)
    h.props.resolveFilePath = path => `${directory}/${path}`
    h.props.fileMentions = (owner, getFileTriggerProps) => ({
      resolve: (value) => {
        if (value !== 'report.html') return undefined
        return {
          open: () => { void h.openFile(`for-seq-${String(owner.seq)}/site/report.html`) },
          label: '打开 site/report.html',
          title: 'site/report.html',
          contextMenuProps: getFileTriggerProps('site/report.html'),
        }
      },
    })
    const view = render(<h.ChatView {...h.props} />)
    // Exactly one live mention: the closing message links, the mid-turn
    // narration stays inert code, and the unknown file resolves to nothing.
    const mentions = view.container.querySelectorAll('code button')
    expect(mentions).toHaveLength(1)
    const mention = view.getByRole('button', { name: '打开 site/report.html' })
    expect(mention.getAttribute('title')).toBe('site/report.html')
    fireEvent.contextMenu(mention, { clientX: 12, clientY: 34 })
    expect(opened).toHaveBeenLastCalledWith({
      kind: 'file', value: { sessionId: SID, path: '/workspace/site/report.html' },
    }, { x: 12, y: 34 })
    directory = '/workspace/moved'
    fireEvent.keyDown(mention, { key: 'F10', shiftKey: true })
    expect(opened).toHaveBeenLastCalledWith({
      kind: 'file', value: { sessionId: SID, path: '/workspace/moved/site/report.html' },
    }, { x: 0, y: 0 })
    expect(opened).toHaveBeenCalledTimes(2)
    expect(h.openFile).not.toHaveBeenCalled()
    fireEvent.click(mention)
    // The vocabulary was built from the closing message's own owner currency.
    expect(h.openFile).toHaveBeenCalledWith('for-seq-4/site/report.html')
  })

  it('formatRunDuration localizes units and floors partial seconds', () => {
    const t = makeTranslate(zh, commonZh)
    expect(formatRunDuration(0, t)).toBe('0秒')
    expect(formatRunDuration(-500, t)).toBe('0秒')
    expect(formatRunDuration(15_999, t)).toBe('15秒')
    expect(formatRunDuration(125_000, t)).toBe('2分5秒')
    // The hour rolls at exactly 3600s, never at 60 displayed minutes.
    expect(formatRunDuration(3_599_999, t)).toBe('59分59秒')
    expect(formatRunDuration(3_600_000, t)).toBe('1小时0分0秒')
    expect(formatRunDuration(3_903_000, t)).toBe('1小时5分3秒')
    expect(formatRunDuration(7_261_000, t)).toBe('2小时1分1秒')
  })

  it('formatRunDuration uses the English hour template', () => {
    const t = makeTranslate(en, commonEn)
    expect(formatRunDuration(3_903_000, t)).toBe('1h 5m 3s')
  })

})

describe('ChatView', () => {
  it('renders the aside once in a layer at the top of the Chat frame, which observes no sizes', () => {
    const observed: Element[] = []
    vi.stubGlobal('ResizeObserver', class {
      observe(target: Element): void { observed.push(target) }
      unobserve(): void {}
      disconnect(): void {}
    })
    const h = makeHarness({}, {}, chatSnapshotFixture({ nodes: [user(1, 'hello')] }))
    const view = render(<h.ChatView {...h.props} />)
    const frame = view.container.firstElementChild as HTMLElement
    const layer = frame.querySelector('[data-chat-aside]') as HTMLElement
    expect(layer.parentElement).toBe(frame)
    expect(layer.querySelector('[data-chat-aside-probe]')).not.toBeNull()
    // The layer's stylesheet publishes the gutter; the layer itself measures nothing.
    expect(observed).not.toContain(layer)
    // Transcript updates do not re-render the aside.
    act(() => { h.setSession({ running: true }) })
    expect(h.asideRenders.count).toBe(1)
  })

  it('renders only referenced Nodes without deleting unreferenced Node data', () => {
    const snapshot = chatSnapshotFixture({ nodes: [user(1, 'included'), user(2, 'omitted')] })
    const h = makeHarness({}, {}, snapshot)
    const [included, omitted] = snapshot.order
    if (included === undefined || omitted === undefined) throw new Error('expected two Nodes')
    const groupStore = new ConversationGroupStore<ProcessGroupData>()
    groupStore.prepareAndInstall({
      entries: [{ kind: 'node', key: included as NodeKey }],
      groups: { kind: 'replace', snapshots: [] },
    }, id => snapshot.nodes.get(id))
    h.setGrouped(groupStore)

    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('included')).toBeTruthy()
    expect(view.queryByText('omitted')).toBeNull()
    expect(snapshot.nodes.get(omitted)).toBeDefined()
  })

  it('keeps grouped Node instances mounted across presentation modes and group data updates', () => {
    const snapshot = chatSnapshotFixture({ nodes: [user(1, 'outside'), userInTurn(2, 'inside', 1)] })
    const h = makeHarness({}, {}, snapshot)
    const [outside, inside] = snapshot.order.map(key => ({ kind: 'node' as const, key: key as NodeKey }))
    if (outside === undefined || inside === undefined) throw new Error('expected two Nodes')
    const key = 'process' as GroupKey
    const groupStore = new ConversationGroupStore<ProcessGroupData>()
    const record = { key, data: { turn: 1, closed: false, summary: { counts: [], running: undefined, runningDetail: '' } }, members: [inside] }
    groupStore.prepareAndInstall({
      entries: [outside, { kind: 'group', key }],
      groups: { kind: 'replace', snapshots: [record] },
    }, id => snapshot.nodes.get(id))
    groupStore.publish()
    h.setGrouped(groupStore)
    h.setNodeRenderer((slot, owner) => {
      if (slot !== 'conversation.chat.node' || !('node' in owner)) return null
      const node = owner.node
      return <input aria-label={node.key} defaultValue={node.kind} />
    })
    const view = render(<h.ChatView {...h.props} />)
    const groupHeader = view.container.querySelector<HTMLButtonElement>('[data-chat-group-key] [data-process-activity]')!
    fireEvent.click(groupHeader)
    const input = view.getByRole('textbox', { name: inside.key }) as HTMLInputElement
    const parent = input.closest('[data-chat-group-key]')
    expect(parent).not.toBeNull()
    expect(parent?.tagName).toBe('DIV')
    fireEvent.change(input, { target: { value: 'retained local input' } })
    const observe = vi.spyOn(ResizeObserver.prototype, 'observe')
    for (const mode of ['standard', 'detailed', 'compact'] as const) {
      act(() => { h.setTranscriptView(mode) })
      expect(view.getByRole('textbox', { name: inside.key })).toBe(input)
      expect(input.value).toBe('retained local input')
      expect(input.closest('[data-chat-group-key]')).toBe(parent)
      expect(observe).not.toHaveBeenCalled()
    }
    fireEvent.click(groupHeader)
    expect(groupHeader.getAttribute('aria-expanded')).toBe('false')
    act(() => { h.setTranscriptView('detailed') })
    expect(view.getByRole('textbox', { name: inside.key })).toBe(input)
    act(() => { h.setTranscriptView('compact') })
    expect(view.queryByRole('textbox', { name: inside.key })).toBeNull()
    expect(groupHeader.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(groupHeader)
    expect(view.getByRole('textbox', { name: inside.key })).toBe(input)
    act(() => {
      groupStore.prepareAndInstall({ groups: { kind: 'apply', upserts: [{ ...record, data: { ...record.data, closed: true } }], removes: [] } }, id => snapshot.nodes.get(id))
      groupStore.publish()
    })
    expect(view.getByRole('textbox', { name: inside.key })).toBe(input)
    expect(view.getByRole('textbox', { name: outside.key }).closest('[data-chat-group-key]')).toBeNull()
    act(() => {
      groupStore.clear()
      groupStore.publish()
    })
    expect(view.queryByRole('textbox', { name: inside.key })).toBeNull()
    act(() => { h.setGrouped(groupStore) })
    expect(view.queryByRole('textbox', { name: outside.key })).toBeNull()
  })

  it('expands only the running Turn groups when switching work-details modes', () => {
    const nodes = [
      userInTurn(1, 'old question', 1), reasoningAssistant(2, 'old analysis', 1, 1),
      assistant(3, 'old progress', 1, 2), steering(4, 'old direction', 1),
      reasoningAssistant(5, 'old follow-up analysis', 1, 3), assistant(6, 'old answer', 1, 4),
      userInTurn(8, 'current question', 2), reasoningAssistant(9, 'current analysis', 2, 1),
    ]
    const builder = new ChatSnapshotBuilder()
    const groups = new ConversationGroupStore<ProcessGroupData>()
    const state = new ProcessState()
    const project = (closed: boolean) => installGroupedSnapshot(builder, state, groups, chatSnapshotFixture({
      nodes: closed ? [...nodes, assistant(10, 'current answer', 2, 2)] : nodes,
      turnTimings: new Map([[1, { startTime: 0 }], [2, { startTime: 8_000 }]]),
      turnEnds: new Map(closed ? [[1, 7], [2, 11]] : [[1, 7]]),
    }))
    const h = makeHarness({ chat: project(false) }, { running: true })
    h.setGrouped(groups)
    const view = render(<h.ChatView {...h.props} />)
    const roots = [...view.container.querySelectorAll<HTMLElement>('[data-chat-group-key]')]
    const headers = roots.map(root => root.querySelector<HTMLButtonElement>('[data-process-activity]')!)
    const bodies = roots.map(root => root.querySelector<HTMLElement>('[data-step-process-body]')!)
    expect(roots).toHaveLength(3)
    expect(bodies.map(body => body.hasAttribute('hidden'))).toEqual([true, true, true])
    fireEvent.click(headers[0]!)

    for (const mode of ['standard', 'detailed', 'compact', 'detailed'] as const) {
      act(() => { h.setTranscriptView(mode) })
      expect(bodies.map(body => body.hasAttribute('hidden'))).toEqual([false, true, mode !== 'detailed'])
      expect(headers.map(header => header.closest('[hidden]') !== null)).toEqual([false, false, mode === 'detailed'])
      expect([...view.container.querySelectorAll('[data-chat-group-key]')]).toEqual(roots)
    }

    act(() => { h.set({ chat: project(true), running: false }) })
    const control = view.container.querySelector<HTMLButtonElement>('[data-turn-process="2"]')!
    expect(control.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(control)
    expect(roots[2]!.closest('[hidden]')).toBeNull()
    expect(headers[2]!.closest('[hidden]')).toBeNull()
    expect(bodies[2]!.hasAttribute('hidden')).toBe(true)
    expect(bodies[0]!.hasAttribute('hidden')).toBe(false)
    expect(bodies[1]!.hasAttribute('hidden')).toBe(true)

    act(() => { h.setTranscriptView('verbose') })
    expect(roots.every(root => root.closest('[hidden]') === null)).toBe(true)
    expect(headers.every(header => header.closest('[hidden]') !== null)).toBe(true)
    expect(bodies.every(body => !body.hasAttribute('hidden'))).toBe(true)
    expect(control.disabled).toBe(true)
    expect(control.textContent).toContain(h.props.t('message.turnProcess.took') + formatRunDuration(3_000, h.props.t))
    fireEvent.click(control)
    expect(bodies.every(body => !body.hasAttribute('hidden'))).toBe(true)
    expect([...view.container.querySelectorAll<HTMLElement>('[data-chat-group-key]')]).toEqual(roots)
  })

  it.each(['compact', 'standard', 'detailed', 'verbose'] as const)(
    'defaults %s to completion-time historical presentation without motion', (mode) => {
      const h = makeCompletionHarness(mode)
      const view = render(<h.ChatView {...h.props} />)
      const roots = [...view.container.querySelectorAll<HTMLElement>('[data-chat-group-key]')]
      expect(roots).toHaveLength(2)
      expect(view.container.querySelector('[data-chat-motion]')).toBeNull()
      act(() => { h.complete() })
      expect([...view.container.querySelectorAll('[data-chat-group-key]')]).toEqual(roots)
      expect(roots.map(root => root.hasAttribute('hidden'))).toEqual([mode !== 'verbose', mode !== 'verbose'])
      expect(roots.map(root => root.querySelector('[data-step-process-body]')?.hasAttribute('hidden')))
        .toEqual([mode !== 'verbose', mode !== 'verbose'])
      const control = view.container.querySelector<HTMLButtonElement>('[data-turn-process="2"]')!
      expect(control.disabled).toBe(mode === 'verbose')
      if (mode !== 'verbose') expect(control.getAttribute('aria-expanded')).toBe('false')
      expect(view.getByText('current answer').closest('[hidden]')).toBeNull()
      expect(view.container.querySelector('[data-chat-motion]')).toBeNull()
    },
  )

  it.each(['compact', 'standard', 'detailed', 'verbose'] as const)(
    'keeps only the latest completed Turn expanded with next-input timing in %s', (mode) => {
      const h = makeCompletionHarness(mode, 'next-input')
      const view = render(<h.ChatView {...h.props} />)
      const roots = [...view.container.querySelectorAll<HTMLElement>('[data-chat-group-key]')]
      expect(roots).toHaveLength(2)
      expect(view.container.querySelector('[data-chat-flow][data-chat-motion]')).not.toBeNull()
      act(() => { h.complete() })
      expect([...view.container.querySelectorAll('[data-chat-group-key]')]).toEqual(roots)
      expect(roots[0]!.hasAttribute('hidden')).toBe(mode !== 'verbose')
      expect(roots[1]!.closest('[hidden]')).toBeNull()
      const grouped = mode === 'compact' || mode === 'standard'
      expect(roots[1]!.querySelector('[data-step-process-body]')?.hasAttribute('hidden')).toBe(grouped)
      expect(roots[1]!.querySelector('[data-process-activity]')?.closest('[hidden]') !== null).toBe(!grouped)
      const control = view.container.querySelector<HTMLButtonElement>('[data-turn-process="2"]')!
      expect(control.disabled).toBe(mode === 'verbose')
      if (mode !== 'verbose') expect(control.getAttribute('aria-expanded')).toBe('true')
      expect(view.getByText('current answer').closest('[hidden]')).toBeNull()
    },
  )

  it.each(['compact', 'standard', 'detailed', 'verbose'] as const)(
    'restores the previous Turn to %s history when an ordinary next message is sent', (mode) => {
      const h = makeCompletionHarness(mode, 'next-input')
      const view = render(<h.ChatView {...h.props} />)
      act(() => { h.complete() })
      const previous = view.container.querySelector<HTMLElement>('[data-chat-group-key][data-chat-turn="2"]')!
      const control = view.container.querySelector<HTMLButtonElement>('[data-turn-process="2"]')!
      expect(previous.closest('[hidden]')).toBeNull()
      act(() => { h.sendNext() })
      expect(view.getByText('next question')).toBeTruthy()
      expect(previous.hasAttribute('hidden')).toBe(mode !== 'verbose')
      if (mode !== 'verbose') expect(control.getAttribute('aria-expanded')).toBe('false')
      act(() => { h.startNext() })
      expect(view.getAllByText('next question')).toHaveLength(1)
      expect(view.container.querySelector('[data-submission-echo]')).toBeNull()
      expect(view.container.querySelector('[data-chat-group-key][data-chat-turn="2"]')).toBe(previous)
      expect(previous.hasAttribute('hidden')).toBe(mode !== 'verbose')
      expect(previous.querySelector('[data-step-process-body]')?.hasAttribute('hidden')).toBe(mode !== 'verbose')
      expect(view.getByText('current answer').closest('[hidden]')).toBeNull()
    },
  )

  it.each(['compact', 'standard', 'detailed'] as const)(
    'retains manual open and closed choices when the latest %s Turn becomes history', (mode) => {
      const h = makeCompletionHarness(mode, 'next-input')
      const view = render(<h.ChatView {...h.props} />)
      act(() => { h.complete() })
      const root = view.container.querySelector<HTMLElement>('[data-chat-group-key][data-chat-turn="2"]')!
      const control = view.container.querySelector<HTMLButtonElement>('[data-turn-process="2"]')!
      expect(control.getAttribute('aria-expanded')).toBe('true')
      fireEvent.click(control)
      expect(control.getAttribute('aria-expanded')).toBe('false')
      expect(root.getAttribute('hidden')).toBe('until-found')
      act(() => { h.setSession({ running: false }) })
      expect(root.getAttribute('hidden')).toBe('until-found')
      fireEvent.click(control)
      expect(control.getAttribute('aria-expanded')).toBe('true')
      expect(root.closest('[hidden]')).toBeNull()
      act(() => { h.sendNext() })
      expect(control.getAttribute('aria-expanded')).toBe('true')
      expect(root.closest('[hidden]')).toBeNull()
      act(() => { h.startNext() })
      expect(view.container.querySelector('[data-chat-group-key][data-chat-turn="2"]')).toBe(root)
      expect(control.getAttribute('aria-expanded')).toBe('true')
      expect(root.closest('[hidden]')).toBeNull()
    },
  )

  it.each(['compact', 'standard', 'detailed', 'verbose'] as const)(
    'restores %s completion-time presentation immediately when timing changes', (mode) => {
      const h = makeCompletionHarness(mode, 'next-input')
      const view = render(<h.ChatView {...h.props} />)
      act(() => { h.complete() })
      const root = view.container.querySelector<HTMLElement>('[data-chat-group-key][data-chat-turn="2"]')!
      const control = view.container.querySelector<HTMLButtonElement>('[data-turn-process="2"]')!
      expect(root.closest('[hidden]')).toBeNull()
      act(() => { h.setCollapseTiming('completion') })
      expect(view.container.querySelector('[data-chat-motion]')).toBeNull()
      expect(view.container.querySelector('[data-chat-group-key][data-chat-turn="2"]')).toBe(root)
      expect(root.hasAttribute('hidden')).toBe(mode !== 'verbose')
      expect(root.querySelector('[data-step-process-body]')?.hasAttribute('hidden')).toBe(mode !== 'verbose')
      if (mode !== 'verbose') expect(control.getAttribute('aria-expanded')).toBe('false')
      expect(view.getByText('current answer').closest('[hidden]')).toBeNull()
    },
  )

  // jsdom applies no CSS, so the cap is observed through the class that carries `max-height`; the fold
  // animation measures the body in the commit that closes it.
  const uncapped = (body: HTMLElement): boolean => body.className.includes('expandedBody')

  it.each(['compact', 'standard'] as const)(
    'closes a reader-opened running %s group from its height cap with next-input timing', (mode) => {
      const h = makeCompletionHarness(mode, 'next-input')
      const view = render(<h.ChatView {...h.props} />)
      const root = view.container.querySelector<HTMLElement>('[data-chat-group-key][data-chat-turn="2"]')!
      const header = root.querySelector<HTMLButtonElement>('[data-process-activity]')!
      const body = root.querySelector<HTMLElement>('[data-step-process-body]')!
      fireEvent.click(header)
      expect(body.hasAttribute('hidden')).toBe(false)
      expect(uncapped(body)).toBe(false)
      fireEvent.click(header)
      expect(header.getAttribute('aria-expanded')).toBe('false')
      expect(body.hasAttribute('hidden')).toBe(true)
      expect(uncapped(body)).toBe(false)
    },
  )

  it('closes flat Detailed rows at full height and a reader-opened historical group from its cap', () => {
    const h = makeCompletionHarness('detailed', 'next-input')
    const view = render(<h.ChatView {...h.props} />)
    act(() => { h.complete() })
    const root = view.container.querySelector<HTMLElement>('[data-chat-group-key][data-chat-turn="2"]')!
    const header = root.querySelector<HTMLButtonElement>('[data-process-activity]')!
    const body = root.querySelector<HTMLElement>('[data-step-process-body]')!
    expect(body.hasAttribute('hidden')).toBe(false)
    expect(uncapped(body)).toBe(true)
    act(() => { h.sendNext() })
    act(() => { h.startNext() })
    expect(body.hasAttribute('hidden')).toBe(true)
    expect(uncapped(body)).toBe(true)
    fireEvent.click(view.container.querySelector<HTMLButtonElement>('[data-turn-process="2"]')!)
    fireEvent.click(header)
    expect(body.hasAttribute('hidden')).toBe(false)
    expect(uncapped(body)).toBe(false)
    fireEvent.click(header)
    expect(body.hasAttribute('hidden')).toBe(true)
    expect(uncapped(body)).toBe(false)
  })

  it.each([
    { initialHeight: 200, closed: true },
    { initialHeight: 600, closed: true },
    { initialHeight: 600, closed: false },
  ])('opens and follows a $initialHeight px process group with closed=$closed', ({ initialHeight, closed }) => {
    const observers = new Set<Observer>()
    class Observer implements ResizeObserver {
      readonly targets = new Set<Element>()
      constructor(readonly callback: ResizeObserverCallback) { observers.add(this) }
      observe(target: Element): void { this.targets.add(target) }
      unobserve(target: Element): void { this.targets.delete(target) }
      disconnect(): void { observers.delete(this) }
    }
    vi.stubGlobal('ResizeObserver', Observer)
    const snapshot = chatSnapshotFixture({ nodes: [user(1, 'inside')] })
    const h = makeHarness({}, {}, snapshot)
    const key = 'observed-process' as GroupKey
    const groups = new ConversationGroupStore<ProcessGroupData>()
    const group: GroupSnapshot<ProcessGroupData> = {
      key, members: [{ kind: 'node', key: snapshot.order[0] as NodeKey }],
      data: { turn: 1, closed, summary: { counts: [], running: undefined, runningDetail: '' } },
    }
    groups.prepareAndInstall({
      entries: [{ kind: 'group', key }],
      groups: { kind: 'replace', snapshots: [group] },
    }, key => snapshot.nodes.get(key))
    h.setGrouped(groups)
    const view = render(<h.ChatView {...h.props} />)
    const header = view.container.querySelector<HTMLButtonElement>('[data-process-activity]')!
    const body = view.container.querySelector<HTMLElement>('[data-step-process-body]')!
    let reads = 0
    let top = 0
    let height = initialHeight
    let animatedTop: number | null = null
    const scrollTo = vi.fn((options: ScrollToOptions) => {
      if (options.behavior === 'smooth') animatedTop = options.top ?? top
      else { animatedTop = null; top = options.top ?? top }
    })
    const finishScroll = (): void => {
      top = animatedTop ?? top
      animatedTop = null
      fireEvent.scroll(body)
      fireEvent(body, new Event('scrollend'))
    }
    Object.defineProperties(body, {
      scrollTop: { get: () => { reads++; return top }, set: (value: number) => { top = value } },
      clientHeight: { get: () => { reads++; return 200 } },
      scrollHeight: { get: () => { reads++; return height } },
      scrollTo: { value: scrollTo },
    })

    fireEvent.click(header)
    expect(reads).toBe(0)
    const observer = [...observers].find(observer => observer.targets.has(body))!
    expect(observer).toBeDefined()
    act(() => { observer.callback([], observer) })
    expect(top).toBe(closed ? 0 : initialHeight - 200)
    expect(body.hasAttribute('data-scroll-up')).toBe(!closed && initialHeight > 200)
    expect(body.hasAttribute('data-scroll-down')).toBe(closed && initialHeight > 200)

    height = 800
    act(() => { observer.callback([], observer) })
    finishScroll()
    expect(top).toBe(closed ? 0 : 600)

    top = 400
    fireEvent.scroll(body)
    expect(body.hasAttribute('data-scroll-up')).toBe(true)
    expect(body.hasAttribute('data-scroll-down')).toBe(true)
    height = 1_000
    act(() => { observer.callback([], observer) })
    expect(top).toBe(400)

    top = 800
    fireEvent.scroll(body)
    height = 1_200
    act(() => { observer.callback([], observer) })
    finishScroll()
    expect(top).toBe(1_000)
    expect(body.hasAttribute('data-scroll-down')).toBe(false)

    height = 1_400
    act(() => { observer.callback([], observer) })
    expect(animatedTop).toBe(1_200)
    const beforeNestedEnd = reads
    fireEvent(body.firstElementChild!, new Event('scrollend', { bubbles: true }))
    expect(reads).toBe(beforeNestedEnd)
    // Find/focus can reposition the body without firing its input handlers.
    top = 900
    animatedTop = null
    const requests = scrollTo.mock.calls.length
    finishScroll()
    expect(animatedTop).toBeNull()
    expect(scrollTo).toHaveBeenCalledTimes(requests)
    height = 1_600
    act(() => { observer.callback([], observer) })
    expect(top).toBe(900)
    expect(scrollTo).toHaveBeenCalledTimes(requests)
    const measured = reads
    fireEvent.click(header)
    expect(reads).toBe(measured)
    expect(observers.has(observer)).toBe(false)

    height = 1_400
    fireEvent.click(header)
    expect(reads).toBe(measured)
    const reopened = [...observers].find(observer => observer.targets.has(body))!
    act(() => { reopened.callback([], reopened) })
    expect(top).toBe(closed ? 0 : 1_200)
    expect(body.hasAttribute('data-scroll-down')).toBe(closed)

    top = 400
    fireEvent.scroll(body)
    act(() => {
      groups.prepareAndInstall({ groups: { kind: 'apply', removes: [], upserts: [{
        ...group, data: { ...group.data, closed: true },
      }] } }, key => snapshot.nodes.get(key))
      groups.publish()
    })
    expect(top).toBe(400)
    expect(observers.has(reopened)).toBe(true)
    height = 1_600
    act(() => { reopened.callback([], reopened) })
    expect(top).toBe(400)
    fireEvent.click(header)
    fireEvent.click(header)
    const historical = [...observers].find(observer => observer.targets.has(body))!
    act(() => { historical.callback([], historical) })
    expect(top).toBe(0)

    top = 300
    fireEvent.scroll(body)
    fireEvent.click(header)
    fireEvent(body, new Event('beforematch'))
    const found = [...observers].find(observer => observer.targets.has(body))!
    act(() => { found.callback([], found) })
    expect(top).toBe(300)
  })

  it('does not recalculate settled group titles when work-details mode changes', () => {
    const snapshot = chatSnapshotFixture({ nodes: Array.from({ length: 41 }, (_, index) => user(index + 1, `member ${index}`)) })
    const h = makeHarness({}, {}, snapshot)
    const groupStore = new ConversationGroupStore<ProcessGroupData>()
    const groups = snapshot.order.map((nodeKey, index): GroupSnapshot<ProcessGroupData> => ({
      key: `settled-${index}` as GroupKey,
      data: {
        turn: 1, closed: index < 40,
        summary: { counts: [], running: index < 40 ? undefined : 'commands', runningDetail: index < 40 ? '' : 'pwd' },
      },
      members: [{ kind: 'node', key: nodeKey as NodeKey }],
    }))
    groupStore.prepareAndInstall({
      entries: groups.map(group => ({ kind: 'group', key: group.key })),
      groups: { kind: 'replace', snapshots: groups },
    }, key => snapshot.nodes.get(key))
    h.setGrouped(groupStore)
    const translate = vi.fn(h.props.t)
    h.props.t = translate
    const view = render(<h.ChatView {...h.props} />)
    const allHeaders = [...view.container.querySelectorAll('[data-process-activity]')]
    const headers = allHeaders.slice(0, 40)
    expect(headers).toHaveLength(40)
    const titles = headers.map(header => header.textContent)

    for (const mode of ['standard', 'detailed', 'compact'] as const) {
      translate.mockClear()
      act(() => { h.setTranscriptView(mode) })
      expect(translate.mock.calls.filter(([key]) => key === 'message.stepProcess.thinking')).toHaveLength(0)
      expect([...view.container.querySelectorAll('[data-process-activity]')]).toEqual(allHeaders)
      expect(headers.map(header => header.textContent)).toEqual(titles)
      const liveLabel = h.props.t('message.stepProcess.commands')
      expect(allHeaders[40]?.textContent).toBe(mode === 'compact' ? liveLabel
        : `${liveLabel}${h.props.t('message.turnProcess.separator')}pwd`)
    }
    const running = groups[40]!
    act(() => {
      groupStore.prepareAndInstall({ groups: { kind: 'apply', removes: [], upserts: [{
        ...running, data: { ...running.data, closed: true },
      }] } }, key => snapshot.nodes.get(key))
      groupStore.publish()
    })
    translate.mockClear()
    act(() => { h.setTranscriptView('standard') })
    expect(translate.mock.calls.filter(([key]) => key.startsWith('message.stepProcess.'))).toHaveLength(0)
  })

  it.each([
    { counts: [], title: '正在分析请求' },
    { counts: [{ kind: 'context', count: 2 }], title: '正在分析请求' },
    { counts: [{ kind: 'read', count: 3 }, { kind: 'search', count: 1 }], title: '已读取文件并搜索代码，正在思考下一步' },
    {
      counts: [{ kind: 'read', count: 3 }, { kind: 'search', count: 2 }, { kind: 'write', count: 1 }, { kind: 'commands', count: 1 }],
      title: '已读取文件，已搜索代码，已写入文件等，正在思考下一步',
    },
  ] as const)('titles a running group without a live tool from its completed work: $title', ({ counts, title }) => {
    const snapshot = chatSnapshotFixture({ nodes: [user(1, 'inside')] })
    const h = makeHarness({}, {}, snapshot)
    const key = 'thinking-process' as GroupKey
    const groups = new ConversationGroupStore<ProcessGroupData>()
    groups.prepareAndInstall({
      entries: [{ kind: 'group', key }],
      groups: { kind: 'replace', snapshots: [{
        key, members: [{ kind: 'node', key: snapshot.order[0] as NodeKey }],
        data: { turn: 1, closed: false, summary: { counts, running: undefined, runningDetail: 'weighing results' } },
      }] },
    }, key => snapshot.nodes.get(key))
    h.setGrouped(groups)
    h.setTranscriptView('compact')
    const view = render(<h.ChatView {...h.props} />)
    const header = view.container.querySelector<HTMLButtonElement>('[data-process-activity]')!
    expect(header.getAttribute('data-process-activity')).toBe('thinking')
    expect(header.textContent).toBe(title)
    act(() => { h.setTranscriptView('standard') })
    expect(header.textContent).toBe(`${title}${h.props.t('message.turnProcess.separator')}weighing results`)
  })

  it('holds the completed-work thinking title for its minimum time when a tool starts', () => {
    vi.useFakeTimers()
    try {
      const snapshot = chatSnapshotFixture({ nodes: [user(1, 'inside')] })
      const h = makeHarness({}, {}, snapshot)
      const key = 'thinking-then-tool' as GroupKey
      const groups = new ConversationGroupStore<ProcessGroupData>()
      const install = (summary: ProcessGroupData['summary']): void => {
        groups.prepareAndInstall({
          entries: [{ kind: 'group', key }],
          groups: { kind: 'replace', snapshots: [{
            key, members: [{ kind: 'node', key: snapshot.order[0] as NodeKey }], data: { turn: 1, closed: false, summary },
          }] },
        }, key => snapshot.nodes.get(key))
        groups.publish()
      }
      install({ counts: [{ kind: 'read', count: 1 }], running: undefined, runningDetail: '' })
      h.setGrouped(groups)
      h.setTranscriptView('compact')
      const view = render(<h.ChatView {...h.props} />)
      const header = view.container.querySelector<HTMLButtonElement>('[data-process-activity]')!
      expect(header.textContent).toBe('已读取文件，正在思考下一步')
      act(() => { install({ counts: [{ kind: 'read', count: 1 }, { kind: 'commands', count: 1 }], running: 'commands', runningDetail: 'pwd' }) })
      expect(header.textContent).toBe('已读取文件，正在思考下一步')
      act(() => { vi.advanceTimersByTime(150) })
      expect(header.textContent).toBe('正在运行命令')
    } finally {
      vi.useRealTimers()
    }
  })

  it('passes independently keyed group parts to business Node renderers', () => {
    const snapshot = chatSnapshotFixture({ nodes: [assistant(1, 'answer')] })
    const h = makeHarness({}, {}, snapshot)
    const nodeKey = snapshot.order.find(key => snapshot.nodes.get(key)?.kind === 'assistant-step') as NodeKey
    const key = 'parts' as GroupKey
    const groupStore = new ConversationGroupStore<ProcessGroupData>()
    groupStore.prepareAndInstall({
      entries: [{ kind: 'group', key }, { kind: 'node', key: nodeKey, groupPart: 'response' }],
      groups: { kind: 'replace', snapshots: [{ key, data: { turn: 1, closed: false, summary: { counts: [], running: undefined, runningDetail: '' } }, members: [{ kind: 'node', key: nodeKey, groupPart: 'reasoning' }] }] },
    }, id => snapshot.nodes.get(id))
    h.setGrouped(groupStore)
    h.setNodeRenderer((slot, owner) => {
      if (slot !== 'conversation.chat.node' || !('node' in owner)) return null
      return <span>{owner.groupPart}</span>
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('reasoning').closest('[data-chat-group-key]')).not.toBeNull()
    expect(view.getByText('response').closest('[data-chat-group-key]')).toBeNull()
    const anchors = [...view.container.querySelectorAll('[data-chat-group-part]')]
      .map(element => element.getAttribute('data-chat-flow-key'))
    expect(new Set(anchors).size).toBe(2)
    expect([...view.container.querySelectorAll('[data-chat-group-part]')]
      .map(element => element.getAttribute('data-chat-node-key'))).toEqual([nodeKey, nodeKey])
  })

  it('rebinds grouped members when registry rebuilding replaces the Node store', () => {
    const snapshot = chatSnapshotFixture({ nodes: [user(1, 'before rebuild')] })
    const h = makeHarness({}, {}, snapshot)
    const key = 'retained-group' as GroupKey
    const members = snapshot.order.map(id => ({ kind: 'node' as const, key: id as NodeKey }))
    const groups = new ConversationGroupStore<ProcessGroupData>()
    groups.prepareAndInstall({
      entries: [{ kind: 'group', key }],
      groups: { kind: 'replace', snapshots: [{ key, data: { turn: 1, closed: false, summary: { counts: [], running: undefined, runningDetail: '' } }, members }] },
    }, id => snapshot.nodes.get(id))
    groups.publish()
    h.setGrouped(groups)
    const view = render(<h.ChatView {...h.props} />)
    const original = view.getByText('before rebuild').closest('[data-chat-anchor-key]')
    const builder = new ChatSnapshotBuilder()
    const replacement = builder.replace({ nodes: snapshot.nodes.values(), timeline: snapshot.timeline })
    act(() => { h.set({ chat: replacement }) })
    const current = replacement.nodes.get(members[0]!.key) as ChatNode<'user'>
    act(() => {
      builder.apply({
        upserts: [{ ...current, data: { ...current.data, content: [{ type: 'text', text: 'after rebuild' }] } }],
        timeline: snapshot.timeline,
      })
      builder.publish()
    })
    expect(view.queryByText('before rebuild')).toBeNull()
    expect(view.getByText('after rebuild').closest('[data-chat-anchor-key]')).toBe(original)
    expect(groups.groupSource(key).getSnapshot()?.members).toBe(members)
  })

  it('leaves the turn rail unrendered when an unrelated Chat update commits', () => {
    const snapshot = chatSnapshotFixture({
      nodes: [
        userInTurn(1, 'first prompt', 1),
        assistant(2, 'first response', 1),
        userInTurn(4, 'second prompt', 2),
        assistant(5, 'second response', 2),
      ],
      turnEnds: new Map([[1, 3], [2, 6]]),
    })
    const h = makeHarness({}, {}, snapshot)
    // The rail asks for its own accessible name once per render, so counting
    // that key counts renders without reaching into the component.
    let railRenders = 0
    const translate = h.props.t
    const counting = ((key: string, vars?: Record<string, unknown>) => {
      if (key === 'chat.turnNavigation.label') railRenders += 1
      return (translate as (k: string, v?: Record<string, unknown>) => string)(key, vars)
    }) as ChatViewSlotProps['t']
    render(<h.ChatView {...h.props} t={counting} />)
    const afterMount = railRenders
    expect(afterMount).toBeGreaterThan(0)

    act(() => { h.setTranscriptView('compact') })

    expect(railRenders).toBe(afterMount)
  })

  it('projects loaded turns into prompt and response navigation previews', async () => {
    const snapshot = chatSnapshotFixture({
      nodes: [
        userInTurn(1, 'first prompt', 1),
        assistant(2, 'first response', 1),
        userInTurn(4, 'second prompt', 2),
        assistant(5, 'second response', 2),
      ],
      turnEnds: new Map([[1, 3], [2, 6]]),
    })
    expect(snapshot.navigation.items()).toEqual([
      { turn: 1, anchorKey: 'fixture:user:1', prompt: 'first prompt', response: 'first response' },
      { turn: 2, anchorKey: 'fixture:user:4', prompt: 'second prompt', response: 'second response' },
    ])
    const h = makeHarness({}, {}, snapshot)
    const view = render(<h.ChatView {...h.props} />)
    const navigation = view.getByRole('navigation', { name: '轮次导航' })
    const first = await view.findByRole('button', { name: '跳转到第 1 轮' })
    expect(within(navigation).getAllByRole('button').map(mark => mark.getAttribute('aria-label'))).toEqual([
      '跳转到第 1 轮', '跳转到第 2 轮',
    ])
    const second = view.getByRole('button', { name: '跳转到第 2 轮' })
    expect(second.getAttribute('aria-current')).toBe('true')
    fireEvent.focus(first)
    const preview = view.getByRole('tooltip')
    expect(preview.textContent).toContain('first prompt')
    expect(preview.textContent).toContain('first response')
  })

  it('returns focus to the transcript only when the focused rail becomes hidden', async () => {
    const h = makeHarness({ nodes: [userInTurn(1, 'first prompt', 1), userInTurn(2, 'second prompt', 2)] })
    const view = render(<h.ChatView {...h.props} />)
    const rail = view.getByRole('navigation')
    const mark = await view.findByRole('button', { name: '跳转到第 1 轮' })
    act(() => { mark.focus(); mark.blur() })
    expect(document.activeElement).toBe(document.body)

    act(() => {
      mark.focus()
      rail.style.display = 'none'
      mark.blur()
    })
    expect(document.activeElement?.contains(view.getByText('second prompt'))).toBe(true)
    expect(document.activeElement).not.toBe(document.body)
  })

  it('jumps to a turn anchor and reflows stable marks after an older page arrives', async () => {
    const later = [
      userInTurn(4, 'second prompt', 2), assistant(5, 'second response', 2),
      userInTurn(7, 'third prompt', 3), assistant(8, 'third response', 3),
    ]
    const h = makeHarness({ nodes: later }, { hasMore: true })
    const view = render(<h.ChatView {...h.props} />)
    const second = await view.findByRole('button', { name: '跳转到第 2 轮' })

    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
    const metrics = installScrollMetrics(scroller, 1_000, 300)
    metrics.setLayout(1_000, 700)
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 300 } as DOMRect)
    const secondRow = view.container.querySelector('[data-chat-flow-key="fixture:user:4"]') as HTMLElement
    vi.spyOn(secondRow, 'getBoundingClientRect').mockReturnValue({ top: -500, bottom: -440 } as DOMRect)
    fireEvent.click(second)
    expect(scroller.scrollTop).toBe(176)
    expect(second.getAttribute('aria-current')).toBe('true')

    act(() => {
      h.setChat({
        nodes: [userInTurn(1, 'first prompt', 1), assistant(2, 'first response', 1), ...later],
        turnTimings: new Map([[1, { startTime: 1_000 }], [2, { startTime: 4_000 }], [3, { startTime: 7_000 }]]),
      })
    })
    const movedSecond = view.getByRole('button', { name: '跳转到第 2 轮' })
    expect(movedSecond).toBe(second)
    expect(within(view.getByRole('navigation')).getAllByRole('button').map(mark => mark.getAttribute('aria-label'))).toEqual([
      '跳转到第 1 轮', '跳转到第 2 轮', '跳转到第 3 轮',
    ])
  })

  it('extends the rail with unloaded outline turns, pages on click, and falls back when nothing lands', async () => {
    const later = [userInTurn(8, 'third prompt', 3), assistant(9, 'third response', 3)]
    const h = makeHarness({ nodes: later }, { hasMore: true })
    h.setOutline([
      { turn: 1, seq: 0, prompt: 'first prompt from outline', response: 'first answer from outline' },
      { turn: 2, seq: 4, prompt: 'second prompt from outline', response: '' },
      { turn: 3, seq: 8, prompt: 'third prompt', response: 'third response' },
    ])
    const view = render(<h.ChatView {...h.props} />)
    const first = await view.findByRole('button', { name: '加载并跳转到第 1 轮' })
    view.getByRole('button', { name: '加载并跳转到第 2 轮' })
    const third = view.getByRole('button', { name: '跳转到第 3 轮' })
    expect(third.getAttribute('aria-current')).toBe('true')
    fireEvent.focus(first)
    // An unloaded turn previews both sides from the outline.
    expect(view.getByRole('tooltip').textContent).toContain('first prompt from outline')
    expect(view.getByRole('tooltip').textContent).toContain('first answer from outline')

    fireEvent.click(first)
    expect(h.loadThrough).toHaveBeenCalledWith(0)
    expect(first.getAttribute('aria-busy')).toBe('true')

    // The fake loader never delivers rows: settlement repages once for the
    // unmoved head, then lands on the nearest rendered turn and un-busies.
    await waitFor(() => { expect(first.getAttribute('aria-busy')).toBeNull() })
    expect(h.loadThrough.mock.calls).toEqual([[0], [0]])
    expect(view.getByRole('button', { name: '跳转到第 3 轮' }).getAttribute('aria-current')).toBe('true')
  })

  it('uses a known turn landing without hit testing or consuming rail scroll as transcript input', async () => {
    const original = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint')
    const hitTest = vi.fn((): Element[] => [])
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: hitTest })
    try {
      const h = makeHarness({ nodes: [
        userInTurn(1, 'first', 1), assistant(2, 'first answer', 1),
        userInTurn(4, 'second', 2), assistant(5, 'second answer', 2),
      ] })
      const view = render(<h.ChatView {...h.props} />)
      const first = await view.findByRole('button', { name: '跳转到第 1 轮' })
      const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
      installScrollMetrics(scroller, 1_500, 300)
      const row = view.container.querySelector('[data-chat-anchor-key="fixture:user:1"]') as HTMLElement
      vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 300))
      vi.spyOn(row, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 100 - scroller.scrollTop, 800, 40))
      readerScroll(scroller, 600)
      scroller.scrollTop = 500
      fireEvent.scroll(scroller)
      hitTest.mockClear()

      fireEvent.click(first)
      fireEvent.scroll(scroller)
      fireEvent(scroller, new Event('scrollend'))
      const rail = view.getByRole('navigation').firstElementChild as HTMLElement
      fireEvent.scroll(rail)
      fireEvent(rail, new Event('scrollend', { bubbles: true }))

      expect(scroller.scrollTop).toBe(76)
      expect(first.getAttribute('aria-current')).toBe('true')
      expect(hitTest).not.toHaveBeenCalled()
    } finally {
      if (original === undefined) Reflect.deleteProperty(document, 'elementsFromPoint')
      else Object.defineProperty(document, 'elementsFromPoint', original)
    }
  })

  it('a jump from the pinned tail releases bottom ownership so the follow snap cannot cancel it', async () => {
    const later = [userInTurn(8, 'third prompt', 3), assistant(9, 'third response', 3)]
    const h = makeHarness({ nodes: later }, { hasMore: true })
    h.setOutline([
      { turn: 1, seq: 0, prompt: 'first prompt', response: '' },
      { turn: 3, seq: 8, prompt: 'third prompt', response: '' },
    ])
    let releaseJump: (() => void) | undefined
    h.loadThrough.mockImplementation(() => new Promise<void>((resolve) => { releaseJump = resolve }))
    const view = render(<h.ChatView {...h.props} />)
    // Pinned to the tail on open: the back-to-bottom control is absent.
    expect(view.queryByRole('button', { name: '回到底部' })).toBeNull()

    const first = await view.findByRole('button', { name: '加载并跳转到第 1 轮' })
    fireEvent.click(first)
    // The click itself leaves the tail...
    expect(view.getByRole('button', { name: '回到底部' })).toBeTruthy()
    // ...so a non-reader scroll delivery at the floor (the first prepend's
    // compensation fires one) no longer snaps to the tail and cancel the jump.
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLElement
    fireEvent.scroll(scroller)
    expect(first.getAttribute('aria-busy')).toBe('true')
    await act(async () => { releaseJump?.() })
  })

  it('keeps the history start marker across remounts from the Session fact', () => {
    const h = makeHarness({ nodes: [user(1, 'prompt'), assistant(2, 'answer')] }, {
      hasMore: false, historyWasPartial: true,
    })
    const first = render(<h.ChatView {...h.props} />)
    expect(first.getByRole('button', { name: '已到会话开头' }).hasAttribute('disabled')).toBe(true)
    first.unmount()
    const second = render(<h.ChatView {...h.props} />)
    expect(second.getByRole('button', { name: '已到会话开头' }).hasAttribute('disabled')).toBe(true)
    act(() => { h.setSession({ historyWasPartial: false }) })
    expect(second.queryByRole('button', { name: '已到会话开头' })).toBeNull()
  })

  it('holds a jump issued while a plain pull owns the pager and resumes it when the pull settles', async () => {
    const later = [userInTurn(8, 'third prompt', 3), assistant(9, 'third response', 3)]
    const h = makeHarness({ nodes: later }, { hasMore: true, loadingOlder: true })
    h.setOutline([
      { turn: 1, seq: 0, prompt: 'first prompt', response: '' },
      { turn: 3, seq: 8, prompt: 'third prompt', response: '' },
    ])
    const view = render(<h.ChatView {...h.props} />)
    const first = await view.findByRole('button', { name: '加载并跳转到第 1 轮' })
    fireEvent.click(first)
    // The session-side guard refuses the busy-pager jump instantly, yet the
    // mark stays busy instead of degrading to the nearest loaded turn.
    await act(async () => {})
    expect(h.loadThrough.mock.calls).toEqual([[0]])
    expect(first.getAttribute('aria-busy')).toBe('true')

    // The plain pull settles: the flip re-settles the jump, which repages.
    act(() => { h.setSession({ loadingOlder: false }) })
    await waitFor(() => { expect(first.getAttribute('aria-busy')).toBeNull() })
    expect(h.loadThrough.mock.calls).toEqual([[0], [0]])
  })

  it('scrolls the fixed-pitch rail inside its frame with gradient fades at the scrollable ends', async () => {
    const h = makeHarness(
      { nodes: [userInTurn(8, 'latest prompt', 60), assistant(9, 'latest response', 60)] },
      { hasMore: true },
    )
    h.setOutline(Array.from({ length: 60 }, (_, index) => ({
      turn: index + 1,
      seq: index * 4,
      prompt: `p${String(index + 1)}`,
      response: '',
    })))
    const view = render(<h.ChatView {...h.props} />)
    const nav = view.getByRole('navigation', { name: '轮次导航' })
    const scroller = nav.querySelector('[class*="scroller"]') as HTMLElement
    const latest = await within(nav).findByRole('button', { name: '跳转到第 60 轮' })
    expect(scroller.scrollTop).toBe(302)
    expect(within(nav).getAllByRole('button').length).toBeLessThan(60)
    expect(latest.getAttribute('aria-current')).toBe('true')
    scroller.scrollTop = 0
    fireEvent.scroll(scroller)
    expect(scroller.className).toContain('fadeBottom')
    expect(scroller.className).not.toContain('fadeTop')

    scroller.scrollTop = 150
    fireEvent.scroll(scroller)
    expect(scroller.className).toContain('fadeTop')
    expect(scroller.className).toContain('fadeBottom')
    fireEvent.pointerMove(within(nav).getByRole('button', { name: '加载并跳转到第 25 轮' }))
    expect(view.getByRole('tooltip').textContent).toContain('p25')
  })

  it('lands a jump on its turn once the paged rows commit', async () => {
    const later = [userInTurn(8, 'third prompt', 3), assistant(9, 'third response', 3)]
    const h = makeHarness({ nodes: later }, { hasMore: true })
    h.setOutline([
      { turn: 1, seq: 0, prompt: 'first prompt', response: '' },
      { turn: 3, seq: 8, prompt: 'third prompt', response: '' },
    ])
    let releaseJump: (() => void) | undefined
    h.loadThrough.mockImplementation(() => new Promise<void>((resolve) => { releaseJump = resolve }))
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
    installScrollMetrics(scroller, 1_000, 300)
    scroller.scrollTop = 700
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.chatAnchorKey === 'fixture:user:0') {
        const top = 100 - scroller.scrollTop
        return { top, bottom: top + 40 } as DOMRect
      }
      return { top: 0, bottom: 300 } as DOMRect
    })

    fireEvent.click(await view.findByRole('button', { name: '加载并跳转到第 1 轮' }))
    expect(h.loadThrough).toHaveBeenCalledWith(0)

    // The paged window commits: turn 1's rows and rail item enter the snapshot.
    act(() => {
      h.setChat({
        nodes: [userInTurn(0, 'first prompt', 1), assistant(1, 'first response', 1), ...later],
        turnTimings: new Map([[1, { startTime: 1_000 }], [3, { startTime: 8_000 }]]),
      })
    })
    const first = view.getByRole('button', { name: '跳转到第 1 轮' })
    expect(first.getAttribute('aria-current')).toBe('true')
    expect(scroller.scrollTop).toBe(76)
    // The mark stays busy until the jump settles: the loader's completion
    // runs the final landing correction after the load-earlier button leaves.
    expect(first.getAttribute('aria-busy')).toBe('true')
    await act(async () => { releaseJump?.() })
    await waitFor(() => { expect(first.getAttribute('aria-busy')).toBeNull() })
    expect(first.getAttribute('aria-current')).toBe('true')
    expect(scroller.scrollTop).toBe(76)
  })

  it('hands a windowless tool result to the Tool seat with an empty tool name', () => {
    const h = makeHarness({
      nodes: [{ ...toolResult(3, 'w1'), call: null }],
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByTestId('tool-seat-w1')).toBeTruthy()
    expect(h.toolOwners[0]).toMatchObject({ callId: 'w1', toolName: '' })
  })

  it('prepend keeps the reader\'s latest pending-request scroll position anchored', async () => {
    const h = makeHarness(
      { nodes: [user(9, 'first visible'), user(10, 'next visible')] },
      { hasMore: true },
    )
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
    const first = view.container.querySelector('[data-chat-flow-key="fixture:user:9"]') as HTMLDivElement
    const next = view.container.querySelector('[data-chat-flow-key="fixture:user:10"]') as HTMLDivElement
    let firstTop = 100
    let nextTop = 300
    vi.spyOn(scroller, 'getBoundingClientRect').mockImplementation(
      () => ({ top: 0, bottom: 200 } as DOMRect),
    )
    vi.spyOn(first, 'getBoundingClientRect').mockImplementation(
      () => ({ top: firstTop, bottom: firstTop + 40 } as DOMRect),
    )
    vi.spyOn(next, 'getBoundingClientRect').mockImplementation(
      () => ({ top: nextTop, bottom: nextTop + 40 } as DOMRect),
    )
    Object.defineProperty(scroller, 'scrollHeight', { value: 800, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 200, writable: true })
    readerScroll(scroller, 50)
    fireEvent.click(view.getByText('加载更早'))
    await historyFrame()
    // The reader moves after the request starts; this, not the click-time
    // row, is the intent the arriving page must preserve.
    firstTop = -200
    nextTop = 60
    readerScroll(scroller, 90)
    act(() => { h.prepareOlder(() => {
      Object.defineProperty(scroller, 'scrollHeight', { value: 1300, writable: true })
      nextTop = 560
      h.set({ nodes: [assistant(2, 'older'), user(9, 'first visible'), user(10, 'next visible')] })
    }) })
    await historyFrame()
    expect(h.consumeOlder).toHaveBeenCalledOnce()
    expect(scroller.scrollTop).toBe(590) // latest 90 + the anchored row's 500px prepend shift
  })

  it.each([
    { mode: 'compact', anchor: 'group' }, { mode: 'standard', anchor: 'group' },
    { mode: 'detailed', anchor: 'group' },
    { mode: 'compact', anchor: 'node' }, { mode: 'standard', anchor: 'node' }, { mode: 'detailed', anchor: 'node' },
  ] as const)(
    'keeps the first visible item in place when paging inserts a steering boundary ($mode, $anchor)', async ({ mode, anchor }) => {
      const tool = (seq: number, id: string) => ({ ...toolResult(seq, id), turn: 1 })
      const initial = { nodes: [tool(4, 'retained'), assistant(6, 'answer', 1, 2)], turnEnds: new Map([[1, 7]]) }
      let source = chatSnapshotFixture(initial)
      const builder = new ChatSnapshotBuilder()
      const state = new ProcessState()
      const groups = new ConversationGroupStore<ProcessGroupData>()
      const h = makeHarness({ chat: installGroupedSnapshot(builder, state, groups, source), hasMore: true })
      h.setGrouped(groups)
      h.setTranscriptView(mode)
      const view = render(<h.ChatView {...h.props} />)
      const control = turnProcessControl(view.container)!
      const controlSeat = control.closest<HTMLElement>('[data-chat-flow-key]')!
      fireEvent.click(control)
      const group = view.container.querySelector<HTMLElement>('[data-chat-group-key]')!
      const header = group.querySelector<HTMLButtonElement>('[data-process-activity]')!
      if (anchor === 'node') fireEvent.click(header)
      const body = group.querySelector<HTMLElement>('[data-step-process-body]')!
      const old = view.container.querySelector<HTMLElement>('[data-chat-node-key="fixture:tool:retained"]')!
      const pinned = anchor === 'group' ? group : old
      const expectedTop = anchor === 'group' ? 30 : 60
      const expectedScroll = anchor === 'group' ? 200 : 300
      const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement!
      installScrollMetrics(scroller, 1500, 400)
      let paged = false
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this === scroller) return new DOMRect(0, 0, 500, 400)
        const top = this === old ? 60 + (paged ? 300 : 0)
          : this === body ? 60 + (paged ? 200 : 0)
            : this === group ? 30 + (paged ? 200 : 0) : 0
        return new DOMRect(0, top - scroller.scrollTop, 500, 24)
      })
      Object.defineProperties(body, {
        clientHeight: { get: () => paged ? 200 : 100 },
        scrollHeight: { get: () => paged ? 200 : 100 },
      })
      fireEvent.click(view.getByText('加载更早'))
      expect(pinned.closest('[hidden]')).toBeNull()
      expect(pinned.hasAttribute('data-chat-paging-anchor')).toBe(true)
      expect(controlSeat.hasAttribute('data-chat-paging-anchor')).toBe(false)
      expect(group.hasAttribute('data-chat-paging-anchor')).toBe(anchor !== 'node')
      await historyFrame()
      act(() => { h.prepareOlder(() => {
        paged = true
        source = chatSnapshotFixture({ ...initial, nodes: [
          tool(1, 'earlier'), steering(2, 'historical direction', 1), tool(3, 'before-retained'), ...initial.nodes,
        ] }, source)
        h.set({ chat: installGroupedSnapshot(builder, state, groups, source) })
        h.setGrouped(groups)
      }) })
      await historyFrame()
      expect(h.consumeOlder).toHaveBeenCalledOnce()

      expect(pinned.getBoundingClientRect().top).toBe(expectedTop)
      expect(scroller.scrollTop).toBe(expectedScroll)
      expect(view.container.querySelector('[data-chat-node-key="fixture:tool:retained"]')).toBe(old)
      expect(old.closest('[data-chat-group-key]')).toBe(group)
      expect(control.disabled).toBe(true)
      expect(group.hasAttribute('hidden')).toBe(false)
      expect(header.getAttribute('aria-expanded')).toBe(String(anchor === 'node'))
      expect(view.container.querySelector('[data-chat-flow-kind="steering"]')?.closest('[data-chat-group-key]')).toBeNull()
      expect(h.chatScroll.read()?.anchorKey).toBe(pinned.dataset.chatAnchorKey)
    },
  )

  it.each([
    { mode: 'compact', hasProcess: false, hasSteering: false },
    { mode: 'standard', hasProcess: false, hasSteering: false },
    { mode: 'detailed', hasProcess: false, hasSteering: false },
    { mode: 'compact', hasProcess: true, hasSteering: false },
    { mode: 'standard', hasProcess: true, hasSteering: false },
    { mode: 'detailed', hasProcess: true, hasSteering: false },
    { mode: 'compact', hasProcess: false, hasSteering: true },
    { mode: 'standard', hasProcess: false, hasSteering: true },
    { mode: 'detailed', hasProcess: false, hasSteering: true },
  ] as const)('keeps the loaded message anchored when paging exposes steering inside a closed Turn ($mode, process=$hasProcess, steer=$hasSteering)', async ({ mode, hasProcess, hasSteering }) => {
    const tool = (seq: number, id: string) => ({ ...toolResult(seq, id), turn: 1 })
    const initial = {
      nodes: [
        ...hasProcess ? [tool(4, 'loaded-work')] : [],
        ...hasSteering ? [steering(5, 'retained direction', 1)] : [],
        assistant(6, 'retained answer', 1, 2),
        userInTurn(9, 'next question', 2), assistant(10, 'next answer', 2),
        userInTurn(13, 'last question', 3), assistant(14, 'last answer', 3),
      ],
      turnEnds: new Map([[1, 7], [2, 11], [3, 15]]),
    }
    let source = chatSnapshotFixture(initial)
    const builder = new ChatSnapshotBuilder()
    const state = new ProcessState()
    const groups = new ConversationGroupStore<ProcessGroupData>()
    const h = makeHarness({ chat: installGroupedSnapshot(builder, state, groups, source), hasMore: true })
    h.setGrouped(groups)
    h.setTranscriptView(mode)
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement!
    const column = scroller.querySelector<HTMLElement>('[data-chat-flow]')!
    const answer = view.container.querySelector<HTMLElement>('[data-chat-node-key="fixture:assistant:6"]')!
    const first = hasSteering ? view.container.querySelector<HTMLElement>('[data-chat-node-key="fixture:steering:5"]')! : answer
    const control = view.container.querySelector<HTMLElement>('[data-chat-node-key="fixture:turn-process:1"]')!
    // jsdom has no layout; positions follow the actual committed row order and hidden state.
    const visibleRows = () => [...column.children].filter((element): element is HTMLElement =>
      element instanceof HTMLElement && element.hasAttribute('data-chat-flow-key')
      && !element.hasAttribute('hidden') && !element.matches(':empty'))
    Object.defineProperties(scroller, {
      clientHeight: { value: 200 },
      scrollHeight: { get: () => 40 + visibleRows().length * 40 },
    })
    scroller.scrollTop = 0
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === scroller) return new DOMRect(0, 0, 500, 200)
      const index = visibleRows().indexOf(this)
      return new DOMRect(0, 40 + index * 40 - scroller.scrollTop, 500, index < 0 ? 0 : 40)
    })
    const top = first.getBoundingClientRect().top
    if (hasSteering) expect(visibleRows().indexOf(first)).toBeLessThan(visibleRows().indexOf(control))
    expect(control.hasAttribute('data-chat-paging-anchor')).toBe(false)
    fireEvent.click(view.getByText('加载更早'))

    await historyFrame()
    act(() => { h.prepareOlder(() => {
      source = chatSnapshotFixture({ ...initial, nodes: [
        tool(1, 'earlier-work'), steering(2, 'earlier direction', 1), tool(3, 'following-work'), ...initial.nodes,
      ] }, source)
      h.set({ chat: installGroupedSnapshot(builder, state, groups, source) })
      h.setGrouped(groups)
    }) })
    await historyFrame()
    expect(h.consumeOlder).toHaveBeenCalledOnce()

    const steer = view.container.querySelector<HTMLElement>('[data-chat-node-key="fixture:steering:2"]')!
    const rows = visibleRows()
    expect(rows.indexOf(control)).toBeLessThan(rows.indexOf(steer))
    expect(rows.indexOf(steer)).toBeLessThan(rows.indexOf(answer))
    expect(first.getBoundingClientRect().top).toBe(top)
    expect(scroller.scrollTop).toBe(hasSteering ? 160 : 120)
    expect([...column.querySelectorAll('[data-chat-group-key]')].every(group => !group.hasAttribute('hidden'))).toBe(true)
    expect(h.chatScroll.read()?.anchorKey).toBe(first.dataset.chatAnchorKey)
    expect(first.isConnected).toBe(true)
    expect(view.container.querySelector('[data-chat-node-key="fixture:assistant:6"]')).toBe(answer)
  })

  it('bounds no-anchor hit testing before using the mounted-row fallback', () => {
    const originalHitTest = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint')
    const hitTest = vi.fn((): Element[] => [])
    Object.defineProperty(document, 'elementsFromPoint', {
      configurable: true,
      value: hitTest,
    })
    try {
      const h = makeHarness({ nodes: [user(1, 'visible row')] })
      const view = render(<h.ChatView {...h.props} />)
      const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
      const anchor = view.container.querySelector('[data-chat-anchor-key="fixture:user:1"]') as HTMLElement
      installScrollMetrics(scroller, 4_000, 2_000)
      vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({
        top: 0, bottom: 2_000, left: 0, right: 1_000,
      } as DOMRect)
      vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue({
        top: 100, bottom: 140, left: 0, right: 1_000,
      } as DOMRect)

      readerScroll(scroller, 100)

      expect(hitTest).toHaveBeenCalledTimes(1)
      expect(h.chatScroll.read()?.anchorKey).toBe('fixture:user:1')
    } finally {
      if (originalHitTest !== undefined) {
        Object.defineProperty(document, 'elementsFromPoint', originalHitTest)
      } else {
        Reflect.deleteProperty(document, 'elementsFromPoint')
      }
    }
  })

  it('anchors the first transcript row for a prepared page consumed at the top without reading hit tests', async () => {
    const originalHitTest = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint')
    const nodes = Array.from({ length: 16 }, (_, index) => user(20 + index, `row ${String(index)}`))
    const h = makeHarness(
      { nodes },
      { hasMore: true },
    )
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
    const rows = [...view.container.querySelectorAll<HTMLElement>('[data-chat-flow-key]')]
    let prepended = false
    let rowRectCalls = 0
    vi.spyOn(scroller, 'getBoundingClientRect').mockImplementation(
      () => ({ top: 0, bottom: 200 } as DOMRect),
    )
    rows.forEach((row, index) => {
      vi.spyOn(row, 'getBoundingClientRect').mockImplementation(() => {
        rowRectCalls += 1
        const shift = prepended ? (index === 8 ? 400 : 500) : 0
        const top = 20 + index * 60 + shift - scroller.scrollTop
        return { top, bottom: top + 40 } as DOMRect
      })
    })
    Object.defineProperty(scroller, 'scrollHeight', { value: 800, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 200, writable: true })
    readerScroll(scroller, 0)

    const hitTest = vi.fn((_x: number, _y: number): Element[] => [])
    Object.defineProperty(document, 'elementsFromPoint', {
      configurable: true,
      value: hitTest,
    })
    try {
      rowRectCalls = 0
      fireEvent.click(view.getByText('加载更早'))
      expect(hitTest).not.toHaveBeenCalled()
      expect(rowRectCalls).toBe(0)
      await historyFrame()
      act(() => { h.prepareOlder(() => {
        expect(hitTest).not.toHaveBeenCalled()
        expect(rowRectCalls).toBe(1)
        Object.defineProperty(scroller, 'scrollHeight', { value: 1_300, writable: true })
        prepended = true
        h.setChat({ nodes: [assistant(2, 'older'), ...nodes] })
      }) })
      await historyFrame()
      expect(h.consumeOlder).toHaveBeenCalledOnce()
      expect(scroller.scrollTop).toBe(500)
      expect(rows[0]!.getBoundingClientRect().top).toBe(20)
      expect(h.chatScroll.read()?.anchorKey).toBe('fixture:user:20')
    } finally {
      if (originalHitTest !== undefined) {
        Object.defineProperty(document, 'elementsFromPoint', originalHitTest)
      } else {
        Reflect.deleteProperty(document, 'elementsFromPoint')
      }
    }
  })

  it('renders the fixture main line as independently keyed business nodes', () => {
    const h = makeHarness({
      nodes: [user(1, 'do the thing'), assistant(2, 'running tools'), toolResult(3, 'a'), toolResult(4, 'b')],
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('do the thing')).toBeTruthy()
    expect(view.getByText('running tools')).toBeTruthy()
    expect(view.getByTestId('tool-seat-a').textContent).toBe('bash:a')
    expect(view.getByTestId('tool-seat-b').textContent).toBe('bash:b')
    expect([...view.container.querySelectorAll('[data-chat-flow-key]')].map(row => ({
      key: row.getAttribute('data-chat-flow-key'),
      kind: row.getAttribute('data-chat-flow-kind'),
    }))).toEqual([
      { key: 'fixture:user:1', kind: 'user' },
      { key: 'fixture:turn-process:1', kind: 'turn-process' },
      { key: 'fixture:assistant:2', kind: 'assistant-step' },
      { key: 'fixture:tool:a', kind: 'tool-call' },
      { key: 'fixture:tool:b', kind: 'tool-call' },
    ])
    expect([...view.container.querySelectorAll('[data-chat-call-id]')].map(row => row.getAttribute('data-chat-call-id')))
      .toEqual(['a', 'b'])
    expect([...view.container.querySelectorAll('[data-chat-anchor-key]')].map(row => row.getAttribute('data-chat-anchor-key')))
      .toEqual([
        'fixture:user:1', 'fixture:turn-process:1', 'fixture:assistant:2',
        'fixture:tool:a', 'call:a', 'fixture:tool:b', 'call:b',
      ])
  })

  it('updates the user-before chain without remounting message content or decorating steering', () => {
    const h = makeHarness({ nodes: [userInTurn(1, 'question', 1), steering(2, 'direction', 1)] })
    const origin = vi.fn<UserChainRenderer>((_key, owner) => <span data-test-origin="">{owner.kind}</span>)
    const empty = vi.fn<UserChainRenderer>(() => null)
    const view = render(<h.ChatView {...h.props} />)
    const userRow = view.container.querySelector<HTMLElement>('[data-chat-flow-kind="user"]')!
    const steeringRow = view.container.querySelector<HTMLElement>('[data-chat-flow-kind="steering"]')!
    expect(userRow).not.toBeNull()
    expect(steeringRow).not.toBeNull()
    const bubble = userRow.querySelector('[data-message-bubble]')
    const text = within(userRow).getByText('question').firstChild
    const copy = within(userRow).getByRole('button', { name: '复制' })
    const actions = copy.closest('[data-clock]')
    const steeringBubble = steeringRow.querySelector('[data-message-bubble]')
    const steeringText = within(steeringRow).getByText('direction').firstChild
    const steeringCopy = within(steeringRow).getByRole('button', { name: '复制' })
    expect(bubble).not.toBeNull()
    expect(text?.nodeType).toBe(Node.TEXT_NODE)
    expect(actions).not.toBeNull()
    expect(steeringBubble).not.toBeNull()
    expect(steeringText?.nodeType).toBe(Node.TEXT_NODE)
    expect(origin).not.toHaveBeenCalled()
    expect(view.container.querySelector('[data-test-origin]')).toBeNull()

    for (const renderer of [origin, empty, undefined]) {
      act(() => { h.setOriginRenderer(renderer) })

      expect(view.container.querySelector('[data-chat-flow-kind="user"]')).toBe(userRow)
      expect(userRow.querySelector('[data-message-bubble]')).toBe(bubble)
      expect(within(userRow).getByText('question').firstChild).toBe(text)
      expect(within(userRow).getByRole('button', { name: '复制' })).toBe(copy)
      expect(copy.closest('[data-clock]')).toBe(actions)
      expect(view.container.querySelector('[data-chat-flow-kind="steering"]')).toBe(steeringRow)
      expect(steeringRow.querySelector('[data-message-bubble]')).toBe(steeringBubble)
      expect(within(steeringRow).getByText('direction').firstChild).toBe(steeringText)
      expect(within(steeringRow).getByRole('button', { name: '复制' })).toBe(steeringCopy)
      expect(steeringRow.querySelector('[data-test-origin]')).toBeNull()
      const label = userRow.querySelector('[data-test-origin]')
      if (renderer === origin) {
        expect(label?.textContent).toBe('user')
        expect(label!.compareDocumentPosition(bubble!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
      } else {
        expect(label).toBeNull()
      }
    }
    expect(origin).toHaveBeenCalledExactlyOnceWith(
      'conversation.chat.user.before', { source: null, kind: 'user' }, { fallback: null },
    )
    expect(empty).toHaveBeenCalledExactlyOnceWith(
      'conversation.chat.user.before', { source: null, kind: 'user' }, { fallback: null },
    )
  })

  it('renders Host-pending steering at the flow tail and hands off to the durable node', withClock(2_000, () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const pending = {
      id: 'steer-occurrence' as never,
      role: 'user' as const,
      source: { kind: 'user' as const },
      content: [{ type: 'text' as const, text: 'interrupt now' }],
      preview: 'interrupt now',
      text: 'interrupt now',
    }
    const queued = {
      id: 'queued-occurrence' as never,
      role: 'user' as const,
      source: { kind: 'user' as const },
      content: [{ type: 'text' as const, text: 'later' }],
      preview: 'later',
      text: 'later',
    }
    const h = makeHarness(
      { nodes: [assistant(1, 'working')], turnTimings: new Map([[1, { startTime: 0 }]]) },
      { inbox: testInboxView({ queue: [queued], steering: [pending] }), running: true },
    )
    const view = render(<h.ChatView {...h.props} />)

    expect(view.getByText('interrupt now').closest('[data-pending-steering]')).not.toBeNull()
    expect(view.queryByText('later')).toBeNull()
    const pendingBubble = view.getByText('interrupt now').closest('[data-pending-steering]')
    expect(pendingBubble).not.toBeNull()
    fireEvent.click(within(pendingBubble as HTMLElement).getByRole('button', { name: '复制' }))
    expect(writeText).toHaveBeenCalledWith('interrupt now')
    expect(within(pendingBubble as HTMLElement).queryByRole('button', { name: '在新对话中分支' })).toBeNull()
    expect(turnProcessControl(view.container)).toBeNull()
    expect(runningContent(view.container)?.textContent).toMatch(/^深度求索中，用时 \d+秒 ···$/)
    // The status stays on the running Turn's tail; the steering waiting for the next Step follows it.
    expect(view.getByRole('status').compareDocumentPosition(view.getByText('interrupt now'))
      & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)

    act(() => {
      h.setSession({ inbox: testInboxView({ queue: [queued] }) })
      h.setChat({
        nodes: [
          assistant(1, 'working'),
          {
            kind: 'steering', messageId: pending.id,
            seq: 2, time: 2_000,
            content: [{ type: 'text', text: 'interrupt now' }], source: null,
          },
        ],
      })
    })
    expect(view.getAllByText('interrupt now')).toHaveLength(1)
    expect(view.container.querySelector('[data-pending-steering]')).toBeNull()
    // Only the durable steering bubble: the turn is still running, so its
    // assistant narration owns no footer yet, and a steering bubble never
    // carries a branch action.
    expect(view.getAllByRole('button', { name: '复制' })).toHaveLength(1)
    const durableBubble = view.getByText('interrupt now').closest('[class*="userRow"]') as HTMLElement
    expect(within(durableBubble).queryByRole('button', { name: '在新对话中分支' })).toBeNull()

    act(() => {
      h.setSession({ running: false })
      h.setChat({ turnEnds: new Map([[1, 3]]) })
    })
    // The Turn Tail belongs to the closed Turn, independently of a later
    // steering bubble's placement in the Chat list.
    const branchButtons = view.getAllByRole('button', { name: '在新对话中分支' })
    expect(branchButtons).toHaveLength(1)
    expect(branchButtons[0]!.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(branchButtons[0]!)
    // The branch action sends the real turn/end seq (the exact inclusive
    // Host boundary), not the assistant node seq.
    expect(h.forkAt).toHaveBeenCalledWith(3)
  }))

  it('keeps pending file mentions non-interactive until admission enables the reference injector', () => {
    const pending: InboxState['next-step'][number] = {
      id: brandString<MessageId>('pending-file-mention'), role: 'user', source: { kind: 'user' },
      content: [{ type: 'text', text: 'Read @src/review.ts' }],
    }
    const h = makeHarness({}, { inbox: testInboxView({ steering: [pending] }), running: true })
    const view = render(<h.ChatView {...h.props} />)
    const mention = view.getByText('review.ts')
    expect(mention.closest('[data-pending-steering]')).not.toBeNull()
    expect(view.queryByRole('button', { name: 'review.ts' })).toBeNull()
    fireEvent.click(mention)
    expect(h.openUserFile).not.toHaveBeenCalled()
    expect(h.openFile).not.toHaveBeenCalled()
    act(() => {
      h.setSession({ inbox: EMPTY_INBOX_DISPLAY })
      h.setChat({ nodes: [{
        kind: 'steering', messageId: pending.id, seq: 1, time: 1_000,
        content: pending.content, source: pending.source,
      }] })
    })
    expect(view.container.querySelector('[data-pending-steering]')).toBeNull()
    fireEvent.click(view.getByRole('button', { name: 'review.ts' }))
    expect(h.openUserFile).toHaveBeenCalledWith('src/review.ts')
    expect(h.openFile).not.toHaveBeenCalled()
  })

  it('keeps next-input deferred collapse open when subsequent-step steering enters inbox.admitting', () => {
    const nodes = [
      userInTurn(1, 'first prompt', 1),
      assistant(2, 'turn 1 answer', 1, 1),
      assistant(3, 'turn 2 step 1 work', 2, 1),
    ]
    const base = chatSnapshotFixture({
      nodes,
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 2_000 }], [2, { startTime: 3_000 }]]),
      turnEnds: new Map([[1, 2]]),
    })
    const turn2 = base.timeline.turns.get(2)!
    const step1 = {
      turn: 2,
      step: 1,
      start: { type: 'step/start' as const, seq: SessionSeq(3), time: 3_000, data: { turn: 2, step: 1 } },
      end: { type: 'step/end' as const, seq: SessionSeq(4), time: 3_500, data: { turn: 2, step: 1 } },
      status: 'closed' as const,
      data: turn2.data as never,
    }
    const turns = new Map(base.timeline.turns)
    turns.set(2, { ...turn2, steps: [step1] })
    const snapshot: ChatSnapshot = { ...base, timeline: { ...base.timeline, turns } }
    const h = makeHarness(
      {},
      { running: true, inbox: EMPTY_INBOX_DISPLAY },
      snapshot,
    )
    h.setCollapseTiming('next-input')
    const receivedDefer: boolean[] = []
    const origSlot = h.props.renderSlot
    h.props.renderSlot = ((name: string, props: Record<string, unknown>, opts: unknown) => {
      if (name === 'conversation.chat.flow') receivedDefer.push(Boolean(props.deferCollapse))
      return (origSlot as (...args: unknown[]) => unknown)(name, props, opts)
    }) as typeof origSlot
    render(<h.ChatView {...h.props} />)
    expect(receivedDefer.at(-1)).toBe(true)

    // Subsequent-step steering claimed into inbox.admitting while Turn 2 already has an open Step 1 node.
    act(() => {
      h.setSession({
        inbox: testInboxView({
          admitting: [{
            id: 'steer-step-2' as never, role: 'user',
            source: { kind: 'user', rpcId: 'req-steer-2' as never },
            content: [{ type: 'text', text: 'mid-turn steer' }],
          }],
        }),
      })
    })
    expect(receivedDefer.at(-1)).toBe(true)
  })

  it('keeps next-input collapse released when first-step step/start arrives before user/message', () => {
    const base = chatSnapshotFixture({
      nodes: [userInTurn(1, 'first prompt', 1), assistant(2, 'turn 1 answer', 1, 1)],
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 2_000 }], [2, { startTime: 3_000 }]]),
      turnEnds: new Map([[1, 2]]),
    })
    const turn2 = base.timeline.turns.get(2)!
    const openStep1 = {
      turn: 2,
      step: 1,
      start: { type: 'step/start' as const, seq: SessionSeq(3), time: 3_000, data: { turn: 2, step: 1 } },
      end: undefined,
      status: 'open' as const,
      data: turn2.data as never,
    }
    const turns = new Map(base.timeline.turns)
    turns.set(2, { ...turn2, steps: [openStep1] })
    const snapshot: ChatSnapshot = { ...base, timeline: { ...base.timeline, turns } }
    const h = makeHarness(
      {},
      {
        running: true,
        inbox: testInboxView({
          admitting: [{
            id: 'opening-step-1' as never, role: 'user',
            source: { kind: 'user', rpcId: 'req-open-1' as never },
            content: [{ type: 'text', text: 'next turn opening' }],
          }],
        }),
      },
      snapshot,
    )
    h.setCollapseTiming('next-input')
    const receivedDefer: boolean[] = []
    const origSlot = h.props.renderSlot
    h.props.renderSlot = ((name: string, props: Record<string, unknown>, opts: unknown) => {
      if (name === 'conversation.chat.flow') receivedDefer.push(Boolean(props.deferCollapse))
      return (origSlot as (...args: unknown[]) => unknown)(name, props, opts)
    }) as typeof origSlot
    const view = render(<h.ChatView {...h.props} />)
    expect(receivedDefer.at(-1)).toBe(false)
    // Open step 1 before durable user/message is still the Turn's opening input, not mid-turn steering.
    expect(view.getByText('next turn opening').closest('[data-chat-steering-batch]')).toBeNull()
  })

  it('renders a local echo in Chat once inbox.admitting includes it and releases next-input collapse', () => {
    const localEcho: PendingSubmission = {
      requestId: 'req-idle-direct' as never, placement: 'queued',
      time: 1, text: 'idle direct bubble', attachments: [],
    }
    const h = makeHarness(
      {},
      {
        running: false,
        inbox: testInboxView({ queue: [localEcho] }),
      },
      chatSnapshotFixture({ nodes: [userInTurn(1, 'older', 1), assistant(2, 'older reply', 1, 1)] }),
    )
    h.setCollapseTiming('next-input')
    const receivedDefer: boolean[] = []
    const origSlot = h.props.renderSlot
    h.props.renderSlot = ((name: string, props: Record<string, unknown>, opts: unknown) => {
      if (name === 'conversation.chat.flow') receivedDefer.push(Boolean(props.deferCollapse))
      return (origSlot as (...args: unknown[]) => unknown)(name, props, opts)
    }) as typeof origSlot
    const view = render(<h.ChatView {...h.props} />)
    expect(view.queryByText('idle direct bubble')).toBeNull()
    expect(receivedDefer.at(-1)).toBe(true)

    act(() => {
      h.setSession({
        running: true,
        inbox: testInboxView({
          admitting: [localEcho],
          latestLocalChat: { requestId: localEcho.requestId, steers: false },
        }),
      })
    })
    const localBubble = view.getByText('idle direct bubble').closest('[data-submission-echo]')
    expect(view.getAllByText('idle direct bubble')).toHaveLength(1)
    expect(localBubble).not.toBeNull()
    expect(receivedDefer.at(-1)).toBe(false)
  })

  it('marks Host-projected admitting rows with data-inbox-admitting and sets batchStart on mid-turn steering admitting rows', () => {
    const midTurnSteerA = {
      id: 'mid-steer-a' as never, role: 'user' as const,
      source: { kind: 'user' as const, rpcId: 'req-mid-steer-a' as never },
      content: [{ type: 'text' as const, text: 'mid-turn steer A' }],
    }
    const midTurnSteerB = {
      id: 'mid-steer-b' as never, role: 'user' as const,
      source: { kind: 'user' as const, rpcId: 'req-mid-steer-b' as never },
      content: [{ type: 'text' as const, text: 'mid-turn steer B' }],
    }
    const base = chatSnapshotFixture({
      nodes: [userInTurn(1, 'opening', 1), assistant(2, 'working', 1, 1)],
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
    })
    const turn1 = base.timeline.turns.get(1)!
    const step1 = {
      turn: 1,
      step: 1,
      start: { type: 'step/start' as const, seq: SessionSeq(1), time: 1_000, data: { turn: 1, step: 1 } },
      end: { type: 'step/end' as const, seq: SessionSeq(2), time: 1_500, data: { turn: 1, step: 1 } },
      status: 'closed' as const,
      data: turn1.data as never,
    }
    const turns = new Map(base.timeline.turns)
    turns.set(1, { ...turn1, steps: [step1] })
    const snapshot: ChatSnapshot = { ...base, timeline: { ...base.timeline, turns } }
    const h = makeHarness({}, {
      running: true,
      inbox: testInboxView({ admitting: [midTurnSteerA, midTurnSteerB] }),
    }, snapshot)
    const view = render(<h.ChatView {...h.props} />)
    const rowA = view.getByText('mid-turn steer A').closest('[data-inbox-admitting]')
    const rowB = view.getByText('mid-turn steer B').closest('[data-inbox-admitting]')
    expect(rowA?.getAttribute('data-chat-steering-batch')).toBe('start')
    expect(rowB?.getAttribute('data-chat-steering-batch')).toBeNull()

    // Once A lands as a durable steering node at the tail, remaining B keeps 4px intra-batch spacing.
    const landedA = { ...steering(3, 'mid-turn steer A', 1), source: midTurnSteerA.source, batchStart: true as const }
    const afterALanded = chatSnapshotFixture({
      nodes: [userInTurn(1, 'opening', 1), assistant(2, 'working', 1, 1), landedA],
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
    })
    const turnsAfterA = new Map(afterALanded.timeline.turns)
    turnsAfterA.set(1, { ...afterALanded.timeline.turns.get(1)!, steps: [step1] })
    act(() => {
      h.set({
        inbox: testInboxView({ admitting: [midTurnSteerB] }),
        chat: { ...afterALanded, timeline: { ...afterALanded.timeline, turns: turnsAfterA } },
      })
    })
    const remainingB = view.getByText('mid-turn steer B').closest('[data-inbox-admitting]')
    expect(remainingB).not.toBeNull()
    expect(remainingB?.getAttribute('data-chat-steering-batch')).toBeNull()
  })

  it('keeps ordinary 4px spacing on a remaining opening-batch admitting message after an earlier opening input lands', () => {
    const openingSecond = {
      id: 'opening-second' as never, role: 'user' as const,
      source: { kind: 'user' as const, rpcId: 'req-opening-second' as never },
      content: [{ type: 'text' as const, text: 'opening second' }],
    }
    const h = makeHarness({
      nodes: [userInTurn(1, 'preserved steer S', 1)],
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
    }, {
      running: true,
      inbox: testInboxView({ admitting: [openingSecond] }),
    })
    const view = render(<h.ChatView {...h.props} />)
    const row = view.getByText('opening second').closest('[data-inbox-admitting]')
    expect(row).not.toBeNull()
    expect(row?.getAttribute('data-chat-steering-batch')).toBeNull()
  })

  it('does not pull an away reader to the tail when a remote or previously queued message enters inbox.admitting', () => {
    const h = makeHarness({ nodes: [userInTurn(1, 'q', 1), assistant(2, 'a', 1, 1)] }, { running: false })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement!
    installScrollMetrics(scroller, 1_000, 300)
    readerScroll(scroller, 120)

    act(() => {
      h.setSession({
        running: true,
        inbox: testInboxView({
          admitting: [{
            id: 'remote-admitting' as never, role: 'user',
            source: { kind: 'user', rpcId: 'req-remote' as never },
            content: [{ type: 'text', text: 'from another tab' }],
          }],
        }),
      })
    })
    expect(view.getByText('from another tab').closest('[data-inbox-admitting]')).not.toBeNull()
    expect(scroller.scrollTop).toBe(120)
    expect(view.getByLabelText('回到底部')).toBeTruthy()
  })

  it('keeps next-input collapse released when first-step auto-compaction starts before step/start', () => {
    const turn1 = [
      userInTurn(1, 'first prompt', 1),
      assistant(2, 'turn 1 answer', 1, 1),
    ]
    const openingAdmitting = [{
      id: 'opening-msg-2' as never, role: 'user' as const,
      source: { kind: 'user' as const, rpcId: 'req-turn-2' as never },
      content: [{ type: 'text' as const, text: 'turn 2 prompt' }],
    }]
    const h = makeHarness(
      {
        nodes: turn1,
        turnTimings: new Map([[1, { startTime: 1_000, endTime: 2_000 }], [2, { startTime: 3_000 }]]),
        turnEnds: new Map([[1, 2]]),
      },
      { running: true, inbox: testInboxView({ admitting: openingAdmitting }) },
    )
    h.setCollapseTiming('next-input')
    const receivedDefer: boolean[] = []
    const origSlot = h.props.renderSlot
    h.props.renderSlot = ((name: string, props: Record<string, unknown>, opts: unknown) => {
      if (name === 'conversation.chat.flow') receivedDefer.push(Boolean(props.deferCollapse))
      return (origSlot as (...args: unknown[]) => unknown)(name, props, opts)
    }) as typeof origSlot
    const view = render(<h.ChatView {...h.props} />)
    expect(receivedDefer.at(-1)).toBe(false)
    expect(view.getByText('turn 2 prompt').closest('[data-chat-steering-batch]')).toBeNull()

    // Pre-step compaction on open Turn 2 lands on location.kind === 'turn' before any step/start.
    act(() => {
      h.setChat({ nodes: [...turn1, { ...compaction({ seq: 3 }), turn: 2 } as CompactionSummaryNode & { turn: number }] })
    })
    expect(receivedDefer.at(-1)).toBe(false)
    expect(view.getByText('turn 2 prompt').closest('[data-chat-steering-batch]')).toBeNull()
  })

  it('renders a Host-only admitting bubble and releases next-input collapse without scrolling an away reader', () => {
    const turn1 = [
      userInTurn(1, 'first prompt', 1),
      assistant(2, 'turn 1 answer', 1, 1),
    ]
    const remoteAdmitting = {
      id: 'remote-queued-msg' as never, role: 'user' as const,
      source: { kind: 'user' as const, rpcId: 'req-remote-queued' as never },
      content: [{ type: 'text' as const, text: 'from queue or another tab' }],
    }
    const h = makeHarness(
      {
        nodes: turn1,
        turnTimings: new Map([[1, { startTime: 1_000, endTime: 2_000 }]]),
        turnEnds: new Map([[1, 2]]),
      },
      { running: false, inbox: EMPTY_INBOX_DISPLAY },
    )
    h.setCollapseTiming('next-input')
    const receivedDefer: boolean[] = []
    const origSlot = h.props.renderSlot
    h.props.renderSlot = ((name: string, props: Record<string, unknown>, opts: unknown) => {
      if (name === 'conversation.chat.flow') receivedDefer.push(Boolean(props.deferCollapse))
      return (origSlot as (...args: unknown[]) => unknown)(name, props, opts)
    }) as typeof origSlot
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement!
    installScrollMetrics(scroller, 1_000, 300)
    const scrollTo = vi.fn()
    scroller.scrollTo = scrollTo
    readerScroll(scroller, 120)
    expect(receivedDefer.at(-1)).toBe(true)

    // Host claims the message into inbox.admitting (no local PendingSubmission).
    act(() => {
      h.setSession({
        running: true,
        inbox: testInboxView({ admitting: [remoteAdmitting] }),
      })
    })
    const bubble = view.getByText('from queue or another tab').closest('[data-inbox-admitting]')
    expect(bubble).not.toBeNull()
    expect(receivedDefer.at(-1)).toBe(false)
    expect(scroller.scrollTop).toBe(120)
    expect(scrollTo).not.toHaveBeenCalled()

    // Durable user/message replaces the reconciled admitting bubble cleanly.
    act(() => {
      h.setSession({ inbox: EMPTY_INBOX_DISPLAY })
      h.setChat({
        nodes: [
          ...turn1,
          { ...user(3, 'from queue or another tab'), messageId: remoteAdmitting.id, source: remoteAdmitting.source },
        ],
        turnTimings: new Map([[1, { startTime: 1_000, endTime: 2_000 }], [2, { startTime: 3_000 }]]),
        turnEnds: new Map([[1, 2]]),
      })
    })
    expect(view.getAllByText('from queue or another tab')).toHaveLength(1)
    expect(view.getByText('from queue or another tab').closest('[data-inbox-admitting]')).toBeNull()
  })

  it.each(['compact', 'standard', 'detailed'] as const)(
    'keeps a claimed opening message above a new Turn title and steering below it (%s)', (mode) => {
      const opening = {
        id: 'opening-msg' as never, role: 'user' as const,
        source: { kind: 'user' as const, rpcId: 'opening' as never },
        content: [{ type: 'text' as const, text: 'opening input' }],
      }
      const steer: PendingSubmission = {
        requestId: 'steer' as never, placement: 'steering',
        time: 6_000, text: 'later steering', attachments: [],
      }
      const h = makeHarness({}, {
        inbox: testInboxView({ admitting: [opening], steering: [steer] }),
      })
      h.setTranscriptView(mode)
      const view = render(<h.ChatView {...h.props} />)
      const openingBubble = view.getByText('opening input')
      const steeringEcho = view.getByText(steer.text).closest('[data-submission-echo]')!
      act(() => { h.setChat({ turnTimings: new Map([[1, { startTime: 1_000 }]]) }) })
      const title = view.container.querySelector('[data-chat-flow-kind="turn-process"]')!
      expect(title).not.toBeNull()
      expect(openingBubble.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(title.compareDocumentPosition(steeringEcho) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      const admitted: UserMessageNode & { turn: number } = {
        ...user(2, 'opening input'), turn: 1, source: { kind: 'user', rpcId: 'opening' },
      }
      act(() => {
        h.setSession({ inbox: testInboxView({ steering: [steer] }) })
        h.setChat({ nodes: [admitted] })
      })
      expect(view.getAllByText('opening input')).toHaveLength(1)
      expect(view.getByText(steer.text).closest('[data-submission-echo]')).toBe(steeringEcho)
      expect(view.getByText('opening input').compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    },
  )

  it('hands off a claimed opening message when the Turn and input arrive in one render', () => {
    const h = makeHarness({}, { inbox: testInboxView({ admitting: [{
      id: 'same-frame-msg' as never, role: 'user',
      source: { kind: 'user', rpcId: 'same-frame' as never },
      content: [{ type: 'text', text: 'same frame' }],
    }] }) })
    const view = render(<h.ChatView {...h.props} />)
    const admitted: UserMessageNode & { turn: number } = {
      ...user(2, 'same frame'), turn: 1, source: { kind: 'user', rpcId: 'same-frame' },
    }
    act(() => {
      h.setSession({ inbox: EMPTY_INBOX_DISPLAY })
      h.setChat({ nodes: [admitted], turnTimings: new Map([[1, { startTime: 1_000 }]]) })
    })
    expect(view.getAllByText('same frame')).toHaveLength(1)
    expect(renderedFlowKinds(view.container)).toEqual(['user', 'turn-process'])
  })

  const readClaimedFlow = (container: HTMLElement, items: readonly { id: unknown; content: readonly { text: string }[] }[]) =>
    [...container.querySelectorAll<HTMLElement>(
      '[class*="userRow"], [data-chat-flow-kind="turn-process"], [data-chat-running]',
    )].map((element) => {
      if (element.hasAttribute('data-chat-running')) return 'status'
      if (element.matches('[data-chat-flow-kind="turn-process"]')) return 'title'
      return String(items.find(input => element.textContent?.includes(input.content[0]!.text))?.id)
    })

  it('keeps claimed steering ahead of the claimed prompt in claim order before Turn title and status', () => {
    const claimed = [
      { id: 's1' as never, role: 'user' as const, source: { kind: 'user' as const, rpcId: 's1' as never }, content: [{ type: 'text' as const, text: 'steer one' }] },
      { id: 's2' as never, role: 'user' as const, source: { kind: 'user' as const, rpcId: 's2' as never }, content: [{ type: 'text' as const, text: 'steer two' }] },
      { id: 'next' as never, role: 'user' as const, source: { kind: 'user' as const, rpcId: 'next' as never }, content: [{ type: 'text' as const, text: 'next prompt' }] },
    ]
    const h = makeHarness({}, { inbox: testInboxView({ admitting: claimed }) })
    const view = render(<h.ChatView {...h.props} />)
    const flow = () => readClaimedFlow(view.container, claimed)
    expect(flow()).toEqual(['s1', 's2', 'next'])
    act(() => { h.setSession({ running: true }) })
    expect(flow()).toEqual(['s1', 's2', 'next', 'status'])
    act(() => { h.setChat({ turnTimings: new Map([[1, { startTime: 1_000 }]]) }) })
    expect(flow()).toEqual(['s1', 's2', 'next', 'title', 'status'])
  })

  it('keeps the rest of a claimed batch visible as its rows become durable', () => {
    const claimed = [
      { id: 's1' as never, role: 'user' as const, source: { kind: 'user' as const, rpcId: 's1' as never }, content: [{ type: 'text' as const, text: 'steer one' }] },
      { id: 's2' as never, role: 'user' as const, source: { kind: 'user' as const, rpcId: 's2' as never }, content: [{ type: 'text' as const, text: 'steer two' }] },
      { id: 'next' as never, role: 'user' as const, source: { kind: 'user' as const, rpcId: 'next' as never }, content: [{ type: 'text' as const, text: 'next prompt' }] },
    ]
    const h = makeHarness({ turnTimings: new Map([[1, { startTime: 1_000 }]]) }, {
      running: true, inbox: testInboxView({ admitting: claimed }),
    })
    const view = render(<h.ChatView {...h.props} />)
    const flow = () => readClaimedFlow(view.container, claimed)
    const durableSteering = (seq: number, item: typeof claimed[number]) => ({
      ...steering(seq, item.content[0]!.text, 1), source: item.source,
    })
    expect(flow()).toEqual(['s1', 's2', 'next', 'title', 'status'])
    act(() => {
      h.setSession({ inbox: testInboxView({ admitting: claimed.slice(1) }) })
      h.setChat({ nodes: [durableSteering(2, claimed[0]!)] })
    })
    expect(flow()).toEqual(['s1', 'title', 's2', 'next', 'status'])
    act(() => {
      h.setSession({ inbox: testInboxView({ admitting: claimed.slice(2) }) })
      h.setChat({ nodes: [durableSteering(2, claimed[0]!), durableSteering(3, claimed[1]!)] })
    })
    expect(flow()).toEqual(['s1', 's2', 'title', 'next', 'status'])
    const prompt: UserMessageNode & { turn: number } = {
      ...user(4, claimed[2]!.content[0]!.text), turn: 1, source: claimed[2]!.source,
    }
    act(() => {
      h.setSession({ inbox: EMPTY_INBOX_DISPLAY })
      h.setChat({ nodes: [durableSteering(2, claimed[0]!), durableSteering(3, claimed[1]!), prompt] })
    })
    expect(flow()).toEqual(['s1', 's2', 'next', 'title', 'status'])
  })

  it('leaves a claimed opening message below an empty historical Turn title', () => {
    const h = makeHarness({ turnTimings: new Map([[1, { startTime: 1_000 }]]), turnEnds: new Map([[1, 2]]) }, {
      inbox: testInboxView({ admitting: [{
        id: 'opening' as never, role: 'user', source: { kind: 'user', rpcId: 'opening' as never },
        content: [{ type: 'text', text: 'next input' }],
      }] }),
    })
    const view = render(<h.ChatView {...h.props} />)
    const title = view.container.querySelector('[data-chat-flow-kind="turn-process"]')!
    const bubble = view.getByText('next input')
    expect(title.compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('does not pull the reader back to the tail when a local steer becomes Host-pending', () => {
    const h = makeHarness({ nodes: [assistant(1, 'working')] }, { running: true })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement!
    installScrollMetrics(scroller, 1_000, 300)
    const localSteer: PendingSubmission = {
      requestId: 'req-steer' as never, placement: 'steering', time: 5_000, text: 'continue here', attachments: [],
    }
    act(() => { h.setSession({ inbox: testInboxView({
      steering: [localSteer],
      latestLocalChat: { requestId: localSteer.requestId, steers: true },
    }) }) })
    expect(scroller.scrollTop).toBe(700)
    readerScroll(scroller, 100)

    act(() => { h.setSession({ inbox: testInboxView({
      steering: [localSteer],
      latestLocalChat: { requestId: localSteer.requestId, steers: true },
      steeringId: 'req-steer',
    }) }) })
    expect(view.getAllByText('continue here')).toHaveLength(1)
    expect(scroller.scrollTop).toBe(100)
    expect(view.getByLabelText('回到底部')).toBeTruthy()
  })

  it('keeps Host Inbox order across local and other-client steering without remounting the local echo', () => {
    const localEcho: PendingSubmission = {
      requestId: 'local-steer' as never, placement: 'steering', time: 5_000, text: 'local A', attachments: [],
    }
    const h = makeHarness({ nodes: [assistant(1, 'working')] }, {
      running: true,
      inbox: testInboxView({
        steering: [localEcho],
        latestLocalChat: { requestId: localEcho.requestId, steers: true },
      }),
    })
    const view = render(<h.ChatView {...h.props} />)
    const local = view.getByText('local A').closest('[data-submission-echo]')
    const first = {
      id: 'local-occurrence' as never, role: 'user' as const,
      source: { kind: 'user' as const, rpcId: 'local-steer' as never },
      content: [{ type: 'text' as const, text: 'local A' }],
    }
    const second = {
      id: 'remote-occurrence' as never, role: 'user' as const,
      source: { kind: 'user' as const, rpcId: 'remote-steer' as never },
      content: [{ type: 'text' as const, text: 'remote B' }],
    }
    act(() => { h.setSession({ inbox: testInboxView({ steering: [localEcho, second], steeringId: 'remote-steer' }) }) })
    const pendingText = () => [...view.container.querySelectorAll('[data-pending-steering]')]
      .map(element => element.textContent)
    expect(pendingText()).toEqual([expect.stringContaining('local A'), expect.stringContaining('remote B')])
    expect(view.getByText('local A').closest('[data-submission-echo]')).toBe(local)

    act(() => { h.setSession({ inbox: testInboxView({ steering: [second, localEcho], steeringId: 'local-steer' }) }) })
    expect(pendingText()).toEqual([expect.stringContaining('remote B'), expect.stringContaining('local A')])
    expect(view.getByText('local A').closest('[data-submission-echo]')).toBe(local)

    act(() => { h.setSession({ inbox: testInboxView({ steering: [second, first], steeringId: 'local-steer' }) }) })
    expect(view.container.querySelector('[data-submission-echo]')).toBeNull()
    expect(pendingText()).toEqual([expect.stringContaining('remote B'), expect.stringContaining('local A')])
  })

  it('keeps a queued echo out of the Chat flow before and after Host admission', () => {
    const h = makeHarness(
      { nodes: [assistant(1, 'working')] },
      {
        running: true,
        inbox: testInboxView({
          queue: [{
            requestId: 'req-q' as never, placement: 'queued',
            time: 6_000, text: '排队中', attachments: [],
          }],
        }),
      },
    )
    const view = render(<h.ChatView {...h.props} />)
    expect(view.queryByText('排队中')).toBeNull()
    act(() => {
      h.setSession({
        inbox: testInboxView({
          queue: [{
            id: 'q-occurrence' as never,
            content: [{ type: 'text' as const, text: '排队中' }],
            role: 'user', source: { kind: 'user', rpcId: 'req-q' as never },
          }],
        }),
      })
    })
    // The queued occurrence and its local predecessor both belong to the
    // queue dock, never the Chat flow.
    expect(view.queryByText('排队中')).toBeNull()
  })

  it('an image echo renders its previews through the message-image slot', () => {
    const h = makeHarness(
      { nodes: [] },
      {
        inbox: testInboxView({
          steering: [{
            requestId: 'req-img' as never,
            placement: 'steering',
            time: 7_000,
            text: '',
            attachments: [
              {
                type: 'image', value: { previewUrl: 'blob:echo-a', name: 'a.png', width: 4, height: 3 },
              },
              { type: 'image', value: { previewUrl: 'blob:echo-b' } },
            ],
          }],
        }),
      },
    )
    h.setImageRenderer(({ images, compact }) => (
      <div
        data-testid="echo-image"
        data-count={images.length}
        data-compact={String(compact)}
        data-first={JSON.stringify(images[0])}
      />
    ))
    const view = render(<h.ChatView {...h.props} />)
    const images = view.getAllByTestId('echo-image')
    expect(images).toHaveLength(2)
    expect(images.every(image => image.getAttribute('data-count') === '1')).toBe(true)
    expect(images.every(image => image.getAttribute('data-compact') === 'true')).toBe(true)
    expect(images[0]?.parentElement).toBe(images[1]?.parentElement)
    expect(JSON.parse(images[0]?.getAttribute('data-first') ?? '{}')).toEqual({
      preview: { url: 'blob:echo-a', name: 'a.png', width: 4, height: 3 },
    })
  })

  it('a mixed echo renders the Web file card between its selected images', () => {
    const h = makeHarness(
      { nodes: [] },
      {
        inbox: testInboxView({
          steering: [{
            requestId: 'req-mixed' as never,
            placement: 'steering',
            time: 7_500,
            text: '',
            attachments: [
              { type: 'image', value: { previewUrl: 'blob:first', name: 'first.png' } },
              {
                type: 'file',
                value: { attachmentId: 'file-1' as never, name: 'notes.txt', bytes: 23 },
              },
              { type: 'image', value: { previewUrl: 'blob:last', name: 'last.png' } },
            ],
          }],
        }),
      },
    )
    h.setImageRenderer(({ images, compact }) => {
      const first = images[0]
      const name = first !== undefined && 'preview' in first ? first.preview.name : undefined
      return (
        <div
          data-testid={`images-${name ?? 'unknown'}`}
          data-compact={String(compact)}
        />
      )
    })
    const view = render(<h.ChatView {...h.props} />)
    const first = view.getByTestId('images-first.png')
    const file = view.getByTitle('notes.txt')
    const last = view.getByTestId('images-last.png')
    expect(first.getAttribute('data-compact')).toBe('true')
    expect(last.getAttribute('data-compact')).toBe('true')
    expect(first.parentElement).toBe(file.parentElement)
    expect(file.parentElement).toBe(last.parentElement)
    expect(first.compareDocumentPosition(file) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
    expect(file.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
    expect(view.getByText('TXT 23B')).toBeTruthy()
  })

  it('animates only the latest unresolved model retry', () => {
    const retryNode = retry(2)
    const nextRetry = { ...retry(3), turn: 2, retry: 2 }
    const context = {
      kind: 'context', seq: 4, time: 4_000, content: [], source: null,
      producer: { role: 'inject', label: null },
      form: null,
    } as const satisfies ConversationNode
    const h = makeHarness({ nodes: [user(1, 'try'), retryNode] }, { running: true })
    const view = render(<h.ChatView {...h.props} />)
    const disclosure = view.container.querySelector('[data-retry-row]') as HTMLElement
    expect(disclosure.dataset.active).toBe('true')
    expect(within(disclosure).getByRole('status').textContent).toBe('正在重试模型请求（1/2） · 1s')

    act(() => {
      h.setChat({ nodes: [user(1, 'try'), nextRetry] })
    })
    expect(within(disclosure).getAllByRole('status')).toHaveLength(1)
    expect(view.container.querySelector('[data-retry-row]')).toBe(disclosure)
    expect(within(disclosure).getByRole('status').textContent).toBe('正在重试模型请求（2/2） · 1s')

    act(() => {
      h.setChat({
        nodes: [
          user(1, 'try'),
          { ...nextRetry, retryState: 'started' },
          context,
          assistant(5, 'done'),
        ],
      })
      h.setSession({ running: false })
    })
    expect(disclosure.dataset.active).toBeUndefined()
    expect(within(disclosure).getByRole('status').textContent).toBe('已重试模型请求（2/2） · 1s')

    act(() => {
      h.setChat({ nodes: [user(1, 'try'), { ...retry(6), retryState: 'cancelled' }] })
      h.setSession({ running: true })
    })
    const cancelledDisclosure = view.container.querySelector('[data-retry-row]') as HTMLElement
    expect(cancelledDisclosure.dataset.active).toBeUndefined()
    expect(within(cancelledDisclosure).getByRole('status').textContent).toContain('重试已取消')
  })

  it('renders every terminal failure inline with its next step and no transient notice', () => {
    const h = makeHarness({ nodes: [
      user(1, 'try'), turnError(2, 'AUTH'), turnError(3), turnError(4, 'QUOTA'), turnError(5, 'ACCOUNT_QUOTA'),
      turnError(6, 'INTERRUPTED'),
    ] })
    const view = render(<h.ChatView {...h.props} />)
    const statuses = view.getAllByRole('status')
    expect(statuses.map(status => status.textContent)).toEqual([
      '本轮运行失败API 密钥无效或没有权限，请在「设置 → 模型」中检查密钥和 API 地址',
      '本轮运行失败DeepSeek Harness 内部出错，请重新发送；多次出现时，请反馈并附上详情详情plugin exploded',
      '本轮运行失败API 余额或额度已用完，请到模型服务商处充值，或改选其他模型',
      '本轮运行失败DeepSeek 账号没有可用余额，请充值后重新发送，或改选其他模型',
      '任务已停止DSH 进程在本轮完成前退出（例如被强制结束、崩溃或关闭超时），重新启动后本轮已中止。未完成的工具调用结果未知。',
    ])
    // The transient notice is the frame-wide host's job; the failure row keeps
    // neither a recharge affordance nor a toast of its own.
    expect(view.queryByRole('alert')).toBeNull()
    expect(view.queryByRole('dialog')).toBeNull()
    expect(view.queryByRole('button', { name: '去充值' })).toBeNull()
  })

  it('folds the failure code and recorded diagnostic until the user opens the details', () => {
    const h = makeHarness({ nodes: [user(1, 'try'), turnError(3, 'SERVER')] })
    const view = render(<h.ChatView {...h.props} />)
    const toggle = view.getByRole('button', { name: '详情' })
    const diagnostic = view.getByText('plugin exploded')
    expect(diagnostic.textContent).toBe('SERVERplugin exploded')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(diagnostic.hidden).toBe(true)
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(diagnostic.hidden).toBe(false)
    fireEvent.click(toggle)
    expect(diagnostic.hidden).toBe(true)
  })

  it('renders the max-tokens notice with localized guidance, distinct from turn errors', () => {
    const h = makeHarness({ nodes: [user(1, 'try'), assistant(2, 'truncated'), turnMaxTokens(3)] })
    const view = render(<h.ChatView {...h.props} />)
    const statuses = view.getAllByRole('status')
    expect(statuses.map(status => status.textContent)).toEqual([
      '已达到输出 token 上限回答被截断，已有输出保留在对话中。发送“继续”可让模型接着输出。',
    ])
    expect(view.queryByText('本轮运行失败')).toBeNull()
  })

  it('removes Inspect when trajectory is unavailable and restores it with the view', () => {
    const h = makeHarness({ nodes: [toolResult(3, 'a')] })
    const view = render(<h.ChatView {...h.props} inspectCall={undefined} />)
    expect(h.toolOwners.at(-1)?.inspectCall).toBeUndefined()
    view.rerender(<h.ChatView {...h.props} />)
    expect(h.toolOwners.at(-1)?.inspectCall).toBeTypeOf('function')
  })

  it('opens a retried request in the trajectory from the expanded retry row', () => {
    const h = makeHarness({ nodes: [user(1, 'try'), { ...retry(2), retryState: 'started' }] })
    const view = render(<h.ChatView {...h.props} />)
    const row = view.container.querySelector('[data-retry-row] [data-disclosure-row]') as HTMLElement
    fireEvent.click(row)
    expect(view.getByRole('button', { name: '查看' }).closest('[data-inspect-scope]')).not.toBeNull()
    fireEvent.click(view.getByRole('button', { name: '查看' }))
    const node = retry(2)
    expect(h.openView).toHaveBeenCalledWith('trajectory', { kind: 'request', turn: node.turn, step: node.step })
  })

  it('omits the retry row inspect action without an inspection target', () => {
    const h = makeHarness({ nodes: [user(1, 'try'), { ...retry(2), retryState: 'started' }] })
    const view = render(<h.ChatView {...h.props} inspectRequest={undefined} />)
    fireEvent.click(view.container.querySelector('[data-retry-row] [data-disclosure-row]') as HTMLElement)
    expect(view.queryByRole('button', { name: '查看' })).toBeNull()
  })

  it('hands the trajectory callback to the Tool seat', () => {
    const h = makeHarness({
      nodes: [toolResult(3, 'a')],
    })
    render(<h.ChatView {...h.props} />)
    h.toolOwners[0]?.inspectCall?.('a')
    expect(h.openView).toHaveBeenCalledWith('trajectory', { kind: 'tool-call', callId: 'a' })
  })

  it('shows assistant IconActions only on the last content message of each turn', () => {
    const h = makeHarness({
      nodes: [
        user(1, 'hi'),
        assistant(2, 'mid-turn text', 1, 1),
        toolResult(3, 'a'),
        assistant(4, 'final answer', 1, 2),
        user(5, 'next'),
        assistant(6, 'second turn', 2),
      ],
      turnEnds: new Map([[1, 4], [2, 6]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    // Branch renders only under assistant answers; user bubbles keep copy alone.
    expect(view.getAllByRole('button', { name: '复制' })).toHaveLength(4)
    const branchButtons = view.getAllByRole('button', { name: '在新对话中分支' })
    expect(branchButtons).toHaveLength(2)
    expect(branchButtons.map(button => button.getAttribute('aria-disabled'))).toEqual([null, null])
  })

  it('keeps every Assistant reply visible while the whole Turn folds its process', () => {
    const progress = {
      ...assistant(2, 'stage reply', 1, 1),
      blocks: [
        { kind: 'reasoning' as const, text: 'inspect the repository' },
        { kind: 'text' as const, text: 'stage reply' },
      ],
    }
    const h = makeHarness({
      nodes: [
        user(1, 'question'),
        progress,
        toolResult(3, 'a'),
        assistant(4, 'final answer', 1, 2),
        user(5, 'next question'),
        assistant(6, 'reply before the last step', 2, 1),
        toolResult(7, 'b'),
        reasoningAssistant(8, 'closing thought', 2, 2),
        user(10, 'third question'),
        assistant(11, 'first notice reply', 3, 1),
        assistant(12, 'second notice reply', 3, 2),
      ],
      turnEnds: new Map([[1, 5], [2, 9], [3, 13]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const visible = (text: string) => view.getByText(text).closest('[hidden]') === null

    expect(visible('stage reply')).toBe(true)
    expect(visible('final answer')).toBe(true)
    expect(visible('reply before the last step')).toBe(true)
    expect(visible('first notice reply')).toBe(true)
    expect(visible('inspect the repository')).toBe(false)
    expect(visible('closing thought')).toBe(false)
    const members = [...view.container.querySelectorAll<HTMLElement>('[data-turn-process-member]')]
    expect(members.map(member => member.dataset.chatFlowKind)).toEqual(['tool-call', 'tool-call', 'assistant-step'])
    expect(members.every(member => member.getAttribute('hidden') === 'until-found')).toBe(true)
    const [first, second, third] = view.container.querySelectorAll<HTMLButtonElement>('[data-turn-process]')
    expect(first?.getAttribute('aria-expanded')).toBe('false')
    expect(second?.getAttribute('aria-expanded')).toBe('false')
    // Replies alone leave nothing to fold.
    expect(third?.disabled).toBe(true)

    fireEvent.click(first!)
    expect(visible('inspect the repository')).toBe(true)
  })

  it('switches between keeping every reply and only the final answer without remounting rows', () => {
    const h = makeHarness({
      nodes: [
        user(1, 'question'),
        reasoningAssistant(2, 'inspect the repository', 1, 1),
        assistant(3, 'stage reply', 1, 2),
        toolResult(4, 'a'),
        assistant(5, 'final answer', 1, 3),
        user(7, 'next question'),
        assistant(8, 'first notice reply', 2, 1),
        assistant(9, 'second notice reply', 2, 2),
      ],
      turnEnds: new Map([[1, 6], [2, 10]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const stage = view.getByText('stage reply').closest<HTMLElement>('[data-chat-flow-kind]')!
    const notice = view.getByText('first notice reply').closest<HTMLElement>('[data-chat-flow-kind]')!
    const [, second] = view.container.querySelectorAll<HTMLButtonElement>('[data-turn-process]')
    expect(stage.closest('[hidden]')).toBeNull()
    expect(second?.disabled).toBe(true)

    act(() => { h.setFoldedReplies('final') })
    expect(view.getByText('stage reply').closest('[data-chat-flow-kind]')).toBe(stage)
    expect(stage.getAttribute('hidden')).toBe('until-found')
    expect(notice.getAttribute('hidden')).toBe('until-found')
    expect(view.getByText('final answer').closest('[hidden]')).toBeNull()
    expect(view.getByText('second notice reply').closest('[hidden]')).toBeNull()
    expect(second?.disabled).toBe(false)

    act(() => { h.setFoldedReplies('all') })
    expect(stage.getAttribute('hidden')).toBeNull()
    expect(notice.getAttribute('hidden')).toBeNull()
  })

  it('folds Think and Tool rows around visible replies without unmounting them', () => {
    const first = {
      ...assistant(2, 'earlier reply', 1, 1),
      blocks: [
        { kind: 'reasoning' as const, text: 'inspect the repository' },
        { kind: 'text' as const, text: 'earlier reply' },
      ],
    }
    const second = assistant(5, 'final answer', 1, 2)
    const h = makeHarness({
      nodes: [
        user(1, 'question'),
        first,
        toolResult(3, 'a'),
        toolResult(4, 'b', 'subagent'),
        second,
      ],
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 5_000 }]]),
      turnEnds: new Map([[1, 6]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const toggle = view.getByRole('button', { name: '已完成，用时 4秒' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.getAttribute('data-turn-process-tool-calls')).toBe('1')
    expect(toggle.getAttribute('data-turn-process-messages')).toBe('1')
    expect(toggle.getAttribute('data-turn-process-subagents')).toBe('1')
    const reasoning = () => view.getByText('inspect the repository').closest('[hidden]')
    const members = [...view.container.querySelectorAll<HTMLElement>('[data-turn-process-member]')]
    expect(members).toHaveLength(2)
    expect(members.map(member => member.getAttribute('hidden'))).toEqual(['until-found', 'until-found'])
    expect(members[0]?.textContent).toContain('bash:a')
    expect(members[1]?.textContent).toContain('subagent:b')
    expect(view.getByText('earlier reply').closest('[hidden]')).toBeNull()
    expect(view.getByText('final answer').closest('[hidden]')).toBeNull()
    expect(reasoning()).not.toBeNull()

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(members.map(member => member.getAttribute('hidden'))).toEqual([null, null])
    expect(reasoning()).toBeNull()

    fireEvent.click(toggle)
    expect(members.map(member => member.getAttribute('hidden'))).toEqual(['until-found', 'until-found'])
    fireEvent(members[0]!, new Event('beforematch'))
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(members.map(member => member.getAttribute('hidden'))).toEqual([null, null])

    act(() => { h.set({ nodes: [user(1, 'question'), first] }) })
    expect(view.getByRole('button', { name: '已完成，用时 4秒' }).getAttribute('aria-expanded')).toBe('false')
    expect(view.getByText('earlier reply').closest('[hidden]')).toBeNull()
    act(() => { h.set({
      nodes: [user(1, 'question'), first, toolResult(3, 'a'), toolResult(4, 'b', 'subagent'), second],
    }) })
    const renewedToggle = view.getByRole('button', { name: '已完成，用时 4秒' })
    expect(renewedToggle.getAttribute('aria-expanded')).toBe('true')
    expect(reasoning()).toBeNull()
  })

  it('folds injected Context with the visible Turn process and reveals it on expansion', () => {
    const h = makeHarness({
      nodes: [
        user(1, 'question'),
        context(2, 'runtime policy changed', 1),
        reasoningAssistant(3, 'inspect the repository', 1, 1),
        toolResult(4, 'a'),
        assistant(5, 'final answer', 1, 2),
      ],
      turnEnds: new Map([[1, 6]]),
      turnTimings: new Map([[1, { startTime: 0, endTime: 6_000 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const members = [...view.container.querySelectorAll<HTMLElement>('[data-turn-process-member]')]

    expect(members.map(member => member.dataset.chatFlowKind)).toEqual(['context', 'assistant-step', 'tool-call'])
    expect(members.map(member => member.getAttribute('hidden'))).toEqual(['until-found', 'until-found', 'until-found'])
    fireEvent(members[0]!, new Event('beforematch'))
    expect(turnProcessControl(view.container)?.getAttribute('aria-expanded')).toBe('true')
    expect(members.map(member => member.getAttribute('hidden'))).toEqual([null, null, null])
  })

  it('omits the System prompt through Turn completion and process expansion', withClock(4_000, () => {
    const builder = new ChatSnapshotBuilder()
    const initial = withSystemPrompt(chatSnapshotFixture({
      nodes: [userInTurn(2, 'question', 1), context(3, 'runtime policy', 1)],
      turnTimings: new Map([[1, { startTime: 0 }]]),
    }), builder)
    const h = makeHarness({ chat: initial }, { running: true })
    const view = render(<h.ChatView {...h.props} />)
    expect(renderedFlowKinds(view.container)).toEqual(['user', 'turn-process', 'context'])
    expect(turnProcessControl(view.container)).toBeNull()
    expect(runningContent(view.container)?.textContent).toMatch(/^深度求索中，用时 \d+秒 ···$/)
    expect(view.container.querySelector('[data-chat-flow-kind="system-prompt"]')).toBeNull()

    act(() => {
      h.set({
        chat: withSystemPrompt(chatSnapshotFixture({
          nodes: [
            userInTurn(2, 'question', 1),
            context(3, 'runtime policy', 1),
            reasoningAssistant(4, 'inspect', 1, 1),
          ],
          turnTimings: new Map([[1, { startTime: 0 }]]),
        }), builder),
        running: true,
      })
    })
    expect(renderedFlowKinds(view.container)).toEqual([
      'user', 'turn-process', 'context', 'assistant-step',
    ])
    expect(view.container.querySelector('[data-chat-flow-kind="system-prompt"]')).toBeNull()

    act(() => {
      h.set({
        chat: withSystemPrompt(chatSnapshotFixture({
          nodes: [
            userInTurn(2, 'question', 1),
            context(3, 'runtime policy', 1),
            reasoningAssistant(4, 'inspect', 1, 1),
            assistant(6, 'final answer', 1, 2),
          ],
          turnEnds: new Map([[1, 7]]),
          turnTimings: new Map([[1, { startTime: 0, endTime: 7_000 }]]),
        }), builder),
        running: false,
      })
    })
    const toggle = turnProcessControl(view.container)!
    const members = [...view.container.querySelectorAll<HTMLElement>('[data-turn-process-member]')]
    expect(renderedFlowKinds(view.container)).toEqual([
      'user', 'turn-process', 'context', 'assistant-step', 'assistant-step', 'turn-tail',
    ])
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(view.container.querySelector('[data-chat-flow-kind="system-prompt"]')).toBeNull()
    expect(members.map(member => member.dataset.chatFlowKind)).toEqual(['context', 'assistant-step'])
    expect(members.map(member => member.getAttribute('hidden'))).toEqual(['until-found', 'until-found'])

    fireEvent.click(toggle)
    expect(renderedFlowKinds(view.container)).toEqual([
      'user', 'turn-process', 'context', 'assistant-step', 'assistant-step', 'turn-tail',
    ])
    expect(view.container.querySelector('[data-chat-flow-kind="system-prompt"]')).toBeNull()
    expect(members.map(member => member.getAttribute('hidden'))).toEqual([null, null])
  }))

  it('folds Context behind the process disclosure when it is the only member before the answer', () => {
    const h = makeHarness({
      nodes: [user(1, 'question'), context(2, 'runtime policy', 1), assistant(3, 'final answer', 1, 1)],
      turnEnds: new Map([[1, 4]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const toggle = view.getByRole('button', { name: '已完成' }) as HTMLButtonElement
    const members = [...view.container.querySelectorAll<HTMLElement>('[data-turn-process-member]')]

    expect(toggle.disabled).toBe(false)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.getAttribute('data-turn-process-tool-calls')).toBe('0')
    expect(toggle.getAttribute('data-turn-process-messages')).toBe('0')
    expect(toggle.getAttribute('data-turn-process-subagents')).toBe('0')
    expect(members.map(member => member.dataset.chatFlowKind)).toEqual(['context'])
    expect(members.map(member => member.getAttribute('hidden'))).toEqual(['until-found'])
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(members.map(member => member.getAttribute('hidden'))).toEqual([null])
    expect(view.getByText('final answer').closest('[hidden]')).toBeNull()
  })

  it.each(['compact', 'standard', 'detailed'] as const)(
    'preserves steering-separated process groups in %s mode after Turn completion', (mode) => {
      const nodes = [
        userInTurn(1, 'question', 1),
        reasoningAssistant(2, 'first analysis', 1, 1),
        assistant(3, 'first progress', 1, 2),
        steering(4, 'first direction', 1),
        reasoningAssistant(5, 'second analysis', 1, 3),
        assistant(6, 'second progress', 1, 4),
        steering(7, 'second direction', 1),
        reasoningAssistant(8, 'third analysis', 1, 5),
        assistant(9, 'final answer', 1, 6),
      ]
      const builder = new ChatSnapshotBuilder()
      const groups = new ConversationGroupStore<ProcessGroupData>()
      const state = new ProcessState()
      const project = (closed: boolean) => installGroupedSnapshot(builder, state, groups, chatSnapshotFixture({
        nodes,
        turnTimings: new Map([[1, { startTime: 0 }]]),
        turnEnds: new Map(closed ? [[1, 10]] : []),
      }))
      const h = makeHarness({ chat: project(false) }, { running: true })
      h.setGrouped(groups)
      h.setTranscriptView(mode)
      const view = render(<h.ChatView {...h.props} />)
      const roots = [...view.container.querySelectorAll<HTMLElement>('[data-chat-group-key]')]
      const headers = roots.map(root => root.querySelector<HTMLButtonElement>('[data-process-activity]')!)
      expect(roots).toHaveLength(3)

      act(() => { h.set({ chat: project(true), running: false }) })

      expect(roots.map(root => root.closest('[hidden]'))).toEqual([null, null, null])
      expect(turnProcessControl(view.container)?.disabled).toBe(true)
      const visibleOrder = (): HTMLElement[] => [...view.container.querySelectorAll<HTMLElement>(
        '[data-chat-group-key], [data-chat-flow-kind="steering"], [data-chat-group-part="response"]',
      )].filter(row => row.closest('[hidden]') === null)
      const order = visibleOrder()
      expect(order).toEqual([
        roots[0], view.getByText('first progress').closest('[data-chat-flow-kind]'),
        view.getByText('first direction').closest('[data-chat-flow-kind]'),
        roots[1], view.getByText('second progress').closest('[data-chat-flow-kind]'),
        view.getByText('second direction').closest('[data-chat-flow-kind]'),
        roots[2], view.getByText('final answer').closest('[data-chat-flow-kind]'),
      ])
      for (const next of ['compact', 'standard', 'detailed', mode] as const) {
        act(() => { h.setTranscriptView(next) })
        expect(visibleOrder()).toEqual(order)
        expect([...view.container.querySelectorAll('[data-chat-group-key]')]).toEqual(roots)
      }
      act(() => { h.setTranscriptView('compact') })
      fireEvent.click(headers[1]!)
      expect(headers.map(header => header.getAttribute('aria-expanded'))).toEqual(['false', 'true', 'false'])
      expect(roots[1]!.querySelector('[data-step-process-body]')?.hasAttribute('hidden')).toBe(false)
      expect(roots[1]!.querySelector('[data-turn-process-member]')?.hasAttribute('hidden')).toBe(false)
      expect(visibleOrder()).toEqual(order)
      fireEvent.click(headers[1]!)
      expect(headers.map(header => header.getAttribute('aria-expanded'))).toEqual(['false', 'false', 'false'])
      expect(visibleOrder()).toEqual(order)
    },
  )

  it('keeps a live Turn expanded and folds it once at turn/end', withClock(3_000, () => {
    const process = reasoningAssistant(2, 'inspect', 1, 1)
    const h = makeHarness({
      nodes: [user(1, 'question'), process],
      partial: { turn: 1, step: 2, blocks: [{ kind: 'text', text: 'streaming answer' }] },
      running: true,
      turnTimings: new Map([[1, { startTime: 0 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(turnProcessControl(view.container)).toBeNull()
    expect(runningContent(view.container)?.textContent).toMatch(/^深度求索中，用时 \d+秒 ···$/)
    const processRow = view.getByText('inspect').closest('[data-chat-flow-kind="assistant-step"]') as HTMLElement
    expect(processRow.getAttribute('hidden')).toBeNull()

    act(() => {
      h.set({
        nodes: [user(1, 'question'), process, assistant(4, 'settled answer', 1, 2)],
        partial: null,
        running: false,
        turnEnds: new Map([[1, 5]]),
      })
    })
    const toggle = turnProcessControl(view.container)!
    expect(runningContent(view.container)).toBeNull()
    expect(toggle.textContent).toBe('已完成，用时 5秒')
    expect(toggle.disabled).toBe(false)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(processRow.getAttribute('hidden')).toBe('until-found')
    fireEvent.click(toggle)
    act(() => { vi.advanceTimersByTime(1_000) })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.textContent).toBe('已完成，用时 5秒')
    expect(processRow.getAttribute('hidden')).toBeNull()
  }))

  it('preserves whole-Turn folding and manual expansion across work-details modes', () => {
    const process = reasoningAssistant(2, 'inspect', 1, 1)
    const h = makeHarness({
      nodes: [user(1, 'question'), process, assistant(4, 'final answer', 1, 2)],
      turnEnds: new Map([[1, 5]]),
      turnTimings: new Map([[1, { startTime: 0, endTime: 5_000 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const processRow = view.getByText('inspect').closest('[data-chat-flow-kind="assistant-step"]') as HTMLElement

    expect(turnProcessControl(view.container)?.getAttribute('aria-expanded')).toBe('false')
    expect(processRow.getAttribute('hidden')).toBe('until-found')

    const toggle = turnProcessControl(view.container)!
    for (const mode of ['standard', 'detailed', 'compact'] as const) {
      act(() => { h.setTranscriptView(mode) })
      expect(turnProcessControl(view.container)).toBe(toggle)
      expect(toggle.getAttribute('aria-expanded')).toBe('false')
      expect(processRow.getAttribute('hidden')).toBe('until-found')
    }
    fireEvent.click(toggle)
    for (const mode of ['standard', 'detailed', 'compact'] as const) {
      act(() => { h.setTranscriptView(mode) })
      expect(turnProcessControl(view.container)).toBe(toggle)
      expect(toggle.getAttribute('aria-expanded')).toBe('true')
      expect(processRow.getAttribute('hidden')).toBeNull()
    }
  })

  it('folds a question reply with the surrounding process and reveals it on expansion', () => {
    const base = chatSnapshotFixture({
      nodes: [user(1, 'question'), assistant(2, 'inspect', 1, 1), assistant(4, 'final answer', 1, 2)],
      turnEnds: new Map([[1, 5]]),
      turnTimings: new Map([[1, { startTime: 0, endTime: 5_000 }]]),
    })
    const snapshot = new ChatSnapshotBuilder().replace({
      nodes: [...base.nodes.values(), {
        key: 'reply', id: 'reply', kind: 'question-reply', target: 'chat', anchorSeq: 3,
        location: { kind: 'turn', turn: base.timeline.turns.get(1)! }, visibility: 'visible', data: {},
      }],
      timeline: base.timeline,
    })
    const h = makeHarness({}, {}, snapshot)
    const view = render(<h.ChatView {...h.props} />)
    const reply = view.container.querySelector('[data-chat-flow-kind="question-reply"]')!
    expect(reply.getAttribute('hidden')).toBe('until-found')
    fireEvent.click(turnProcessControl(view.container)!)
    expect(reply.getAttribute('hidden')).toBeNull()
  })

  it('folds final-step reasoning under the fallback title when every summary count is zero', () => {
    const final = {
      ...assistant(3, 'final answer', 1, 1),
      blocks: [
        { kind: 'reasoning' as const, text: 'private analysis\nCheck the final decision' },
        { kind: 'text' as const, text: 'final answer' },
      ],
    }
    const h = makeHarness({
      nodes: [user(1, 'question'), final],
      turnEnds: new Map([[1, 4]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const toggle = view.getByRole('button', { name: '已完成' })
    const reasoning = view.container.querySelector<HTMLElement>('[data-turn-process-inline]')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(reasoning?.getAttribute('hidden')).toBe('until-found')
    expect(view.getByText('final answer')).toBeTruthy()
    fireEvent.click(toggle)
    const think = within(reasoning!).getByRole('button', { name: /^思考/ })
    expect(think.getAttribute('aria-expanded')).toBe('false')
    expect(reasoning?.getAttribute('hidden')).toBeNull()
    expect(view.queryByText(/Check the final decision/)).toBeNull()
    fireEvent.click(think)
    expect(think.getAttribute('aria-expanded')).toBe('true')
    expect(view.getByText(/Check the final decision/)).toBeTruthy()
  })

  it('folds a completed Turn even while the reader is away from the tail', () => {
    const first = reasoningAssistant(2, 'first thought', 1, 1)
    const h = makeHarness({
      nodes: [user(1, 'question'), first], running: true,
      turnTimings: new Map([[1, { startTime: 0 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
    Object.defineProperty(scroller, 'scrollHeight', { value: 1_000, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 300, writable: true })
    const firstRow = view.getByText('first thought').closest('[data-chat-flow-kind="assistant-step"]') as HTMLElement
    readerScroll(scroller, 100)

    act(() => { h.set({
      nodes: [user(1, 'question'), first, assistant(4, 'new answer', 1, 2)],
      turnEnds: new Map([[1, 5]]),
    }) })
    const toggle = turnProcessControl(view.container)!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(firstRow.getAttribute('hidden')).toBe('until-found')
    expect(view.getByLabelText('回到底部')).toBeTruthy()
  })

  it('folds when the process controller first appears off-tail', () => {
    const process = reasoningAssistant(2, 'inspect the repository', 1, 1)
    const h = makeHarness({
      nodes: [user(1, 'question'), process],
      running: true,
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(turnProcessControl(view.container)).toBeNull()
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
    Object.defineProperty(scroller, 'scrollHeight', { value: 1_000, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 300, writable: true })
    const processRow = view.container.querySelector<HTMLElement>('[data-chat-node-key="fixture:assistant:2"]')!
    expect(processRow.getAttribute('hidden')).toBeNull()
    readerScroll(scroller, 100)

    act(() => { h.set({
      nodes: [
        user(1, 'question'),
        process,
        assistant(3, 'final answer', 1, 2),
      ],
      running: false,
      turnEnds: new Map([[1, 4]]),
    }) })
    const toggle = turnProcessControl(view.container)!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.textContent).toBe('已完成')
    expect(view.container.querySelector('[data-chat-node-key="fixture:assistant:2"]')).toBe(processRow)
    expect(processRow.getAttribute('hidden')).toBe('until-found')
    expect(view.getByLabelText('回到底部')).toBeTruthy()
  })

  it('keeps a focused process row visible when a live Turn completes', withClock(2_000, () => {
    const process = reasoningAssistant(2, 'inspect the repository', 1, 1)
    const h = makeHarness({
      nodes: [user(1, 'question'), process],
      running: true,
      turnTimings: new Map([[1, { startTime: 0 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const processRow = view.container.querySelector<HTMLElement>('[data-chat-node-key="fixture:assistant:2"]')!
    const thinkToggle = within(processRow).getByRole('button', { name: /^思考/ })
    thinkToggle.focus()
    expect(document.activeElement).toBe(thinkToggle)

    act(() => { h.set({
      nodes: [
        user(1, 'question'),
        process,
        assistant(3, 'final answer', 1, 2),
      ],
      running: false,
      turnEnds: new Map([[1, 4]]),
    }) })
    const processToggle = turnProcessControl(view.container)!
    expect(processToggle.getAttribute('aria-expanded')).toBe('true')
    expect(processRow.getAttribute('hidden')).toBeNull()
    expect(document.activeElement).toBe(thinkToggle)

    fireEvent.click(processToggle)
    expect(document.activeElement).toBe(processToggle)
    expect(processToggle.getAttribute('aria-expanded')).toBe('false')
    expect(processRow.getAttribute('hidden')).toBe('until-found')
  }))

  it('folds a recorded Turn end independently of remaining history or a loaded start', () => {
    const h = makeHarness({
      nodes: [
        user(1, 'question'),
        reasoningAssistant(3, 'working', 1, 1),
        assistant(4, 'final answer', 1, 2),
      ],
      turnEnds: new Map([[1, 5]]),
      hasMore: true,
    })
    const view = render(<h.ChatView {...h.props} />)
    const row = view.container.querySelector<HTMLElement>('[data-chat-node-key="fixture:assistant:3"]')!
    const toggle = turnProcessControl(view.container)!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.textContent).toBe(h.props.t('message.turnProcess.worked'))
    expect(row.getAttribute('hidden')).toBe('until-found')
    expect(view.getByText('final answer')).toBeTruthy()

    act(() => { h.set({ hasMore: false }) })
    expect(turnProcessControl(view.container)).toBe(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(row.getAttribute('hidden')).toBe('until-found')

    act(() => { h.set({
      hasMore: true,
      turnTimings: new Map([[1, { startTime: 0, endTime: 5_000 }]]),
    }) })
    expect(turnProcessControl(view.container)).toBe(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.textContent).toBe(h.props.t('message.turnProcess.took') + formatRunDuration(5_000, h.props.t))
    expect(row.getAttribute('hidden')).toBe('until-found')
  })

  it.each([
    { grouped: false, manualOpen: false }, { grouped: false, manualOpen: true },
    { grouped: true, manualOpen: false }, { grouped: true, manualOpen: true },
  ])('retains paged Turn visibility before and after loading its start (grouped=$grouped, open=$manualOpen)', ({ grouped, manualOpen }) => {
    const loaded = [reasoningAssistant(2, 'loaded reasoning'), toolResult(3, 'partial'), assistant(4, 'loaded final answer', 1, 2)]
    const source = chatSnapshotFixture({
      nodes: loaded,
      turnEnds: new Map([[1, 5]]),
    })
    const ended = source.timeline.turns.get(1)
    if (ended?.end === undefined || ended.start !== undefined) throw new Error('expected only a Turn end')
    const nodesAt = (turn: TurnLocation, nodes = source.nodes.values()) => nodes.map(node => (
      node.location.kind === 'turn' || node.location.kind === 'step'
        ? { ...node, location: { ...node.location, turn } }
        : node
    ))
    const builder = new ChatSnapshotBuilder()
    const snapshot = builder.replace({
      nodes: nodesAt(ended), timeline: { turnOrder: [1], turns: new Map([[1, ended]]) },
    })
    const state = new ProcessState()
    const groups = new ConversationGroupStore<ProcessGroupData>()
    const updateGroups = () => {
      const input = builder.groupInput()
      state.accept(input)
      const update = state.output()
      if (update !== null) groups.prepareAndInstall(update, input.readNode)
    }
    updateGroups()
    const h = makeHarness({ chat: snapshot, hasMore: true })
    if (grouped) h.setGrouped(groups)
    const view = render(<h.ChatView {...h.props} />)
    const toggle = view.getByRole('button', { name: h.props.t('message.turnProcess.worked') })
    let row = view.container.querySelector<HTMLElement>('[data-chat-node-key="fixture:tool:partial"]')!
    let group = view.container.querySelector<HTMLElement>('[data-chat-group-key]')
    for (const mode of ['compact', 'standard', 'detailed'] as const) {
      act(() => { h.setTranscriptView(mode) })
      expect(toggle.getAttribute('aria-expanded')).toBe('false')
      expect(row.getAttribute('hidden')).toBe('until-found')
      if (grouped) expect(group?.getAttribute('hidden')).toBe('until-found')
      expect(view.getByText('loaded final answer')).toBeTruthy()
    }
    if (manualOpen) fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe(String(manualOpen))
    expect(row.hasAttribute('hidden')).toBe(!manualOpen)
    if (grouped) expect(group?.hasAttribute('hidden')).toBe(!manualOpen)
    const beforePageRow = row
    const beforePageGroup = group
    const groupToggle = group?.querySelector<HTMLButtonElement>('[data-process-activity]')
    if (grouped && manualOpen) {
      act(() => { h.setTranscriptView('standard') })
      fireEvent.click(groupToggle!)
      expect(groupToggle?.getAttribute('aria-expanded')).toBe('true')
    }

    let older = source
    let paged = ended
    act(() => {
      older = chatSnapshotFixture({
        nodes: [reasoningAssistant(1, 'earlier loaded reasoning'), ...loaded],
        turnEnds: new Map([[1, 5]]),
      }, source)
      const turn = older.timeline.turns.get(1)
      if (turn?.end === undefined || turn.start !== undefined) throw new Error('expected start to remain outside the page')
      paged = turn
      const next = builder.apply({
        upserts: nodesAt(paged, older.nodes.values()), timeline: { turnOrder: [1], turns: new Map([[1, paged]]) }, changedTurns: [1],
      })
      updateGroups()
      builder.publish()
      groups.publish()
      h.set({ chat: next, hasMore: true })
    })
    row = view.container.querySelector<HTMLElement>('[data-chat-node-key="fixture:tool:partial"]')!
    group = view.container.querySelector<HTMLElement>('[data-chat-group-key]')
    expect(row).toBe(beforePageRow)
    expect(group).toBe(beforePageGroup)
    if (grouped && manualOpen) {
      expect(group?.querySelector('[data-process-activity]')).toBe(groupToggle)
      expect(groupToggle?.getAttribute('aria-expanded')).toBe('true')
    }
    expect(turnProcessControl(view.container)).toBe(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe(String(manualOpen))
    expect(row.hasAttribute('hidden')).toBe(!manualOpen)
    if (grouped) expect(group?.hasAttribute('hidden')).toBe(!manualOpen)
    expect(view.container.querySelector('[data-chat-node-key="fixture:assistant:1"]')?.hasAttribute('hidden')).toBe(!manualOpen)
    expect(view.getByText('loaded final answer')).toBeTruthy()

    const complete: TurnLocation = {
      ...paged, start: { type: 'turn/start', seq: SessionSeq(0), time: 1_000, data: { turn: 1 } },
    }
    act(() => {
      const next = builder.apply({
        upserts: nodesAt(complete, older.nodes.values()), timeline: { turnOrder: [1], turns: new Map([[1, complete]]) }, changedTurns: [1],
      })
      updateGroups()
      builder.publish()
      groups.publish()
      h.set({ chat: next, hasMore: true })
    })
    expect(turnProcessControl(view.container)).toBe(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe(String(manualOpen))
    expect(view.container.querySelector('[data-chat-node-key="fixture:tool:partial"]')).toBe(row)
    expect(row.hasAttribute('hidden')).toBe(!manualOpen)
    if (grouped) {
      expect(view.container.querySelector('[data-chat-group-key]')).toBe(group)
      expect(group?.hasAttribute('hidden')).toBe(!manualOpen)
    }
    expect(toggle.textContent).toBe(h.props.t('message.turnProcess.took') + formatRunDuration(4_000, h.props.t))
    act(() => { h.set({ hasMore: false }) })
    expect(toggle.getAttribute('aria-expanded')).toBe(String(manualOpen))
  })

  it('withholds process controls without a loaded Turn boundary and folds completed groups', () => {
    const h = makeHarness({
      nodes: [user(9, 'visible question'), assistant(10, 'visible answer', 2)],
      hasMore: true,
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(turnProcessControl(view.container)).toBeNull()

    act(() => {
      h.set({
        nodes: [
          user(1, 'older question'),
          reasoningAssistant(2, 'older first thought', 1, 1),
          assistant(4, 'older final answer', 1, 2),
          user(9, 'visible question'),
          assistant(10, 'visible answer', 2),
        ],
        turnEnds: new Map([[1, 5]]),
        turnTimings: new Map([[1, { startTime: 0, endTime: 5_000 }]]),
        hasMore: false,
      })
    })

    const toggle = turnProcessControl(view.container)!
    const member = view.container.querySelector<HTMLElement>('[data-turn-process-member]')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(member?.getAttribute('hidden')).toBe('until-found')

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(member?.getAttribute('hidden')).toBeNull()
  })

  it('refreshes process layout without reordering when the final page only changes Turn data', () => {
    const source = chatSnapshotFixture({
      nodes: [
        user(1, 'question'),
        context(2, 'runtime policy', 1),
        reasoningAssistant(3, 'working', 1, 1),
        assistant(4, 'final answer', 1, 2),
      ],
      turnEnds: new Map([[1, 5]]),
      turnTimings: new Map([[1, { startTime: 0, endTime: 5_000 }]]),
    })
    const process = source.nodes.values()
      .find((candidate): candidate is ChatNode<'turn-process'> => candidate.kind === 'turn-process')
    if (process === undefined
      || (process.location.kind !== 'turn' && process.location.kind !== 'step')
      || process.data.answerAnchorSeq === null) throw new Error('fixture lacks a completed Turn process')
    const turnData = process.location.turn.data as typeof process.location.turn.data & {
      set(key: 'turn-process', value: TurnProcessSpec): void
      publish(): void
    }
    const partialSpec = { ...process.data, processStartSeq: process.data.answerAnchorSeq }
    turnData.set('turn-process', partialSpec)
    const partialProcess = { ...process, data: partialSpec }
    const builder = new ChatSnapshotBuilder()
    const partial = builder.replace({
      nodes: source.nodes.values().map(node => node.key === process.key ? partialProcess : node),
      timeline: source.timeline,
    })
    const h = makeHarness({ chat: partial, hasMore: true })
    const view = render(<h.ChatView {...h.props} />)
    const toggle = turnProcessControl(view.container)!
    const processRow = view.getByText('working').closest('[data-chat-flow-kind="assistant-step"]')!
    expect(toggle.textContent).toBe('已完成，用时 5秒')
    expect(toggle.disabled).toBe(true)
    expect(toggle.getAttribute('aria-expanded')).toBeNull()
    expect(processRow.hasAttribute('hidden')).toBe(false)

    const beforeKeys = partial.locations.getTurn(1)
    const completeSpec = { ...partialSpec, processStartSeq: 2 }
    turnData.set('turn-process', completeSpec)
    const complete = builder.apply({
      upserts: [{ ...partialProcess, data: completeSpec }],
      timeline: source.timeline,
    })
    expect(complete.order).toBe(partial.order)
    expect(complete.nodes).toBe(partial.nodes)
    expect(complete.locations.getTurn(1)).not.toBe(beforeKeys)
    expect(complete.order.map(key => complete.nodes.get(key)?.kind)).toEqual([
      'user', 'turn-process', 'context', 'assistant-step', 'assistant-step', 'turn-tail',
    ])

    act(() => {
      turnData.publish()
      builder.publish()
      h.set({ chat: complete, hasMore: false })
    })
    expect(turnProcessControl(view.container)).toBe(toggle)
    expect(toggle.disabled).toBe(false)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(processRow.getAttribute('hidden')).toBe('until-found')
    expect(view.getByText('final answer').closest('[hidden]')).toBeNull()
  })

  it('keeps a manual expansion when the reader returns from another view', () => {
    const host = document.createElement('div')
    host.setAttribute('data-conversation-scroll', '')
    Object.defineProperty(host, 'scrollHeight', { value: 2_000, writable: true, configurable: true })
    Object.defineProperty(host, 'clientHeight', { value: 500, writable: true, configurable: true })
    Object.defineProperty(host, 'scrollTop', { value: 0, writable: true, configurable: true })
    document.body.appendChild(host)
    try {
      const first = reasoningAssistant(2, 'first thought', 1, 1)
      const h = makeHarness({
        nodes: [user(1, 'question'), first, assistant(4, 'new answer', 1, 2)],
        turnEnds: new Map([[1, 5]]),
        turnTimings: new Map([[1, { startTime: 0, endTime: 5_000 }]]),
      })
      const view = render(<h.ChatView {...h.props} />, { container: host })
      fireEvent.click(turnProcessControl(view.container)!)
      expect(turnProcessControl(view.container)?.getAttribute('aria-expanded')).toBe('true')

      view.rerender(<div />)
      view.rerender(<h.ChatView {...h.props} />)
      expect(turnProcessControl(view.container)?.getAttribute('aria-expanded')).toBe('true')
    } finally {
      host.remove()
    }
  })

  it('withholds assistant IconActions while the turn is still running', () => {
    const h = makeHarness({
      runningCalls: [runningCall('a')],
      nodes: [
        user(1, 'first'),
        assistant(2, 'previous answer', 1),
        user(4, 'second'),
        assistant(5, 'mid-turn text', 2),
      ],
      // Boundary seqs follow the log: a turn/end is strictly after its own nodes.
      turnEnds: new Map([[1, 3]]),
    }, { running: true })
    const view = render(<h.ChatView {...h.props} />)
    // 2 user + the settled turn-1 tail, which keeps its seat while a later
    // turn runs; turn 2's narration stays chrome-free while its tool runs, so
    // the footer never appears and then moves.
    expect(view.getAllByRole('button', { name: '复制' })).toHaveLength(3)
    expect(view.getByText('mid-turn text')).toBeTruthy()
    // turn/end lands: the same node becomes the settled answer and takes the seat.
    act(() => {
      h.setSession({ running: false })
      h.setChat({ runningCalls: [], turnEnds: new Map([[1, 3], [2, 6]]) })
    })
    expect(view.getAllByRole('button', { name: '复制' })).toHaveLength(4)
  })

  it('the assistant footer omits turn run time', () => {
    const h = makeHarness({
      nodes: [
        user(1, 'hi'), // time 1_000
        assistant(2, 'mid-turn text', 1, 1),
        assistant(16, 'final answer', 1, 2),
        toolResult(18, 'trailing'),
      ],
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 20_000 }]]),
      turnEnds: new Map([[1, 20]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    // The exact turn/end includes trailing tool activity after the final text.
    expect(view.container.querySelector('[data-turn-tail="1"]')?.textContent).not.toContain('已完成，用时 19秒')
  })

  it('the assistant footer omits hour-scale run time', () => {
    const h = makeHarness({
      nodes: [
        user(1, 'hi'),
        assistant(2, 'mid-turn text', 1, 1),
        assistant(16, 'final answer', 1, 2),
        toolResult(18, 'trailing'),
      ],
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 3_904_000 }]]),
      turnEnds: new Map([[1, 20]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.container.querySelector('[data-turn-tail="1"]')?.textContent)
      .not.toContain('已完成，用时 1小时5分3秒')
  })

  it('the settled footer shows usage only in Detailed mode', () => {
    const first: AssistantMessageNode = {
      kind: 'assistant', seq: 2, time: 2_000, turn: 1, step: 1, blocks: [{ kind: 'text', text: 'mid' }],
      usage: { outputTokens: 40 },
    }
    const second: AssistantMessageNode = {
      kind: 'assistant', seq: 16, time: 16_000, turn: 1, step: 2, blocks: [{ kind: 'text', text: 'final' }],
      usage: { outputTokens: 60 },
    }
    const h = makeHarness({
      nodes: [user(1, 'hi'), first, second],
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 20_000 }]]),
      turnEnds: new Map([[1, 20]]),
      turnUsages: new Map([[1, {
        uncachedInputTokens: 5_060,
        cacheReadTokens: 4_940,
        outputTokens: 100,
        totalTokens: 10_100,
      }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    // The usage pill carries the compact total; cache hit stays dialog-only.
    const trigger = view.getByRole('button', { name: /用量 10\.1K tok/ })
    expect(trigger.textContent).toBe('用量 10.1K tok')
    expect(view.queryByRole('dialog')).toBeNull()
    fireEvent.click(trigger)
    const dialog = view.getByRole('dialog')
    expect(dialog.getAttribute('aria-label')).toBe('本轮用量')
    expect(dialog.firstChild?.textContent).toBe('本轮用量10,100 tok')
    expect(dialog.textContent).toContain('缓存命中49.4%')
    expect(dialog.textContent).toContain('未缓存输入5,060 tok')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(view.queryByRole('dialog')).toBeNull()
    const footer = view.container.querySelector<HTMLElement>('[data-turn-tail="1"]')!
    expect(within(footer).queryByRole('button', { name: /用时/ })).toBeNull()
    expect(turnProcessControl(view.container)?.textContent).toBe('已完成，用时 19秒')
    act(() => { h.setPerformanceUsage('compact') })
    expect(view.queryByRole('button', { name: /用量/ })).toBeNull()
    act(() => { h.setPerformanceUsage('detailed') })
    expect(view.getByRole('button', { name: /用量/ })).toBeTruthy()
  })

  it('summarizes an interrupted turn as stopped, without elapsed time, and keeps it open', () => {
    const answer: AssistantMessageNode = {
      kind: 'assistant', seq: 2, time: 2_000, turn: 1, step: 1, blocks: [{ kind: 'text', text: 'answer' }],
    }
    const h = makeHarness({ chat: chatSnapshotFixture({
      nodes: [user(1, 'hi'), answer, turnError(3, 'INTERRUPTED')],
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 20_000 }]]),
      turnEnds: new Map([[1, 3]]),
      turnEndReasons: new Map([[1, { kind: 'interrupted' }]]),
    }) })
    const view = render(<h.ChatView {...h.props} />)
    const control = turnProcessControl(view.container)
    expect(control?.textContent).toBe('已停止')
    expect(control?.disabled).toBe(true)
    expect(view.getByText('任务已停止')).toBeTruthy()
  })

  it('withholds the usage-details trigger when turn usage is outside the window', () => {
    const settled: AssistantMessageNode = {
      kind: 'assistant', seq: 2, time: 2_000, turn: 1, step: 1, blocks: [{ kind: 'text', text: 'answer' }],
      usage: { outputTokens: 40 },
    }
    const h = makeHarness({
      nodes: [user(1, 'hi'), settled],
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 20_000 }]]),
      turnEnds: new Map([[1, 20]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const footer = view.container.querySelector<HTMLElement>('[data-turn-tail="1"]')!
    expect(within(footer).queryByRole('button', { name: /用时/ })).toBeNull()
    expect(turnProcessControl(view.container)?.textContent).toBe('已完成，用时 19秒')
    expect(view.queryByRole('button', { name: /用量/ })).toBeNull()
  })

  it('withholds ttft and throughput while the turn is still running', () => {
    const settled: AssistantMessageNode = {
      kind: 'assistant', seq: 2, time: 2_000, turn: 1, step: 1, blocks: [{ kind: 'text', text: 'answer' }],
      usage: { outputTokens: 10 },
    }
    const h = makeHarness({
      nodes: [user(1, 'hi'), settled],
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
      turnEnds: new Map(),
    }, { running: true })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.queryByText(/首 token|tok\/s/)).toBeNull()
  })

  it('keeps only the latest turn tail actions permanently visible', () => {
    const h = makeHarness({
      nodes: [
        user(1, 'hi'),
        assistant(2, 'answer'),
        user(4, 'again'),
        assistant(5, 'later answer', 2),
      ],
      turnTimings: new Map([
        [1, { startTime: 1_000, endTime: 2_000 }],
        [2, { startTime: 4_000, endTime: 5_000 }],
      ]),
      turnEnds: new Map([[1, 3], [2, 6]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const tails = view.container.querySelectorAll('[data-turn-tail]')
    expect(new Map([...tails].map(tail => [
      tail.getAttribute('data-turn-tail'), tail.getAttribute('data-actions-reveal'),
    ]))).toEqual(new Map([['1', 'hover'], ['2', 'always']]))
    expect(view.container.querySelectorAll('[data-chat-flow-kind="user"]')).toHaveLength(2)
  })

  it('the run-time label is withheld when the turn start is outside the window', () => {
    const h = makeHarness({
      nodes: [assistant(16, 'tail without trigger')],
      turnEnds: new Map([[1, 16]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.queryByText(/用时/)).toBeNull()
  })

  it('enables fork only on the finalized assistant at the completed transcript tail', () => {
    const h = makeHarness({
      nodes: [user(1, 'question'), assistant(2, 'answer')],
      turnEnds: new Map([[1, 3]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    // The user bubble offers no branch; the settled answer's is live.
    const buttons = view.getAllByRole('button', { name: '在新对话中分支' })
    expect(buttons).toHaveLength(1)
    expect(buttons[0]!.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(buttons[0]!)
    expect(h.forkAt.mock.calls).toEqual([[3]])
  })

  it('separates inherited history from the forked Session\'s own messages', () => {
    const base = chatSnapshotFixture({ nodes: [user(1, 'inherited question'), user(3, 'own question')] })
    const divider: ChatNode<'inherited-history'> = {
      key: 'fixture:inherited-history', id: 'inherited-history', target: 'chat', kind: 'inherited-history',
      anchorSeq: 2, visibility: 'visible', location: { kind: 'session' }, data: {},
    }
    const chat = new ChatSnapshotBuilder().replace({ nodes: [...base.nodes.values(), divider], timeline: base.timeline })
    const h = makeHarness({}, {}, chat)
    const view = render(<h.ChatView {...h.props} />)
    const separator = view.getByRole('separator', { name: '以上为继承的历史消息' })
    const inherited = view.getByText('inherited question')
    const own = view.getByText('own question')
    expect(inherited.compareDocumentPosition(separator) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(separator.compareDocumentPosition(own) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(separator.querySelector('[data-icon="dsw-icon-branch-outline-regular"]')).not.toBeNull()
  })

  it('draws no divider in a rewind child, whose inherited history is its own', () => {
    const base = chatSnapshotFixture({ nodes: [user(1, 'inherited question'), user(3, 'own question')] })
    const divider: ChatNode<'inherited-history'> = {
      key: 'fixture:inherited-history', id: 'inherited-history', target: 'chat', kind: 'inherited-history',
      anchorSeq: 2, visibility: 'visible', location: { kind: 'session' }, data: {},
    }
    const chat = new ChatSnapshotBuilder().replace({ nodes: [...base.nodes.values(), divider], timeline: base.timeline })
    const h = makeHarness({}, {}, chat, { [SID]: { id: SID, origin: 'rewind', parentId: 'source' as SessionId } as SessionListState['byId'][SessionId] })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.queryByRole('separator', { name: '以上为继承的历史消息' })).toBeNull()
    view.getByText('inherited question')
    view.getByText('own question')
  })

  it('requests no older pages and keeps the whole-log outline out of the rail while inherited history is folded', async () => {
    const base = chatSnapshotFixture({
      nodes: [userInTurn(6, 'own question', 3), assistant(7, 'own answer', 3),
        userInTurn(9, 'own follow-up', 4), assistant(10, 'own second answer', 4)],
      turnEnds: new Map([[3, 7], [4, 10]]),
    })
    const divider: ChatNode<'inherited-history'> = {
      key: 'fixture:inherited-history', id: 'inherited-history', target: 'chat', kind: 'inherited-history',
      anchorSeq: 5, visibility: 'visible', location: { kind: 'session' }, data: {},
    }
    const chat = new ChatSnapshotBuilder().replace({ nodes: [divider, ...base.nodes.values()], timeline: base.timeline })
    const h = makeHarness({}, { hasMore: true }, chat)
    h.setOutline([{ turn: 1, seq: 1, prompt: 'inherited question', response: 'inherited answer' }])
    h.setInheritedHistoryFolded(true)
    const view = render(<h.ChatView {...h.props} />)
    expect(view.queryByRole('button', { name: '加载更早' })).toBeNull()
    const rail = within(await view.findByRole('navigation', { name: '轮次导航' }))
    rail.getByRole('button', { name: '跳转到第 3 轮' })
    expect(rail.queryByRole('button', { name: '加载并跳转到第 1 轮' })).toBeNull()

    act(() => { h.setInheritedHistoryFolded(false) })
    view.getByRole('button', { name: '加载更早' })
    await waitFor(() => { rail.getByRole('button', { name: '加载并跳转到第 1 轮' }) })
    expect(h.loadOlder).not.toHaveBeenCalled()
  })

  it('keeps fork enabled at the Turn end when the indexed Turn has a later steering Node', () => {
    const base = chatSnapshotFixture({
      nodes: [user(1, 'question'), assistant(2, 'answer')],
      turnEnds: new Map([[1, 4]]),
    })
    const later: ChatNode<'steering'> = {
      key: 'fixture:steering:3', id: '3', target: 'chat', kind: 'steering',
      anchorSeq: 3, visibility: 'visible',
      location: { kind: 'turn', turn: base.timeline.turns.get(1)! },
      data: steering(3, 'change direction', 1),
    }
    const builder = new ChatSnapshotBuilder()
    const chat = builder.replace({ nodes: [...base.nodes.values(), later], timeline: base.timeline })
    const h = makeHarness({}, {}, chat)
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('change direction')).toBeTruthy()
    expect(chat.locations.getTurn(1)).toContain(later.key)
    const branch = view.getByRole('button', { name: '在新对话中分支' })
    expect(branch.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(branch)
    expect(h.forkAt.mock.calls).toEqual([[4]])
  })

  it('disables fork and reveals the unavailable reason on an interrupted Turn', () => {
    const chat = chatSnapshotFixture({
      nodes: [user(1, 'question'), assistant(2, 'answer')],
      turnEnds: new Map([[1, 4]]),
      turnEndReasons: new Map([[1, { kind: 'interrupted' }]]),
    })
    const h = makeHarness({}, {}, chat)
    const view = render(<h.ChatView {...h.props} />)
    const branch = view.getByRole('button', { name: '在新对话中分支' })
    expect(branch.getAttribute('aria-disabled')).toBe('true')
    fireEvent.pointerDown(branch, { pointerType: 'touch' })
    fireEvent.click(branch)
    expect(h.forkAt).not.toHaveBeenCalled()
    expect(view.getByRole('tooltip', { hidden: true }).textContent).toBe(h.props.t('message.branchUnavailable'))
    fireEvent.pointerDown(branch, { pointerType: 'touch' })
    fireEvent.click(branch)
    expect(view.queryByRole('tooltip', { hidden: true })).toBeNull()
  })

  it('offers user-message actions to each durable user message with its id, and none to steering or synthetic rows', () => {
    const base = chatSnapshotFixture({
      nodes: [user(1, 'question'), assistant(2, 'answer')],
      turnTimings: new Map([[1, { startTime: 0 }]]),
      turnEnds: new Map([[1, 4]]),
    })
    const turn = base.timeline.turns.get(1)!
    const messageId = brandString<MessageId>('m1')
    const prompt: ChatNode<'user'> = {
      key: 'fixture:user:1', id: '1', target: 'chat', kind: 'user',
      anchorSeq: 1, visibility: 'visible', location: { kind: 'turn', turn }, data: { ...user(1, 'question'), messageId },
    }
    const mid: ChatNode<'steering'> = {
      key: 'fixture:steering:3', id: '3', target: 'chat', kind: 'steering',
      anchorSeq: 3, visibility: 'visible', location: { kind: 'turn', turn }, data: steering(3, 'change direction', 1),
    }
    const chat = new ChatSnapshotBuilder().replace({
      nodes: [prompt, ...[...base.nodes.values()].filter(node => node.kind !== 'user'), mid], timeline: base.timeline,
    })
    const h = makeHarness({}, {}, chat)
    const view = render(<h.ChatView {...h.props} />)
    // The durable prompt offers the actions; the steering message does not.
    expect(view.container.querySelectorAll('[data-user-action-probe]')).toHaveLength(1)
    expect(h.userActionOwners).toEqual([{ messageId }])
    view.unmount()
    // A synthetic projection carries no messageId, so it addresses no durable message and offers no actions.
    const synthetic = new ChatSnapshotBuilder().replace({
      nodes: [{ ...prompt, data: user(1, 'question') }, mid], timeline: base.timeline,
    })
    const none = makeHarness({}, {}, synthetic)
    const syntheticView = render(<none.ChatView {...none.props} />)
    expect(syntheticView.container.querySelectorAll('[data-user-action-probe]')).toHaveLength(0)
    expect(none.userActionOwners).toEqual([])
  })

  it('keeps final content actions and branches at the Turn end when Tool and interrupted Think follow it', () => {
    const interruptedThink: AssistantMessageNode = {
      kind: 'assistant', seq: 4.1, time: 4_100, turn: 1, step: 2,
      blocks: [{ kind: 'reasoning', text: 'bad path' }], interrupted: true,
    }
    const h = makeHarness({
      nodes: [user(1, 'question'), assistant(2, 'answer'), toolResult(3, 'a'), interruptedThink],
      turnEnds: new Map([[1, 5]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getAllByRole('button', { name: '复制' })).toHaveLength(2)
    const buttons = view.getAllByRole('button', { name: '在新对话中分支' })
    expect(buttons).toHaveLength(1)
    expect(buttons[0]!.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(buttons[0]!)
    expect(h.forkAt.mock.calls).toEqual([[5]])
  })

  it('omits the Turn Tail branch action when the Session access snapshot excludes session/fork', () => {
    const h = makeHarness({ nodes: [user(1, 'question'), assistant(2, 'answer')], turnEnds: new Map([[1, 3]]) })
    const useAccess = vi.fn((endpoint: string) => endpoint !== 'session/fork')
    // Chat Node renderers read the harness's standard props object, so the override goes there.
    Object.assign(h.props, { useAccess })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getAllByRole('button', { name: '复制' }).length).toBeGreaterThan(0)
    expect(view.queryByRole('button', { name: '在新对话中分支' })).toBeNull()
    expect(useAccess).toHaveBeenCalledWith('session/fork')
  })

  it('renders assistant Markdown across history, streaming, final, and interrupted states while user text stays literal', () => {
    const markdown = '# Rendered\n\n- **one**\n- `two`'
    const h = makeHarness({ nodes: [user(1, markdown), assistant(2, markdown)] })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.container.querySelectorAll('h1')).toHaveLength(1)
    const literal = view.getByText((_content, element) => (
      element?.tagName === 'SPAN' && element.childElementCount === 0 && element.textContent === markdown
    ))
    expect(literal.querySelector('h1')).toBeNull()

    act(() => {
      h.setChat({ partial: { turn: 2, step: 1, blocks: [{ kind: 'text', text: markdown }] } })
    })
    expect(view.container.querySelectorAll('h1')).toHaveLength(2)
    expect(view.container.querySelector('[data-streaming="true"] h1')?.textContent).toBe('Rendered')

    act(() => {
      h.setChat({
        nodes: [user(1, markdown), assistant(2, markdown), assistant(3, markdown)],
        partial: null,
      })
    })
    expect(view.container.querySelectorAll('h1')).toHaveLength(2)
    expect(view.container.querySelector('[data-streaming="true"]')).toBeNull()

    act(() => {
      h.setChat({
        nodes: [
          user(1, markdown),
          assistant(2, markdown, 1, 1),
          { ...assistant(3, markdown, 1, 2), interrupted: true },
        ],
      })
    })
    expect(view.getByText('已停止')).toBeTruthy()
    expect(view.container.querySelectorAll('h1')).toHaveLength(2)
  })

  it('hands each final-language fence to the Chat fence slot', () => {
    const markdown = '```TS\nconst a = 1\n```'
    const h = makeHarness({ nodes: [user(1, markdown), assistant(2, markdown)] })
    render(<h.ChatView {...h.props} />)
    expect(h.fenceCalls).toContainEqual({ owner: { lang: 'ts', code: 'const a = 1', streaming: false }, entryKey: 'ts' })
    expect(document.querySelector('.md-code-block pre')?.textContent).toBe('const a = 1')
  })

  it('streaming partial frames update the tail without replacing a sibling Tool row', () => {
    const h = makeHarness({
      nodes: [user(1, 'q'), assistant(2, 'old answer'), toolResult(3, 'a')],
    })
    const view = render(<h.ChatView {...h.props} />)
    const tool = view.getByTestId('tool-seat-a')
    const beforeHtml = tool.innerHTML
    act(() => {
      h.setChat({ partial: { turn: 2, step: 1, blocks: [{ kind: 'text', text: 'streaming…' }] } })
    })
    act(() => {
      h.setChat({ partial: { turn: 2, step: 1, blocks: [{ kind: 'text', text: 'streaming… more' }] } })
    })
    expect(view.getByText('streaming… more')).toBeTruthy()
    expect(view.getByTestId('tool-seat-a')).toBe(tool)
    expect(tool.innerHTML).toBe(beforeHtml)
  })

  it('streaming leaves neighbor tool rows and history items at zero re-renders', () => {
    const h = makeHarness({
      nodes: [user(1, 'q'), assistant(2, 'old'), toolResult(3, 'a')],
    })
    // Count renderSlot invocations: the memo boundary holds when CallRow does
    // not re-render, so the row's renderSlot call count freezes during chunks.
    let rowRenders = 0
    h.setNodeRenderer((key, owner) => {
      if (key !== 'conversation.chat.node'
        || owner.node.kind !== 'tool-call') return null
      rowRenders += 1
      return <div data-testid="counting-row" />
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByTestId('counting-row')).toBeTruthy()
    const afterMount = rowRenders
    act(() => {
      h.setChat({ partial: { turn: 2, step: 1, blocks: [{ kind: 'text', text: 'chunk1' }] } })
    })
    act(() => {
      h.setChat({ partial: { turn: 2, step: 1, blocks: [{ kind: 'text', text: 'chunk1 chunk2' }] } })
    })
    expect(rowRenders).toBe(afterMount)
  })

  it('hands running calls to a live Tool group', withClock(2_000, () => {
    const h = makeHarness({
      runningCalls: [runningCall('r1')],
      turnTimings: new Map([[2, { startTime: 0 }]]),
    }, { running: true })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByTestId('tool-seat-r1')).toBeTruthy()
    expect(h.toolOwners[0]?.block).toMatchObject({ callId: 'r1', argsRaw: '{"command":"cmd-r1"}' })
    expect(view.getByRole('status').textContent).toBe('深度求索中')
    expect(turnProcessControl(view.container)).toBeNull()
    expect(runningContent(view.container)?.textContent).toMatch(/^深度求索中，用时 \d+秒 ···$/)
  }))

  it('keeps the Tool renderer mounted when a running call settles into log order', () => {
    const mounted = vi.fn()
    const unmounted = vi.fn()
    function StatefulToolNode({ node }: { readonly node: ChatNode<'tool-call'> }) {
      useEffect(() => {
        mounted()
        return () => { unmounted() }
      }, [])
      const root = node.data.root
      return (
        <div data-testid="stateful-tool" data-state={'kind' in root ? 'settled' : 'running'}>
          {root.callId}
        </div>
      )
    }

    const h = makeHarness({
      nodes: [user(1, 'q'), assistant(4, 'later')],
      runningCalls: [runningCall('r1')],
    }, { running: true })
    h.setNodeRenderer((key, owner, opts) => {
      const routed = owner
      return key === 'conversation.chat.node' && routed.node.kind === 'tool-call'
        ? <StatefulToolNode node={routed.node} />
        : opts.fallback ?? null
    })
    const view = render(<h.ChatView {...h.props} />)
    const tool = view.getByTestId('stateful-tool')
    const row = view.container.querySelector('[data-chat-flow-key="fixture:tool:r1"]')
    expect(tool.dataset.state).toBe('running')
    expect(mounted).toHaveBeenCalledTimes(1)

    act(() => {
      h.setChat({
        nodes: [user(1, 'q'), toolResult(3, 'r1'), assistant(4, 'later')],
        runningCalls: [],
      })
      h.setSession({ running: false })
    })

    expect(view.getByTestId('stateful-tool')).toBe(tool)
    expect(view.container.querySelector('[data-chat-flow-key="fixture:tool:r1"]')).toBe(row)
    expect(tool.dataset.state).toBe('settled')
    expect(mounted).toHaveBeenCalledTimes(1)
    expect(unmounted).not.toHaveBeenCalled()
  })

  it('the running clock uses turn/start, ignores steering, and stays out of the live region', withClock(126_000, () => {
    const startTime = 1_000
    const trigger = { ...userInTurn(1, 'go', 1), time: 120_000 }
    const h = makeHarness(
      { nodes: [trigger], turnTimings: new Map([[1, { startTime }]]) },
      { running: true },
    )
    const view = render(<h.ChatView {...h.props} />)
    const status = view.getByRole('status')
    const content = runningContent(view.container)!
    expect(content.textContent).toMatch(/^深度求索中，用时 \d+分\d+秒 ···$/)
    expect(turnProcessControl(view.container)).toBeNull()
    expect(status.textContent).toBe('深度求索中')
    expect(status.getAttribute('aria-live')).toBe('polite')
    expect(status.getAttribute('aria-atomic')).toBe('true')
    expect(content.closest('[aria-live]')).toBeNull()
    expect(view.container.querySelector('[data-chat-flow-kind="assistant-step"]')).toBeNull()
    act(() => {
      h.setSession({ inbox: testInboxView({ steering: [{
        id: 'steering-occurrence' as never,
        content: [{ type: 'text', text: 'also' }],
        role: 'user', source: { kind: 'user' },
      }] }) })
    })
    expect(content.textContent).toMatch(/^深度求索中，用时 \d+分\d+秒 ···$/)
    const beforeTick = content.textContent
    act(() => { vi.advanceTimersByTime(2_000) })
    expect(content.textContent).toMatch(/^深度求索中，用时 \d+分\d+秒 ···$/)
    expect(content.textContent).not.toBe(beforeTick)
    expect(view.getByRole('status')).toBe(status)
    expect(status.textContent).toBe('深度求索中')
    act(() => {
      h.setSession({ inbox: EMPTY_INBOX_DISPLAY })
      h.setChat({ nodes: [trigger, { ...steering(2, 'also', 1), time: 128_000 }] })
    })
    expect(runningContent(view.container)).toBe(content)
    expect(content.textContent).toMatch(/^深度求索中，用时 \d+分\d+秒 ···$/)
    expect(view.getByText('also').closest('[data-pending-steering]')).toBeNull()
    act(() => { vi.advanceTimersByTime(1_000) })
    expect(content.textContent).toMatch(/^深度求索中，用时 \d+分\d+秒 ···$/)
    expect(status.textContent).toBe('深度求索中')
    view.unmount()
    expect(vi.getTimerCount()).toBe(0)
  }))

  it('the running clock freezes while the connection is recovering', withClock(10_000, () => {
    const h = makeHarness(
      { nodes: [{ ...userInTurn(1, 'go', 1), time: 2_000 }], turnTimings: new Map([[1, { startTime: 1_000 }]]) },
      { running: true },
    )
    const view = render(<h.ChatView {...h.props} />)
    const content = runningContent(view.container)!
    expect(content.textContent).toBe('深度求索中，用时 9秒 ···')
    act(() => { h.setConnection('connecting') })
    act(() => { vi.advanceTimersByTime(5_000) })
    expect(content.textContent).toBe('深度求索中，用时 9秒 ···')
    act(() => { h.setConnection('disconnected') })
    act(() => { vi.advanceTimersByTime(5_000) })
    expect(content.textContent).toBe('深度求索中，用时 9秒 ···')
    act(() => { h.setConnection('connected') })
    expect(content.textContent).toBe('深度求索中，用时 19秒 ···')
  }))

  it('the running clock reads hours once the turn passes an hour', withClock(3_600_000, () => {
    const startTime = 1_000
    const trigger = { ...userInTurn(1, 'go', 1), time: startTime + 1 }
    const h = makeHarness(
      { nodes: [trigger], turnTimings: new Map([[1, { startTime }]]) },
      { running: true },
    )
    const view = render(<h.ChatView {...h.props} />)
    const content = runningContent(view.container)!
    expect(content.textContent).toMatch(/^深度求索中，用时 \d+分\d+秒 ···$/)
    act(() => { vi.advanceTimersByTime(1_000) })
    expect(content.textContent).toMatch(/^深度求索中，用时 \d+小时\d+分\d+秒 ···$/)
    const hourlyText = content.textContent
    act(() => { vi.advanceTimersByTime(303_000) })
    expect(content.textContent).toMatch(/^深度求索中，用时 \d+小时\d+分\d+秒 ···$/)
    expect(content.textContent).not.toBe(hourlyText)
    expect(view.getByRole('status').textContent).toBe('深度求索中')
    view.unmount()
    expect(vi.getTimerCount()).toBe(0)
  }))

  it('hands each ordered root call to the keyed business-node slot', () => {
    const block = toolResult(3, 'a')
    const h = makeHarness({ nodes: [block] })
    const calls: { key: string; owner: object; entryKey?: string }[] = []
    h.setNodeRenderer((key, owner, opts) => {
      calls.push({ key, owner, ...(opts.entryKey !== undefined ? { entryKey: opts.entryKey } : {}) })
      return opts.fallback ?? null
    })
    render(<h.ChatView {...h.props} />)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      key: 'conversation.chat.node',
      owner: { node: { kind: 'tool-call' } },
      entryKey: 'tool-call',
    })
    const owner = calls[0]?.owner as RoutedChatNodeOwner
    expect((owner.node.data as { readonly root: ToolCallBlock }).root).toBe(block)
    expect(owner.openFile).not.toBe(h.openFile)
    owner.openFile('src/a.ts')
    expect(h.openFile).toHaveBeenCalledWith('src/a.ts')
    owner.inspectCall?.('a')
    expect(h.openView).toHaveBeenCalledWith('trajectory', { kind: 'tool-call', callId: 'a' })
  })

  it('shows a Host open refusal with the reason and retries the same path', async () => {
    const openFile = vi.fn<(path: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('xdg-open is not available'))
      .mockResolvedValueOnce(undefined)
    const h = makeHarness({ nodes: [toolResult(3, 'a')] })
    h.props.openFile = openFile
    render(<h.ChatView {...h.props} />)
    await act(async () => { h.toolOwners[0]!.openFile('src/a.ts') })
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: '无法打开文件' })).toBeTruthy()
    })
    expect(screen.getByRole('dialog', { name: '无法打开文件' }).textContent).toContain('xdg-open is not available')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重试' })) })
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    expect(openFile).toHaveBeenCalledTimes(2)
    expect(openFile).toHaveBeenNthCalledWith(1, 'src/a.ts')
    expect(openFile).toHaveBeenNthCalledWith(2, 'src/a.ts')
  })

  it('keeps a non-Error Host refusal visible and dismisses it on cancel', async () => {
    const openFile = vi.fn<(path: string) => Promise<void>>()
      .mockRejectedValueOnce('permission denied')
    const h = makeHarness({ nodes: [toolResult(3, 'a')] })
    h.props.openFile = openFile
    render(<h.ChatView {...h.props} />)
    await act(async () => { h.toolOwners[0]!.openFile('notes.md') })
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: '无法打开文件' }).textContent).toContain('permission denied')
    })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(openFile).toHaveBeenCalledTimes(1)
  })

  it('substitutes the unknown-open copy when the Host refusal has no text', async () => {
    const openFile = vi.fn<(path: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error(''))
    const h = makeHarness({ nodes: [toolResult(3, 'a')] })
    h.props.openFile = openFile
    render(<h.ChatView {...h.props} />)
    await act(async () => { h.toolOwners[0]!.openFile('empty.ts') })
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: '无法打开文件' }).textContent).toContain('无法打开此文件')
    })
  })

  it('ignores a Host refusal that settles after the dialog is dismissed', async () => {
    let rejectRetry!: (error: unknown) => void
    const openFile = vi.fn<(path: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('first refusal'))
      .mockImplementationOnce(() => new Promise<void>((_resolve, reject) => {
        rejectRetry = reject
      }))
    const h = makeHarness({ nodes: [toolResult(3, 'a')] })
    h.props.openFile = openFile
    render(<h.ChatView {...h.props} />)
    await act(async () => { h.toolOwners[0]!.openFile('src/a.ts') })
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: '无法打开文件' }).textContent).toContain('first refusal')
    })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重试' })) })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await act(async () => { rejectRetry(new Error('late refusal')) })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('ignores a Host open that succeeds after the dialog is dismissed', async () => {
    let resolveRetry!: () => void
    const openFile = vi.fn<(path: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('first refusal'))
      .mockImplementationOnce(() => new Promise<void>((resolve) => {
        resolveRetry = () => { resolve() }
      }))
    const h = makeHarness({ nodes: [toolResult(3, 'a')] })
    h.props.openFile = openFile
    render(<h.ChatView {...h.props} />)
    await act(async () => { h.toolOwners[0]!.openFile('src/a.ts') })
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: '无法打开文件' }).textContent).toContain('first refusal')
    })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重试' })) })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await act(async () => { resolveRetry() })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('prepend preserves a semantic row; a trailing user node force-scrolls', async () => {
    const h = makeHarness(
      { nodes: [user(5, 'later'), assistant(6, 'a')] },
      { hasMore: true },
    )
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
    // jsdom has no layout: fake the metrics the anchor math reads.
    Object.defineProperty(scroller, 'scrollHeight', { value: 1000, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 400, writable: true })
    const anchored = view.container.querySelector('[data-chat-flow-key="fixture:user:5"]') as HTMLDivElement
    let anchoredTop = 100
    vi.spyOn(anchored, 'getBoundingClientRect').mockImplementation(
      () => ({ top: anchoredTop, bottom: anchoredTop + 40 } as DOMRect),
    )
    readerScroll(scroller, 80)
    fireEvent.click(view.getByText('加载更早'))
    await historyFrame()
    act(() => { h.prepareOlder(() => {
      Object.defineProperty(scroller, 'scrollHeight', { value: 1600, writable: true })
      anchoredTop = 700
      h.setChat({ nodes: [user(1, 'old'), assistant(2, 'b'), user(5, 'later'), assistant(6, 'a')] })
    }) })
    await historyFrame()
    expect(h.consumeOlder).toHaveBeenCalledOnce()
    expect(scroller.scrollTop).toBe(680) // reader offset 80 + the anchored row's 600px shift
    // A new trailing user bubble (own words) force-scrolls to the bottom.
    act(() => {
      h.setChat({
        nodes: [user(1, 'old'), assistant(2, 'b'), user(5, 'later'), assistant(6, 'a'), user(9, 'mine')],
      })
    })
    expect(scroller.scrollTop).toBe(1200)
  })

  it('restores a one-shot prepend landing after immediate remount before scroll delivery', async () => {
    const host = document.createElement('div')
    host.dataset.conversationScroll = ''
    document.body.append(host)
    let paged = false
    Object.defineProperties(host, {
      clientHeight: { value: 200 },
      scrollHeight: { get: () => paged ? 1200 : 200 },
    })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === host) return new DOMRect(0, 0, 500, 200)
      const offset = this.dataset.chatAnchorKey === 'fixture:user:5' ? 20 + (paged ? 200 : 0) : 0
      return new DOMRect(0, offset - host.scrollTop, 500, 40)
    })
    try {
      const h = makeHarness({ nodes: [user(5, 'retained prompt'), assistant(6, 'answer')] }, { hasMore: true })
      const view = render(<h.ChatView {...h.props} />, { container: host })
      expect(host.scrollTop).toBe(0)
      expect(h.chatScroll.read()).toBeNull()
      fireEvent.click(view.getByRole('button', { name: '加载更早' }))
      await historyFrame()
      act(() => { h.prepareOlder(() => {
        paged = true
        h.setChat({ nodes: [user(1, 'earlier'), assistant(2, 'old answer'), user(5, 'retained prompt'), assistant(6, 'answer')] })
      }) })
      await historyFrame()
      expect(host.scrollTop).toBe(200)
      // A navigation can remove the view before the browser delivers the scroll caused by compensation.
      view.rerender(<div />)
      host.scrollTop = 0
      view.rerender(<h.ChatView {...h.props} />)
      expect(host.scrollTop).toBe(200)
      expect(h.chatScroll.read()).toMatchObject({ anchorKey: 'fixture:user:5', anchorTop: 20, scrollTop: 200 })
    } finally {
      host.remove()
    }
  })

  it('settles a top prepend with unchanged node order before a later unrelated append', async () => {
    const h = makeHarness({ nodes: [user(5, 'retained'), assistant(6, 'answer')] }, { hasMore: true })
    h.chatScroll.save({ anchorKey: 'fixture:user:5', anchorTop: 0, scrollTop: 0 })
    vi.spyOn(ChatViewport.prototype, 'confirmHistoryStart').mockReturnValue(true)
    const begin = vi.spyOn(ChatViewport.prototype, 'beginHistoryPrepend')
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
    Object.defineProperties(scroller, {
      scrollHeight: { configurable: true, value: 1500 },
      clientHeight: { configurable: true, value: 200 },
    })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === scroller) return new DOMRect(0, 0, 500, 200)
      const offset = this.dataset.chatAnchorKey === 'fixture:user:5' ? 0 : 400
      return new DOMRect(0, offset - scroller.scrollTop, 500, 40)
    })
    readerScroll(scroller, 300)
    await historyFrame()
    readerScroll(scroller, 0)
    act(() => { h.prepareOlder(() => { h.setSession({ hasMore: false }) }) })
    await historyFrame()
    expect(begin).toHaveBeenCalledOnce()
    expect(h.consumeOlder).toHaveBeenCalledOnce()
    readerScroll(scroller, 300)
    const write = vi.spyOn(scroller, 'scrollTop', 'set')
    act(() => { h.setChat({ nodes: [user(5, 'retained'), assistant(6, 'answer'), assistant(7, 'later reply')] }) })
    expect(scroller.scrollTop).toBe(300)
    expect(write).not.toHaveBeenCalled()
  })

  it('back-to-bottom cancels pending history consumption without reviving it when the page arrives', async () => {
    const h = makeHarness({ nodes: [user(9, 'late')] }, { hasMore: true })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
    Object.defineProperty(scroller, 'scrollHeight', { value: 800, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 200, writable: true })
    readerScroll(scroller, 50)
    fireEvent.click(view.getByText('加载更早'))
    await historyFrame()
    fireEvent.click(view.getByLabelText('回到底部'))
    act(() => { h.prepareOlder(() => {
      Object.defineProperty(scroller, 'scrollHeight', { value: 1_300, writable: true })
      h.setChat({ nodes: [assistant(2, 'older'), user(9, 'late')] })
    }) })
    await historyFrame()
    expect(h.consumeOlder).not.toHaveBeenCalled()
    expect(scroller.scrollTop).toBe(600)
    expect(view.queryByText('older')).toBeNull()
    expect(h.chatScroll.read()).toBeNull()
  })

  it('scrolling away disables follow and shows the back-to-bottom button; clicking returns', () => {
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
    Object.defineProperty(scroller, 'scrollHeight', { value: 1000, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 300, writable: true })
    readerScroll(scroller, 100) // far from bottom
    const backButton = view.getByLabelText('回到底部')
    expect(backButton).toBeTruthy()
    expect(view.container.querySelector('[data-chat-following-tail]')).toBeNull()
    // Streaming growth must NOT drag a scrolled-away reader down.
    act(() => {
      h.setChat({ partial: { turn: 1, step: 1, blocks: [{ kind: 'text', text: 'grow' }] } })
    })
    expect(scroller.scrollTop).toBe(100)
    fireEvent.click(backButton)
    expect(scroller.scrollTop).toBe(700)
    expect(view.container.querySelector('[data-chat-following-tail]')).not.toBeNull()
    // At the bottom again: follow re-arms and the button unmounts.
    expect(view.queryByLabelText('回到底部')).toBeNull()
  })

  it('keeps following when a stream-finalization shrink clamp delivers its scroll', () => {
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
    const metrics = installScrollMetrics(scroller, 1_000, 300)
    scroller.scrollTop = 700
    fireEvent.scroll(scroller)

    // Stream finalization shrinks the column: the browser clamps the pinned
    // position onto the new floor and delivers a scroll event. The clamp
    // lands exactly on the ledger's floor min, so it is not reader input.
    metrics.setLayout(800, 700)
    fireEvent.scroll(scroller)
    fireEvent(scroller, new Event('scrollend'))
    expect(scroller.scrollTop).toBe(500)
    expect(view.queryByLabelText('回到底部')).toBeNull()
    expect(h.chatScroll.read()).toBeNull()

    metrics.setHeight(1_200)
    act(() => { h.setSession({ running: true }) })
    expect(scroller.scrollTop).toBe(900)
  })

  it('keeps following when a shrink clamp regrows before scrollend', () => {
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
    const metrics = installScrollMetrics(scroller, 1_000, 300)
    scroller.scrollTop = 700
    fireEvent.scroll(scroller)
    fireEvent(scroller, new Event('scrollend'))

    metrics.setLayout(800, 700)
    fireEvent.scroll(scroller)
    metrics.setHeight(962)
    act(() => { h.setSession({ running: true }) })
    fireEvent(scroller, new Event('scrollend'))

    expect(scroller.scrollTop).toBe(662)
    expect(view.queryByLabelText('回到底部')).toBeNull()
    expect(h.chatScroll.read()).toBeNull()
  })

  it('settles pinned deliveries before observer growth without reading row geometry', () => {
    const resize = mockFlowResize()
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
    const metrics = installScrollMetrics(scroller, 9_931, 300)
    scroller.scrollTop = 9_631
    fireEvent.scroll(scroller)
    fireEvent(scroller, new Event('scrollend'))
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    rect.mockClear()
    try {
      metrics.setLayout(9_918, 9_631)
      fireEvent.scroll(scroller)
      metrics.setHeight(10_013)
      act(resize.notify)
      expect(scroller.scrollTop).toBe(9_713)
      fireEvent.scroll(scroller)
      metrics.setHeight(10_093)
      act(resize.notify)
      expect(scroller.scrollTop).toBe(9_793)
      expect(rect).not.toHaveBeenCalled()
      expect(h.chatScroll.read()).toBeNull()
    } finally {
      rect.mockRestore()
    }
  })

  it('lets small reader movements accumulate past the follow threshold during growth', () => {
    const resize = mockFlowResize()
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
    const metrics = installScrollMetrics(scroller, 1_000, 300)
    scroller.scrollTop = 700
    fireEvent.scroll(scroller)
    fireEvent(scroller, new Event('scrollend'))
    scroller.scrollTop = 690
    fireEvent.scroll(scroller)
    metrics.setHeight(1_020)
    act(resize.notify)
    expect(scroller.scrollTop).toBe(690)
    scroller.scrollTop = 680
    fireEvent.scroll(scroller)
    fireEvent(scroller, new Event('scrollend'))
    expect(view.getByLabelText('回到底部')).toBeTruthy()
    metrics.setHeight(1_040)
    act(resize.notify)
    expect(scroller.scrollTop).toBe(680)
  })

  it('keeps following when reader input reaches the floor before growth and scrollend', () => {
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
    const metrics = installScrollMetrics(scroller, 1_000, 300)
    readerScroll(scroller, 100)
    expect(view.getByLabelText('回到底部')).toBeTruthy()

    scroller.scrollTop = 700
    fireEvent.scroll(scroller)
    metrics.setHeight(1_030)
    act(() => { h.setSession({ running: true }) })
    fireEvent(scroller, new Event('scrollend'))

    expect(scroller.scrollTop).toBe(730)
    expect(view.queryByLabelText('回到底部')).toBeNull()
    expect(h.chatScroll.read()).toBeNull()
  })

  it('follows a new submission immediately while an earlier scroll sample is pending', () => {
    const nodes = [user(1, 'q'), assistant(2, 'a')]
    const h = makeHarness({ nodes })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
    const metrics = installScrollMetrics(scroller, 1_000, 300)
    readerScroll(scroller, 700)
    scroller.scrollTop = 650
    fireEvent.scroll(scroller)

    metrics.setHeight(1_135)
    act(() => {
      const localEcho: PendingSubmission = {
        requestId: 'req-follow' as never, placement: 'queued', time: 1, text: 'new prompt', attachments: [],
      }
      h.setSession({
        running: true,
        inbox: testInboxView({
          admitting: [localEcho],
          latestLocalChat: { requestId: localEcho.requestId, steers: false },
        }),
      })
    })
    expect(scroller.scrollTop).toBe(835)

    metrics.setHeight(1_200)
    act(() => {
      h.setChat({ nodes: [...nodes, user(3, 'new prompt'), assistant(4, 'reply')] })
      h.setSession({ inbox: EMPTY_INBOX_DISPLAY, running: true })
    })
    fireEvent(scroller, new Event('scrollend'))
    expect(scroller.scrollTop).toBe(900)
    expect(view.queryByLabelText('回到底部')).toBeNull()
    expect(h.chatScroll.read()).toBeNull()
  })

  it('clears an away sample when a back-to-bottom delivery restores pinned ownership', () => {
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
    const metrics = installScrollMetrics(scroller, 1_000, 300)
    scroller.scrollTop = 700
    fireEvent.scroll(scroller)
    scroller.scrollTop = 500
    fireEvent.scroll(scroller)
    fireEvent(scroller, new Event('scrollend'))
    scroller.scrollTop = 400
    fireEvent.scroll(scroller)
    fireEvent.click(view.getByLabelText('回到底部'))
    fireEvent.scroll(scroller)
    metrics.setHeight(1_200)
    act(() => { h.setSession({ running: true }) })
    expect(scroller.scrollTop).toBe(900)
    expect(h.chatScroll.read()).toBeNull()
  })

  it('samples away-reader geometry on the interval or scrollend and cancels it on unmount', () => {
    vi.useFakeTimers()
    try {
      const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
      const view = render(<h.ChatView {...h.props} />)
      const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
      installScrollMetrics(scroller, 1_000, 300)
      scroller.scrollTop = 700
      fireEvent.scroll(scroller)
      scroller.scrollTop = 500
      fireEvent.scroll(scroller)
      fireEvent(scroller, new Event('scrollend'))
      expect(view.getByLabelText('回到底部')).toBeTruthy()
      const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      try {
        act(() => { vi.advanceTimersByTime(500) })
        rect.mockClear()
        scroller.scrollTop = 400
        fireEvent.scroll(scroller)
        scroller.scrollTop = 300
        fireEvent.scroll(scroller)
        act(() => { vi.advanceTimersByTime(499) })
        expect(rect).not.toHaveBeenCalled()
        act(() => { vi.advanceTimersByTime(1) })
        expect(rect).toHaveBeenCalled()
        rect.mockClear()
        scroller.scrollTop = 200
        fireEvent.scroll(scroller)
        expect(rect).not.toHaveBeenCalled()
        fireEvent(scroller, new Event('scrollend'))
        expect(rect).toHaveBeenCalled()
        scroller.scrollTop = 100
        fireEvent.scroll(scroller)
        view.unmount()
        rect.mockClear()
        act(() => { vi.advanceTimersByTime(500) })
        expect(rect).not.toHaveBeenCalled()
      } finally {
        rect.mockRestore()
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('uses the last delivered top when compositor scrolling precedes scroll delivery', () => {
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
    installScrollMetrics(scroller, 1_000, 300)
    scroller.scrollTop = 700
    fireEvent.scroll(scroller)

    // Chromium advances compositor geometry before delivering the event:
    // attribution must compare against the observed-top ledger, never a
    // baseline sampled from already-moved raw geometry.
    scroller.scrollTop = 500
    fireEvent.scroll(scroller)
    fireEvent(scroller, new Event('scrollend'))
    expect(view.getByLabelText('回到底部')).toBeTruthy()
  })

  it('one ResizeObserver owns pinned dynamic-height follow and ignores growth while away', () => {
    const resize = mockFlowResize()
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
    Object.defineProperty(scroller, 'scrollHeight', { value: 1_000, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 300, writable: true })
    scroller.scrollTop = 700
    fireEvent.scroll(scroller)
    fireEvent(scroller, new Event('scrollend'))
    Object.defineProperty(scroller, 'scrollHeight', { value: 1_200, writable: true })
    act(resize.notify)
    expect(scroller.scrollTop).toBe(900)
    readerScroll(scroller, 200)
    Object.defineProperty(scroller, 'scrollHeight', { value: 1_400, writable: true })
    act(resize.notify)
    expect(scroller.scrollTop).toBe(200)
    expect(resize.targets()).toEqual([view.container.querySelector('[data-chat-flow]'), scroller])
  })

  it('pinned dynamic-height updates select the latest Turn without reading row geometry', async () => {
    let notify: (() => void) | undefined
    let nextFrame = 0
    const frames = new Map<number, FrameRequestCallback>()
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      nextFrame += 1
      frames.set(nextFrame, callback)
      return nextFrame
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
    const RailObserver = ResizeObserver
    class ResizeObserverStub extends RailObserver {
      private readonly onResize: () => void

      constructor(callback: ResizeObserverCallback) {
        super(callback)
        this.onResize = () => { callback([], this) }
      }

      override observe(element: Element): void {
        super.observe(element)
        if (element.closest('nav') === null) notify = this.onResize
      }
    }
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ top: 0, bottom: 40 } as DOMRect)
    const h = makeHarness({
      nodes: [
        userInTurn(1, 'first', 1), assistant(2, 'first answer', 1),
        userInTurn(4, 'second', 2), assistant(5, 'second answer', 2),
      ],
      turnEnds: new Map([[1, 3], [2, 6]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    await view.findByRole('button', { name: '跳转到第 2 轮' })
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
    const metrics = installScrollMetrics(scroller, 1_000, 300)
    scroller.scrollTop = 700
    act(() => {
      const pending = [...frames.values()]
      frames.clear()
      for (const callback of pending) callback(0)
    })
    rect.mockClear()

    metrics.setHeight(1_200)
    act(() => { notify?.() })
    act(() => {
      const pending = [...frames.values()]
      frames.clear()
      for (const callback of pending) callback(0)
    })

    expect(scroller.scrollTop).toBe(900)
    expect(view.getByRole('button', { name: '跳转到第 2 轮' }).getAttribute('aria-current')).toBe('true')
    expect(rect).not.toHaveBeenCalled()
  })

  it('entering the at-bottom threshold does not snap the remaining scroll distance', () => {
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[data-chat-flow]')!.parentElement as HTMLDivElement
    Object.defineProperty(scroller, 'scrollHeight', { value: 1000, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 300, writable: true })
    // Inside FOLLOW_THRESHOLD (24) but not flush with the floor — the chrome
    // re-render from setAtBottom must not force scrollTop to scrollHeight.
    readerScroll(scroller, 690) // distance-to-bottom = 10
    expect(view.queryByLabelText('回到底部')).toBeNull()
    expect(scroller.scrollTop).toBe(690)
  })

  it('under data-conversation-scroll, bottom-follow targets the host scrollport', () => {
    const host = document.createElement('div')
    host.setAttribute('data-conversation-scroll', '')
    Object.defineProperty(host, 'scrollHeight', { value: 2000, writable: true, configurable: true })
    Object.defineProperty(host, 'clientHeight', { value: 500, writable: true, configurable: true })
    Object.defineProperty(host, 'scrollTop', { value: 0, writable: true, configurable: true })
    document.body.appendChild(host)
    try {
      const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
      const view = render(<h.ChatView {...h.props} />, { container: host })
      // Open jump uses the host, not the local .scroll node.
      expect(host.scrollTop).toBe(1500)
      readerScroll(host, 100)
      expect(view.getByLabelText('回到底部')).toBeTruthy()
      fireEvent.click(view.getByLabelText('回到底部'))
      expect(host.scrollTop).toBe(1500)
    } finally {
      host.remove()
    }
  })

  it('marks only the closest scrollport, for as long as it needs each mark', () => {
    const outer = document.createElement('div')
    const host = document.createElement('div')
    for (const element of [outer, host]) element.setAttribute('data-conversation-scroll', '')
    outer.append(host)
    document.body.append(outer)
    installScrollMetrics(host, 2000, 500)
    const marks = (element: HTMLElement) => ['overscroll', 'scroll-anchor'].map(name => element.getAttribute(`data-conversation-${name}`))
    try {
      const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
      const view = render(<StrictMode><h.ChatView {...h.props} /></StrictMode>, { container: host })
      expect(marks(host)).toEqual(['none', 'none'])
      // The scrollport keeps its scroll anchoring while the reader is away from the tail.
      readerScroll(host, 100)
      expect(marks(host)).toEqual(['none', null])
      fireEvent.click(view.getByLabelText('回到底部'))
      expect(marks(host)).toEqual(['none', 'none'])
      expect(marks(outer)).toEqual([null, null])
      view.unmount()
      expect(marks(host)).toEqual([null, null])
    } finally {
      outer.remove()
    }
  })

  it('a remount restores the saved semantic row after width reflow', () => {
    const host = document.createElement('div')
    host.setAttribute('data-conversation-scroll', '')
    Object.defineProperty(host, 'scrollHeight', { value: 2000, writable: true, configurable: true })
    Object.defineProperty(host, 'clientHeight', { value: 500, writable: true, configurable: true })
    Object.defineProperty(host, 'scrollTop', { value: 0, writable: true, configurable: true })
    document.body.appendChild(host)
    let anchorOffset = 180
    vi.spyOn(host, 'getBoundingClientRect').mockImplementation(
      () => ({ top: 0, bottom: 500 } as DOMRect),
    )
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.chatAnchorKey === 'fixture:user:1') {
        const anchorTop = anchorOffset - host.scrollTop
        return { top: anchorTop, bottom: anchorTop + 40 } as DOMRect
      }
      return { top: 0, bottom: 40 } as DOMRect
    })
    try {
      const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
      // Fresh open (nothing saved): the bottom jump stands.
      const view = render(<h.ChatView {...h.props} />, { container: host })
      expect(host.scrollTop).toBe(1500)
      // Reader scrolls up; the position is recorded continuously.
      readerScroll(host, 100)
      // View-tab switch away and back: the view unmounts, then remounts.
      view.rerender(<div />)
      anchorOffset = 660
      host.scrollTop = 0
      view.rerender(<h.ChatView {...h.props} />)
      expect(host.scrollTop).toBe(580)
      // The restored position is above the floor: follow stays disarmed.
      expect(view.getByLabelText('回到底部')).toBeTruthy()
    } finally {
      rect.mockRestore()
      host.remove()
    }
  })

  it('normalizes a semantic restore clamped to the bottom before an immediate remount', () => {
    const host = document.createElement('div')
    host.setAttribute('data-conversation-scroll', '')
    Object.defineProperty(host, 'scrollHeight', { value: 2_000, writable: true, configurable: true })
    Object.defineProperty(host, 'clientHeight', { value: 500, writable: true, configurable: true })
    let scrollTop = 0
    Object.defineProperty(host, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => { scrollTop = Math.min(value, 1_500) },
    })
    document.body.appendChild(host)
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.chatAnchorKey === 'fixture:user:1') {
        const top = 1_700 - host.scrollTop
        return { top, bottom: top + 40 } as DOMRect
      }
      return { top: 0, bottom: 500 } as DOMRect
    })
    try {
      const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
      h.chatScroll.save({ anchorKey: 'fixture:user:1', anchorTop: 80, scrollTop: 1_400 })
      const view = render(<h.ChatView {...h.props} />, { container: host })
      expect(host.scrollTop).toBe(1_500)
      expect(h.chatScroll.read()).toBeNull()
      view.rerender(<div />)
      host.scrollTop = 0
      view.rerender(<h.ChatView {...h.props} />)
      expect(host.scrollTop).toBe(1_500)
    } finally {
      rect.mockRestore()
      host.remove()
    }
  })

  it('a remount while pinned to the bottom keeps the bottom jump', () => {
    const host = document.createElement('div')
    host.setAttribute('data-conversation-scroll', '')
    Object.defineProperty(host, 'scrollHeight', { value: 2000, writable: true, configurable: true })
    Object.defineProperty(host, 'clientHeight', { value: 500, writable: true, configurable: true })
    Object.defineProperty(host, 'scrollTop', { value: 0, writable: true, configurable: true })
    document.body.appendChild(host)
    try {
      const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
      const view = render(<h.ChatView {...h.props} />, { container: host })
      // At the bottom: the scroll event records the pinned state (null).
      fireEvent.scroll(host)
      expect(h.chatScroll.read()).toBeNull()
      view.rerender(<div />)
      host.scrollTop = 0
      view.rerender(<h.ChatView {...h.props} />)
      expect(host.scrollTop).toBe(1500)
    } finally {
      host.remove()
    }
  })

  it('paging button schedules an older request and shows its loading label', async () => {
    const h = makeHarness({ nodes: [user(5, 'later')] }, { hasMore: true })
    const view = render(<h.ChatView {...h.props} />)
    fireEvent.click(view.getByText('加载更早'))
    expect(h.loadOlder).not.toHaveBeenCalled()
    expect(view.getByRole('button', { name: '正在处理' }).hasAttribute('disabled')).toBe(false)
    await historyFrame()
    expect(h.loadOlder).toHaveBeenCalledTimes(1)
    const loading = view.getByRole('button', { name: '正在加载' })
    expect(loading.hasAttribute('disabled')).toBe(false)
    fireEvent.click(loading)
    await historyFrame()
    expect(h.loadOlder).toHaveBeenCalledTimes(1)
  })

  it('shows open error and loading states', () => {
    const h = makeHarness({}, {
      openState: 'error',
      openError: { code: 'gateway/internal', message: 'boom' } as never,
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText(/历史加载失败：boom/)).toBeTruthy()
    const loading = makeHarness({}, { openState: 'loading' })
    const lv = render(<loading.ChatView {...loading.props} />)
    expect(lv.getByText('载入历史…')).toBeTruthy()
  })

  it('renders command nodes as durable rows: settled text, error state, executing spinner, run-less soft-fall', () => {
    // Settled success: the bare command name is the title, the outcome text
    // the summary — neither the dispatched `/` nor its arguments reach the row
    // (the settlement text already says what the command did).
    const settled = makeHarness({ nodes: [user(1, 'hi'), command({ args: ' now' })] })
    const view = render(<settled.ChatView {...settled.props} />)
    expect(view.getByText('plan')).toBeTruthy()
    expect(view.queryByText('/plan')).toBeNull()
    expect(view.queryByText('/plan now')).toBeNull()
    expect(view.getByText('已进入 plan mode')).toBeTruthy()

    // Error outcome flips the row state; a text-less error gets the default copy.
    const failed = makeHarness({
      nodes: [command({ seq: 6, commandId: 'cmd-2' as CommandNode['commandId'], outcome: { kind: 'error' } })],
    })
    const fv = render(<failed.ChatView {...failed.props} />)
    expect(fv.container.querySelector('[data-state="error"]')).not.toBeNull()
    expect(fv.container.querySelector('[data-state="error"] svg')).not.toBeNull()
    expect(fv.getByText('指令失败')).toBeTruthy()
    expect(fv.getByText('失败')).toBeTruthy()

    // Still executing: running state with the executing copy.
    const executing = makeHarness({
      nodes: [command({ seq: 7, commandId: 'cmd-3' as CommandNode['commandId'], outcome: null })],
    })
    const xv = render(<executing.ChatView {...executing.props} />)
    expect(xv.container.querySelector('[data-state="running"]')).not.toBeNull()
    expect(xv.getByText('执行中…')).toBeTruthy()
    expect(xv.getByText('运行中')).toBeTruthy()

    // Cross-window soft-fall (run page truncated): generic title, outcome preserved.
    const orphan = makeHarness({
      nodes: [command({ seq: 8, commandId: 'cmd-4' as CommandNode['commandId'], name: null, args: null, outcome: { kind: 'success' } })],
    })
    const ov = render(<orphan.ChatView {...orphan.props} />)
    expect(ov.getByText('指令')).toBeTruthy()
    expect(ov.getByText('已完成')).toBeTruthy()
  })

  it('renders /compact as one row from running through a completed checkpoint that opens in the Sidebar', () => {
    const running = command({
      commandId: 'cmd-compact' as CommandNode['commandId'],
      name: 'compact',
      outcome: null,
    })
    const h = makeHarness({ nodes: [running] })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('正在压缩…')).toBeTruthy()
    expect(view.container.querySelector('[data-state="running"]')).not.toBeNull()

    act(() => {
      h.setChat({
        nodes: [{
          ...running,
          outcome: {
            kind: 'success',
            text: 'Compacted 16 history items (~11309 tokens).',
            sourceEventSeq: 7,
          },
        }, compaction()],
      })
    })

    expect(view.queryByText('正在压缩…')).toBeNull()
    expect(view.queryByText('上下文已压缩')).toBeNull()
    expect(view.getByText('已压缩 16 条历史记录（约 11309 tokens）')).toBeTruthy()
    const row = view.getByRole('button', { name: /compact.*在侧栏查看压缩摘要/ })
    expect(row.getAttribute('aria-expanded')).toBeNull()
    expect(row.getAttribute('data-compaction-seq')).toBe('8')
    expect(row.querySelector('[data-compaction-icon="context"]')).not.toBeNull()
    expect(row.querySelector('[data-compaction-icon="open"]')).not.toBeNull()
    fireEvent.click(row)
    expect(h.openCompaction).toHaveBeenCalledExactlyOnceWith(7, expect.any(AbortSignal))
    expect(view.container.querySelector('[class*="compactionBody"]')).toBeNull()
  })

  it('disables compaction rows while no Sidebar tab type opens checkpoints and enables them live', () => {
    const h = makeHarness({ nodes: [compaction({ seq: 12, summaryEventSeq: 11 })] })
    h.setCompactionPreview(false)
    const view = render(<h.ChatView {...h.props} />)
    const row = view.getByRole('button', { name: /上下文已压缩/ })
    expect(row).toHaveProperty('disabled', true)
    expect(row.textContent).not.toContain('在侧栏查看压缩摘要')
    fireEvent.click(row)
    expect(h.openCompaction).not.toHaveBeenCalled()
    act(() => { h.setCompactionPreview(true) })
    expect(row).toHaveProperty('disabled', false)
    fireEvent.click(row)
    expect(h.openCompaction).toHaveBeenCalledExactlyOnceWith(11, expect.any(AbortSignal))
  })

  it('keeps /compact no-history and error settlements on the generic command row', () => {
    const noHistory = makeHarness({
      nodes: [command({
        name: 'compact',
        outcome: { kind: 'success', text: 'No compactable history yet.' },
      })],
    })
    const noHistoryView = render(<noHistory.ChatView {...noHistory.props} />)
    expect(noHistoryView.getByText('No compactable history yet.')).toBeTruthy()
    expect(noHistoryView.queryByRole('button')).toBeNull()

    const failed = makeHarness({
      nodes: [command({
        commandId: 'cmd-compact-failed' as CommandNode['commandId'],
        name: 'compact',
        outcome: { kind: 'error', text: 'Compaction cancelled.' },
      })],
    })
    const failedView = render(<failed.ChatView {...failed.props} />)
    expect(failedView.getByText('Compaction cancelled.')).toBeTruthy()
    expect(failedView.container.querySelector('[data-state="error"]')).not.toBeNull()
  })

  it('appends the running status at the transcript bottom only while the Session runs', () => {
    const h = makeHarness({ nodes: [user(1, 'do the thing'), assistant(2, 'working')] }, { running: true })
    const view = render(<h.ChatView {...h.props} />)
    const column = view.container.querySelector('[data-chat-flow]')!
    const status = column.querySelector('[data-chat-running]')
    expect([...column.children].filter(child => !child.hasAttribute('data-text-interaction-surface')).at(-1)).toBe(status)
    expect(within(status as HTMLElement).getByRole('status').textContent).toBe('深度求索中')
    expect(status?.lastElementChild?.textContent).toBe('深度求索中')
    const icon = status?.querySelector('svg')?.parentElement
    expect(icon?.getAttribute('aria-hidden')).toBe('true')
    expect(icon?.firstElementChild?.tagName).toBe('SPAN')
    expect(icon?.querySelectorAll('path')).toHaveLength(1)
    expect(icon?.getAttribute('style')).toBeNull()
    expect(status?.querySelector('animate')).toBeNull()
    // The running bit clears before the Turn closes: the status keeps its slot unseen and unannounced.
    act(() => { h.setSession({ running: false }) })
    const held = column.querySelector<HTMLElement>('[data-chat-running]')
    expect(held?.hasAttribute('data-holding')).toBe(true)
    expect(held?.getAttribute('aria-hidden')).toBe('true')
    expect(within(held!).queryByRole('status')).toBeNull()
    act(() => { h.setChat({ turnEnds: new Map([[1, 2]]) }) })
    expect(column.querySelector('[data-chat-running]')).toBeNull()
  })

  it('marks the steering row whose data carries a batch start, and no other input', () => {
    const batchStart = (seq: number, text: string) => ({ ...steering(seq, text, 1), batchStart: true as const })
    const h = makeHarness({
      nodes: [
        userInTurn(1, 'question', 1), assistant(2, 'working', 1, 1),
        batchStart(3, 'first direction'),
        steering(4, 'second direction', 1),
        assistant(5, 'answer', 1, 2),
      ],
      turnTimings: new Map([[1, { startTime: 0 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const rows = [...view.container.querySelectorAll('[data-chat-steering-batch="start"]')]
      .map(element => element.closest<HTMLElement>('[data-chat-node-key]')?.dataset.chatNodeKey)
    expect(rows).toEqual(['fixture:steering:3'])
  })
})

const fileDrag = { prepare: vi.fn(async () => ({ start: () => true, release: () => {} })), reportFailure: vi.fn() }

it('formats Portuguese elapsed minutes with numeric units', () => {
  expect(formatRunDuration(90_000, key => pt[key])).toBe('1m 30s')
})

it('does not infer menu targets from links or data attributes inside a plugin flow slot', () => {
  const h = makeHarness()
  const custom = vi.fn()
  const view = render(<ChatView {...h.props} renderSlot={(key: string) => key === 'conversation.chat.aside' ? null : <>
    <a href="https://example.com/plugin">Plugin link</a>
    <button data-file-path="/plugin/private.txt">Undeclared file</button>
    <button onContextMenu={(event) => {
      event.preventDefault()
      custom()
    }}>Custom target</button>
  </>} />)
  expect(fireEvent.contextMenu(view.getByRole('link', { name: 'Plugin link' }))).toBe(true)
  expect(fireEvent.contextMenu(view.getByRole('button', { name: 'Undeclared file' }))).toBe(true)
  fireEvent.contextMenu(view.getByRole('button', { name: 'Custom target' }))
  expect(custom).toHaveBeenCalledOnce()
  expect(h.props.resolveFilePath).not.toHaveBeenCalled()
})
