/** Chat-owned Slot declarations and composed component props. */
import type { RefObject } from 'react'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import type { SessionId, SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { PendingSubmission } from '@deepseek-ai/dsh-api-session-controller/client'
import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { InboxState } from '@deepseek-ai/dsh-agent/types'
import type {
  CommandNode, CompactionSummaryNode, ConversationLocationDataStore, ConversationTurnDataMap,
  TextInteractionGesture, TextInteractionSurface,
  ConversationGroupData, GroupSnapshot,
  MessageImageLoader, MessageImageSource, MessageImagesOwnerProps, RenderEntry, TurnLocation, UserTextFacts, UserTextInput,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {
  HostObservable, InjectFace, KeyedSnapshotSelectorHook, PropsLocale, PropsRenderSlots, PropsRuntime,
  PropsRenderFactories, PropsStore, SlotHookFactory, SnapshotSelectorHook,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { ConnectionStateSource } from '@deepseek-ai/dsh-client-connection/client'
import type { FileDragActions, MarkdownDelegateFenceInfo, MarkdownFileMentions, MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ContextMenuTriggerProps } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { ChatKey } from '../locale.ts'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
// Type-only: the Session-scope access Hook (`useAccess`) the Chat entries read.
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { createChatStore } from '../stores.ts'
import type { ChatPresentationPolicy } from '../presentation-policy.ts'
import type { FlowMotionRows } from '../chat/flow-motion.ts'
import type { ToolCallId } from './store.ts'
import type { ChatConversationViewNode, ChatNode, ChatNodeKind } from './chat-nodes.ts'
import type {
  ChatNodeProcessSource, ChatNodeSource, ChatSnapshot, ChatTurnProcessPresentation,
} from './snapshot.ts'
import type { TurnProcessSpec } from './turn-process.ts'
import type { PerformanceUsageMode } from '../../chat-settings.ts'

/** Selector hook over the current Conversation binding's Chat target. */
export type UseChat = SnapshotSelectorHook<ChatSnapshot>

/** Per-key selector hook over one Chat Node. */
export type UseChatNode = KeyedSnapshotSelectorHook<ChatConversationViewNode | undefined>

/** Per-key selector hook over one Chat Node's Turn-process presentation. */
export type UseChatNodeProcess = KeyedSnapshotSelectorHook<ChatTurnProcessPresentation | undefined>

/**
 * Selector hook over the live presentation policy. Callers select one field or
 * a derived conclusion, never the whole policy, so a mode change re-renders
 * only components whose selected value changed.
 */
export type UsePresentation = SnapshotSelectorHook<ChatPresentationPolicy>

/** Where in a file an open should land. */
export interface OpenFileOptions {
  /** 1-based line to reveal; absent = the file's beginning. */
  readonly line?: number
}

/** Owner currency of the completed-Turn extension chain. */
export interface TurnTailOwnerProps {
  turn: TurnLocation
  seq: number
  openFile: (path: string) => void
}

/** Owner currency of finalized-assistant actions. */
export interface AssistantActionOwnerProps {
  messageId: MessageId
}

/** Owner currency of durable user-message actions. */
export interface UserActionOwnerProps {
  /** Durable identity of the message; a synthetic projection without one offers no actions. */
  messageId: MessageId
}

/** Stable quota failure codes retained in the Session log; both raise the frame-wide notice. */
export type QuotaNoticeCode = 'QUOTA' | 'ACCOUNT_QUOTA'

/** The notice on display; `seq` keys remounts so an unretained later notice restarts its transient display. */
export interface QuotaNoticeState {
  /** Stable failure code retained in the Session log. */
  code: QuotaNoticeCode
  /** Per-publication sequence; the host keys its surface by it. */
  seq: number
}

/** Original and display-ready reasoning offered to the expanded Body Slot. */
export interface ReasoningBodyOwnerProps {
  /** Complete or streaming model output. */
  readonly rawText: string
  /** Reasoning text prepared for display. */
  readonly text: string
  /** Whether the reasoning tail is still streaming. */
  readonly running: boolean
}

/** Session-independent original or derived display input to the Content Factory. */
export interface ReasoningContentInput {
  /** Caller-selected Markdown. */
  readonly text: string
  /** Whether the supplied text is still streaming. */
  readonly running: boolean
  /** Localized Markdown controls, used unchanged when supplied; omission uses Chat's defaults. */
  readonly labels?: MarkdownLabels
}

/** Owner currency of one quota notice offered to the frame-wide chain. */
export interface QuotaNoticeOwnerProps {
  /** Stable failure code retained in the Session log. */
  code: QuotaNoticeCode
  /** Provider-neutral notice copy in the active locale. */
  message: string
  /** Take the notice down. */
  dismiss: () => void
  /**
   * Prevent later quota failures from replacing this notice. Dismissal clears
   * all holds; releasing the last hold resumes future notices without replay.
   * Callers must release on unmount.
   * @returns idempotent release that cannot clear another hold.
   */
  keepOpen: () => () => void
}

/** Quota notice host share: the notice on display and its dismissal. */
export interface QuotaNoticeInjected {
  hooks: {
    /** The notice on display, or none. */
    notice: HostObservable<QuotaNoticeState | null>
  }
  /** Take the notice down. */
  dismissNotice: () => void
  /**
   * Acquire a hold with the lifecycle defined by QuotaNoticeOwnerProps.keepOpen.
   * @returns idempotent release, or a no-op when no notice is live.
   */
  keepNoticeOpen: () => () => void
}

/** Full props of the Chat-owned frame-wide quota notice host. */
export type QuotaNoticeHostProps =
  PropsRuntime<'shell.overlay'>
  & PropsLocale<'chat'>
  & PropsRenderSlots<'shell.quota-notice'>
  & InjectFace<QuotaNoticeInjected>

/** Optional prose file-mention provider consumed by Chat. */
export interface ChatFileMentions {
  /**
   * Resolve prose links for one closing Turn.
   * @param owner - closing-Turn identity and file opener.
   * @param sessionId - viewed Session, including when history is inherited from a fork.
   * @param getFileTriggerProps - ordinary gesture binding for a resolved file path.
   * @returns link resolver when available.
   */
  forClosing(
    owner: TurnTailOwnerProps, sessionId: SessionId, getFileTriggerProps?: (path: string) => ContextMenuTriggerProps,
  ): MarkdownFileMentions | undefined
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Optional prose file-mention provider. */
    chatFileMentions: ChatFileMentions
  }
}

/** Hook constrained to business data published on the current Chat Node's Turn. */
export type UseChatNodeTurnData = <Key extends Extract<keyof ConversationTurnDataMap, string>>(
  key: Key,
) => Readonly<ConversationTurnDataMap[Key]> | undefined

/**
 * Subscribe to enclosing-Turn resets and own one initially collapsed disclosure.
 * Each invocation has independent open state; display-mode changes do not reset it.
 * @returns the current open state, explicit setter, and toggle action.
 */
export type UseDisclosure = () => {
  readonly expanded: boolean
  /** @param open - whether this disclosure is expanded. */
  readonly setExpanded: (open: boolean) => void
  readonly toggle: () => void
}

/**
 * Searchable process hiding bound to the current node render's viewport.
 * @param hidden - desired hidden state.
 * @param reveal - browser-find and focus-protection callback.
 * @returns the stable process-container ref.
 */
export type UseGroupAction = (hidden: boolean, reveal: () => void) => RefObject<HTMLDivElement | null>

/**
 * Plain header visibility bound to the flow's viewport, including growth on reveal.
 * @param ref - stable header element.
 * @param hidden - desired hidden state.
 */
export type UseGroupHeaderAction = (ref: RefObject<HTMLElement | null>, hidden: boolean) => void

/** What Chat gives the occupant of its aside layer. */
export interface ChatAsideOwnerProps {
  /**
   * Set or remove an attribute on an element around the Chat View, so that a stylesheet can match that element
   * without searching the transcript for the occupant. Call it from layout effects. Chat removes the marks when it
   * unmounts; an occupant removes its own when it unmounts before Chat. The function is stable while Chat is mounted.
   * @param target - the Conversation body, or the scroll container around the transcript.
   * @param name - attribute name, prefixed with `data-` and the occupant's own name.
   * @param on - whether the element carries the attribute.
   */
  readonly markConversation: (target: 'body' | 'scroller', name: string, on: boolean) => void
}

/** Viewport capability supplied once for each rendered Chat flow. */
export interface ChatFlowHookContext {
  readonly motion: FlowMotionRows
}

/** Flow-wide behavior hooks bound to one viewport, independently of Session identity. */
export interface ChatFlowInjected {
  hooks: {
    groupAction: SlotHookFactory<'conversation.chat.flow', UseGroupAction>
    groupHeaderAction: SlotHookFactory<'conversation.chat.flow', UseGroupHeaderAction>
  }
}

/** Stable sources and capabilities bound to one rendered Chat Node. */
export interface ChatNodeHookContext {
  readonly turnData: ConversationLocationDataStore<ConversationTurnDataMap> | undefined
  readonly disclosureReset: ObservableSnapshot<number>
  readonly useGroupAction: UseGroupAction
  readonly usePresentation: UsePresentation
}

/** Slot-level Hook factories for keyed Chat renderers. */
export interface ChatNodeInjected {
  hooks: {
    turnData: SlotHookFactory<'conversation.chat.node', UseChatNodeTurnData>
    disclosure: SlotHookFactory<'conversation.chat.node', UseDisclosure>
    groupAction: SlotHookFactory<'conversation.chat.node', UseGroupAction>
    /** Live work-details policy, for renderers whose presentation depends on the mode. */
    presentation: SlotHookFactory<'conversation.chat.node', UsePresentation>
  }
}

/**
 * Owner currency of the message-source decoration above one user message bubble.
 *
 * Entry selectors receive the durable message `source` and row kind. A
 * non-null selection elects the component and reaches it as `matched`.
 * Entries own their markup and copy; Chat does not interpret the source.
 */
export interface UserBeforeOwnerProps {
  /** Durable message source; Chat does not interpret it. */
  readonly source: unknown
  /** Chat row kind that owns the decoration site. */
  readonly kind: 'user' | 'steering'
}

/** Stable owner currency delivered to a keyed Chat renderer. */
export interface ChatNodeOwnerProps {
  /** Renderer-owned Node portion selected by the grouping Definition. */
  groupPart?: string
  cwd?: string | undefined
  openFile: (path: string, options?: OpenFileOptions) => void
  inspectCall: ((callId: ToolCallId) => void) | undefined
  /** Open one model request's inspector record; absent without an inspection target. */
  inspectRequest: ((turn: number, step: number) => void) | undefined
  forkAt: (seq: number) => void
  /** Session-authorized image loader supplied by the Chat view. */
  loadImage: MessageImageLoader
  /** Turn-process state when this Node belongs to a projected Turn. */
  turnProcess?: TurnProcessOwnerProps | undefined
  /**
   * Whether this Node's Turn shows its step runs behind group headers.
   * Process-level rows beside them match the header type size when true and the step-row size otherwise.
   * The Chat Node seat supplies it; other owners of this type omit it.
   */
  stepRunsGrouped?: boolean | undefined
}

/** One attachment in the original user-message display order. */
export type UserContentAttachment =
  | { readonly type: 'image'; readonly image: MessageImageSource }
  | { readonly type: 'file'; readonly file: FileAttachmentRef }

/** Prepared user contents without row identity, admission state, time, or actions. */
export interface UserContentData {
  readonly text: string
  readonly attachments: readonly UserContentAttachment[]
  /** Blocks not represented by text or attachment presentation. */
  readonly extraBlocks: readonly unknown[]
  /** Labels displayed in the caller-provided reference summary. */
  readonly referenceLabels?: readonly string[]
}

/** Public content rendering input; reference renderers own their injected actions. */
export interface UserContentInput extends Pick<ChatNodeOwnerProps, 'loadImage'>,
  Pick<UserTextInput, 'interactive' | 'ellipsis'> {
  readonly content: UserContentData
  /** Transform inputs passed unchanged to UserText, separate from summary and rendering props. */
  readonly facts: Readonly<Partial<UserTextFacts>>
}

/** Shared presentation state for one Turn-process answer generation. */
export interface TurnProcessOwnerProps {
  /** Process content eligible to share one Turn-level disclosure. */
  readonly hasContent: boolean
  readonly spec: TurnProcessSpec
  readonly foldable: boolean
  readonly open: boolean
  setOpen(open: boolean): void
}

/** Full props of one keyed Chat renderer. */
export type ChatNodeViewProps<Kind extends ChatNodeKind = ChatNodeKind> =
  PropsRuntime<'conversation.chat.node', Kind> & PropsLocale<'chat'> & PropsRenderFactories

/** Command-row owner share. */
export interface CommandRowOwnerProps {
  node: CommandNode
  compaction?: CompactionSummaryNode
}

/** Full props of a registered command row. */
export type CommandRowProps = PropsRuntime<'conversation.chat.commandview'>

/** Shared Chat store handle. */
export type ChatStore = ReturnType<typeof createChatStore>

/** In-memory reader position resilient to transcript reflow. */
export interface ChatScrollPosition {
  readonly anchorKey: string
  readonly anchorTop: number
  readonly scrollTop: number
}

/** Shared settings source for the performance row, composer, and turn tail. */
export interface PerformanceUsageInjected {
  hooks: {
    /** Accepted performance and usage detail preference. */
    performanceUsage: ObservableSnapshot<PerformanceUsageMode>
  }
}

/** Business callbacks injected into the Chat view. */
export interface ChatViewInjected {
  /** File preparation and failure callbacks owned by the file-drag plugin. */
  readonly fileDrag: FileDragActions
  /** Resolve the reference against this Session and its current path base when the gesture begins. */
  resolveFilePath: (path: string) => string
  /** Dispatch one gesture to the Conversation plugin registry. */
  dispatchInteraction: (gesture: TextInteractionGesture) => string | null
  hooks: {
    /** Live plugin IDs; removed plugins dismiss their active surface. */
    interactionIds: ObservableSnapshot<readonly string[]>
    /** Live presentation policy derived from the accepted work-details mode. */
    presentation: ObservableSnapshot<ChatPresentationPolicy>
  }
  keyedHooks: {
    /** Resolve the stable source for one Chat Node key. */
    chatNode: (key: string) => ChatNodeSource
    /** Observe assembler-owned bottom membership for one Node. */
    chatNodeBottom: (key: string) => ObservableSnapshot<boolean>
    /** Resolve the stable Turn-process source for one Chat Node key. */
    chatNodeProcess: (key: string) => ChatNodeProcessSource
    /** Resolve one optional group without subscribing the root View to its data. */
    chatGroup: (key: string) => ObservableSnapshot<GroupSnapshot<ConversationGroupData<'chat'>> | undefined> | undefined
  }
  /** Open one HTTP(S) message link at the selected destination, using an external tab if Sidebar Browser is unavailable. */
  openExternalLink: (url: string) => void
  openFile: (path: string, options?: OpenFileOptions) => Promise<void>
  /** Prepare one older page without publishing it. */
  loadOlder: () => void
  /** Consume the prepared page synchronously; false when none is ready. */
  consumeOlder: () => boolean
  /** Jump loader: page history back through seq; resolves when the window covers it. */
  loadThrough: (seq: SessionSeq) => Promise<void>
  loadImage: MessageImageLoader
  chatScroll: {
    save: (position: ChatScrollPosition | null) => void
    read: () => ChatScrollPosition | null
  }
  forkAt: (seq: number) => void
}

/** Session-owned node sources shared with the view, plus the flow's connection state. */
export type ChatFlowDataInjected = Pick<ChatViewInjected, 'keyedHooks'> & {
  hooks: Pick<ChatViewInjected['hooks'], 'presentation'> & {
    /** Client connection lifecycle; the running clock pauses while it is not connected. */
    connectionState: ConnectionStateSource
  }
}

/** Ordered rows and reconciled local echoes rendered inside one Chat viewport. */
export interface ChatFlowOwnerProps extends Pick<ChatNodeOwnerProps,
  'cwd' | 'openFile' | 'inspectCall' | 'inspectRequest' | 'forkAt' | 'loadImage'> {
  readonly entries: readonly RenderEntry[]
  readonly pendingInputs: readonly (PendingSubmission | InboxState['next-step'][number])[]
  readonly lastInputTurn: number | undefined
  readonly deferCollapse: boolean
}

/** Full props of the Chat-owned flow renderer. */
export type ChatFlowSlotProps =
  PropsRuntime<'conversation.chat.flow'>
  & PropsRenderSlots<'conversation.chat.node'>
  & PropsRenderFactories
  & PropsStore<ChatStore>
  & InjectFace<ChatFlowDataInjected>
  & PropsLocale<'chat'>

/** Full Chat view props. */
export type ChatViewSlotProps =
  PropsRuntime<'conversation.view'>
  & PropsRenderSlots<'conversation.chat.flow' | 'conversation.chat.text-interaction' | 'conversation.chat.markdown.fence' | 'conversation.chat.aside'>
  & PropsStore<ChatStore>
  & InjectFace<ChatViewInjected>
  & PropsLocale<'chat'>

/** Full props shared by the user and output image entries. */
export type MessageImagesProps =
  PropsRuntime<'conversation.chat.user.images' | 'conversation.chat.message.images'> & PropsRenderFactories

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SessionStandardProps {
    /** Selector hook over the current Conversation binding's Chat target. */
    useChat: UseChat
  }

  interface LocaleNamespaceMap {
    /** Chat target, transcript node, statistics, and details copy. */
    chat: ChatKey
  }

  interface SlotFactoryMap {
    /** Prepared user text, attachments, and references inside a caller-owned message row. */
    'conversation.chat.user.content': {
      scope: 'session'
      props: UserContentInput
      locale: 'chat'
      children: { 'conversation.chat.user.images': { kind: 'single'; scope: 'session' } }
    }
    /** Session-independent reasoning Markdown with Chat labels and compact typography. */
    'conversation.chat.reasoning.content': {
      scope: 'root'
      props: ReasoningContentInput
      locale: 'chat'
    }
  }

  interface SlotMap {
    /** Area-local text gestures and surfaces; each consumer registers its own synchronous admission. */
    'conversation.chat.text-interaction': { kind: 'keyed'; scope: 'session'; owner: TextInteractionSurface }
    /** Language-keyed layers around one Markdown fence in the Chat flow; the content is the plain code block. */
    'conversation.chat.markdown.fence': { kind: 'hoc'; scope: 'session'; owner: MarkdownDelegateFenceInfo }
    /**
     * One Session-level occupant beside the transcript, such as a summary
     * panel. Every Chat View occurrence renders it in a zero-height layer at
     * the top of the Chat frame, which stays in place while the transcript
     * scrolls and inherits the shared scrollport's composer and viewport
     * heights. The layer passes pointer events through; the occupant
     * positions itself in it, enables its own pointer events, and keeps
     * within the end gutter to stay clear of the transcript column. The
     * layer publishes that gutter, the inline space between the transcript
     * column and the frame's end edge, as the `--dsh-chat-aside-gutter`
     * custom property; its percentage resolves in the inline sizes of an
     * element whose containing block is the layer.
     */
    'conversation.chat.aside': { kind: 'single'; scope: 'session'; owner: ChatAsideOwnerProps }

    /** Ordered Chat rows and local echoes with viewport-bound visibility hooks. */
    'conversation.chat.flow': {
      kind: 'single'
      scope: 'session'
      owner: ChatFlowOwnerProps
      hookContext: ChatFlowHookContext
      inject: ChatFlowInjected
    }
    /**
     * Final Chat node renderer, keyed by `ChatNodeKind`. The component receives
     * the typed node, shared Chat actions, and Turn-data hook. Reusing a key
     * replaces that node renderer; a kind with no occupant renders no row.
     */
    'conversation.chat.node': {
      kind: 'keyed'
      scope: 'session'
      owner: ChatNodeOwnerProps
      keyProps: { [Kind in ChatNodeKind]: { node: ChatNode<Kind> } }
      hookContext: ChatNodeHookContext
      inject: ChatNodeInjected
    }
    /**
     * Message-source decoration owned and rendered by the user Node entry.
     * Selectors elect one component from the durable source and row kind.
     * No match renders no visible content; steering and pending rows do not
     * render this slot.
     */
    'conversation.chat.user.before': {
      kind: 'chain'
      scope: 'session'
      owner: UserBeforeOwnerProps
    }
    /**
     * Renderer for one consecutive group of durable message images. The owner
     * supplies image references, an authorized loader, and alignment. A
     * registration replaces the shipped gallery; without one, images are omitted.
     */
    'conversation.chat.message.images': { kind: 'single'; scope: 'session'; owner: MessageImagesOwnerProps }
    /** User-message images, including pending and local-echo previews, independently replaceable from output images. */
    'conversation.chat.user.images': { kind: 'single'; scope: 'session'; owner: MessageImagesOwnerProps }
    /**
     * Command row keyed by the command name. The component receives the folded
     * command lifecycle and linked compaction when present. Reusing a key
     * replaces that command renderer; an unoccupied key uses the generic card.
     */
    'conversation.chat.commandview': { kind: 'keyed'; scope: 'session'; owner: CommandRowOwnerProps }
    /**
     * Expanded reasoning body with raw and display-ready text. The official entry
     * has priority 100 and calls the reasoning Content Factory; smaller priority
     * values replace it. Contributions must preserve access to untranslated display text.
     */
    'conversation.chat.reasoning.body': { kind: 'single'; scope: 'session'; owner: ReasoningBodyOwnerProps }
    /**
     * Ordered feature contributions before a completed Turn's action row. Each
     * entry receives the Turn, closing sequence, and file opener. A fresh `id`
     * adds an entry; entries without content return null.
     */
    'conversation.chat.turnTail': { kind: 'list'; scope: 'session'; owner: TurnTailOwnerProps }
    /**
     * Ordered actions for one finalized assistant message. Each entry receives
     * the durable message id; a fresh `id` adds an action and reusing one replaces
     * that entry. With no entries, the standard action row remains unchanged.
     * A control carrying `data-action-ongoing` keeps a row that is otherwise
     * shown only on hover or focus visible while its action runs.
     */
    'conversation.chat.assistant-actions': { kind: 'list'; scope: 'session'; owner: AssistantActionOwnerProps }
    /**
     * Ordered actions for one durable user message. Each entry receives the
     * message id; a fresh `id` adds an action and reusing one replaces that
     * entry. With no entries, the standard action row remains unchanged.
     */
    'conversation.chat.user-actions': { kind: 'list'; scope: 'session'; owner: UserActionOwnerProps }
    /**
     * Frame-wide quota notice chain. The Chat-owned host in `shell.overlay`
     * offers the one live notice; the first entry whose selector claims its
     * code takes over the surface, and the all-decline case renders the host's
     * generic warning Toast. The host lives outside the Chat panel, so a notice
     * survives switching or closing the panel that reported it.
     */
    'shell.quota-notice': { kind: 'chain'; scope: 'root'; owner: QuotaNoticeOwnerProps }
  }
}
