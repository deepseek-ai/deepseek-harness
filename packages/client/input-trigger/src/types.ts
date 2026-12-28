/**
 * Input-trigger sources, pick outcomes, and scoped input requests.
 *
 * Providers receive a {@link ClientSessionContext} projection per call —
 * never a Cordis context or the mutable Session. RPC and service access go
 * through the provider plugin's own root context captured at registration.
 */
import type { ComponentType } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { IconProps } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Pick-time draft span guarded by the input revision. */
export interface TokenSpan {
  readonly start: number
  readonly end: number
  readonly draftRev: number
}

/** Structured reference inserted by an input-trigger source. */
export interface ReferenceInsert {
  readonly source: string
  readonly ref: string
  readonly label: string
  readonly appearance?: 'session' | 'file' | 'folder' | 'browser-tab'
  readonly clipboardText: string
}

/** Keyboard keys intercepted by an open trigger menu. */
export type ArbitrateKey = 'up' | 'down' | 'enter' | 'escape' | 'tab' | 'tabBack'

/** Trigger-menu keyboard routing result. */
export type ArbitrateOutcome = 'consumed' | 'pick-highlighted' | 'pass'

/** Attachment payload passed to a claimed command submission. */
export type SubmitAttachment =
  | {
    readonly type: 'image'
    readonly mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
    readonly data: string
    readonly name?: string
  }
  | { readonly type: 'file'; readonly receiptId: string }

/** Settled result of a command or default composer submission. */
export interface SubmitOutcome {
  readonly kind: 'success' | 'error'
  readonly text?: string
}

/** Command-mode credential supplied by one input-trigger source. */
export interface CommandClaim {
  /** Catalog command name without the leading slash (the key of per-command composer copy such as `hint.*`). */
  readonly name: string
  /** Command spelling followed by its argument separator; the composer shows the spelling as a chip and inserts the separator after it. */
  readonly token: string
  readonly hint?: string
  readonly attachments?: boolean
  /**
   * Submit the claimed command.
   * @param args - command text after the claimed token.
   * @param actx - current Session scope.
   * @param attachments - serialized draft attachments accepted by the claim.
   * @returns command settlement.
   */
  submit(args: string, actx: Context, attachments: readonly SubmitAttachment[]): Promise<SubmitOutcome>
}

/** Result of trigger-source adjudication. */
export type PickOutcome =
  | { readonly claim: CommandClaim }
  | { readonly insert: ReferenceInsert }
  | { readonly text: string; readonly continue?: boolean }
  | 'handled'
  | undefined

/** Scoped request to enter command mode. */
export interface BeginCommandRequest {
  readonly claim: CommandClaim
  readonly span: TokenSpan
}

/** Scoped request to insert a structured reference. */
export interface InsertReferenceRequest {
  readonly reference: ReferenceInsert
  readonly span: TokenSpan
}

/** Scoped request to consume a command token after business settlement. */
export interface ConsumeTokenRequest {
  readonly guard:
    | { readonly kind: 'span'; readonly span: TokenSpan }
    | { readonly kind: 'bare-token'; readonly token: string }
}

/** Scoped request to insert ordinary completion text. */
export interface InsertTextRequest {
  readonly text: string
  readonly span: TokenSpan
  readonly continue?: boolean
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Claim a command token for the scoped input machine.
     * @param request - command claim and span.
     * @mode bail
     */
    'slash/input-begin-command'(request: BeginCommandRequest): true | undefined
    /**
     * Insert a structured reference into the scoped input machine.
     * @param request - reference and span.
     * @mode bail
     */
    'slash/input-insert-reference'(request: InsertReferenceRequest): true | undefined
    /**
     * Consume a trigger token without inserting replacement content.
     * @param request - token guard.
     * @mode bail
     */
    'slash/input-consume-token'(request: ConsumeTokenRequest): true | undefined
    /**
     * Insert plain text into the scoped input machine.
     * @param request - plain text and span.
     * @mode bail
     */
    'slash/input-insert-text'(request: InsertTextRequest): true | undefined
  }
}

/**
 * The provider-facing projection of one client session. It carries stable
 * identity alone; a source that calls Agent-bound RPCs must consult its own
 * service's capability state because an addressed persisted subagent may
 * have a client scope without a live Host Agent.
 */
export interface ClientSessionContext {
  readonly sessionId: SessionId
}

/** Trigger character a source binds to. */
export type TriggerChar = '/' | '@'

/** Where the trigger token sits in the draft: leading (trimmed draft starts with it) or inline. */
export type TriggerPosition = 'leading' | 'inline'

/** Which of the three pick paths produced a pick. */
export type PickVia = 'menu' | 'space' | 'enter'

/** What a pick asks for: resolve the candidate, or drill into it in place. */
export type PickAction = 'pick' | 'drill'

/** Leading glyph token of one menu candidate, mapped to its reference SVG by the menu view. */
export type InputTriggerCandidateIcon = 'file' | 'folder' | 'session'

/** One menu candidate. Pure display data — zero behavior declaration. */
export interface InputTriggerCandidate {
  /** Identity: the pick payload, the exact-match key, and the first search key. */
  readonly name: string
  /**
   * Display title; the name itself when absent. A label that is not the
   * name in another letter case renders with the name as a trailing alias,
   * and every label is the second search key (a localized title stays
   * findable by its command name).
   */
  readonly label?: string
  readonly description?: string
  /** Reference glyph token, or an icon component from the shared icon set. */
  readonly icon?: InputTriggerCandidateIcon | ComponentType<IconProps>
  readonly hint?: string
  /** Optional visual heading shared by adjacent candidates; sectioned groups omit their source-title row. */
  readonly section?: string
  /** Opaque source-owned pick payload. */
  readonly value?: string
  /**
   * The row offers a drill action beside the settling pick: Tab or the row's
   * chevron refines the query in place (directory descent) instead of
   * resolving the candidate.
   */
  readonly drill?: boolean
}

/**
 * One crumb of a source's menu header. The pipeline treats `value` as opaque
 * and hands it straight back on pick, so a source names its own destinations.
 */
export interface InputTriggerCrumb {
  /** Rendered text of this step. */
  readonly label: string
  /** Opaque source-owned pick payload, returned through `onPick`. */
  readonly value: string
  /** The step the menu is currently showing; rendered as the trailing, unclickable crumb. */
  readonly current?: boolean
}

/** What a source needs to decide the header of the open menu. */
export interface HeaderRequest {
  /** Text between the trigger char and the caret, live-filtered. */
  readonly query: string
  /** Whether the active @file token is an open quoted path. */
  readonly quoted?: boolean
  /**
   * True while this menu was opened or last re-scoped by a drill pick. It
   * survives further typing and clears when the menu closes, so a query typed
   * after a drill still reads as drilled. The pipeline owns the fact; what it
   * means for a header is the source's to decide.
   */
  readonly drilled: boolean
}

/**
 * Non-text composer submission state visible to enter adjudication. The
 * composer owns the actual attachment payloads; adjudication only needs their
 * presence to accept or refuse a whole submission.
 */
export interface SubmitEnvelope {
  /** Number of attachments accompanying the draft. */
  readonly attachments: number
}

/** Candidate request for one source in the open menu. */
export interface CandidateRequest {
  readonly query: string
  /** Whether the active @file token is an open quoted path. */
  readonly quoted?: boolean
  readonly position: TriggerPosition
  /** Whether this menu was opened or last re-scoped by a drill pick; see {@link HeaderRequest.drilled}. */
  readonly drilled: boolean
  /** Shared across this source's timed refreshes. Aborted on source removal, query change or menu close. */
  readonly signal: AbortSignal
  /** Schedule a new lookup for this source after the current one settles, while the menu remains open. */
  readonly refreshAfter?: (delayMs: number) => void
}

/** Everything a source receives on pick: candidate + session projection + the span snapshot for CAS. */
export interface InputTriggerPick {
  readonly candidate: InputTriggerCandidate
  readonly session: ClientSessionContext
  readonly position: TriggerPosition
  readonly via: PickVia
  /** Settling pick, or the candidate's drill action (Tab / row chevron). */
  readonly action: PickAction
  readonly span: TokenSpan
}

/**
 * Reference codec owned by a source that produces {@link ReferenceInsert}
 * outcomes: the clipboard projection for copy/cut/persistence, and the model
 * serialization invoked per occurrence by the submit attempt (async, abort
 * rides the attempt signal; failure blocks the send — never a silent
 * downgrade to the clipboard text).
 */
export interface ReferenceCodec {
  /** Clipboard / persistence projection of one reference (e.g. `/name`). */
  clipboardText(ref: string): string
  /** Model serialization of one reference (e.g. `<skill>name</skill>`). */
  serialize(ref: string, signal: AbortSignal): Promise<string>
}

/**
 * One trigger source. Every callback receives the session's
 * ClientSessionContext projection; sources keep no copy across calls.
 *
 * Space/enter adjudication rides the optional match hooks: implementing one
 * IS the participation claim — the pipeline polls each implementing source
 * with the leading token; the first non-undefined answer wins (registration
 * order); no claimant → default sink. The hooks split because their timing
 * budgets differ: space fires mid-keystroke and must answer synchronously
 * from hot state, while enter may await the source's own warmup.
 */
export interface InputTriggerSource {
  readonly trigger: TriggerChar
  /** Menu group label; unique per trigger — duplicate registration throws. */
  readonly name: string
  /** Menu group display order (lower = higher in the list; default 0). */
  readonly order?: number
  /** Whether the menu renders the source-title row; defaults to true. */
  readonly showGroupTitle?: boolean
  candidates(session: ClientSessionContext, req: CandidateRequest): Promise<readonly InputTriggerCandidate[]>
  /**
   * Synchronous breadcrumb rendered above this source's group, re-polled on
   * every hit. Implementing IS the participation claim; `undefined` means
   * this request needs no header. A crumb pick routes back through
   * {@link InputTriggerSource.onPick} with `action: 'drill'` and the crumb's
   * `value` as the candidate value, so returning to a step and descending
   * into one are the same outcome.
   * @param session - stable session projection.
   * @param req - the live query and how the menu reached it.
   * @returns the crumbs to render, or undefined for no header.
   */
  header?(session: ClientSessionContext, req: HeaderRequest): readonly InputTriggerCrumb[] | undefined
  /** Every pick lands here; claim/insert outcomes are executed by the pipeline via the scoped input events. */
  onPick(pick: InputTriggerPick): PickOutcome
  /** Synchronous space-time adjudication over hot state only. `token` is the just-completed leading token (e.g. '/goal'). */
  matchSpace?(session: ClientSessionContext, token: string): PickOutcome
  /**
   * Enter-time adjudication; may strong-wait the source's own warmup and
   * reject on warmup failure. `line` is the full trimmed draft: the source
   * parses it and applies its own kind policy — args-tolerant kinds claim
   * with trailing text present, bare-token-only kinds answer undefined
   * unless the line is exactly the token. `envelope` describes the rest of
   * the composer submission; a source that would consume the line but cannot
   * consume the whole envelope throws to surface the refusal and leave the
   * submission intact.
   */
  matchEnter?(
    session: ClientSessionContext,
    line: string,
    signal: AbortSignal,
    envelope: SubmitEnvelope,
  ): Promise<PickOutcome>
  /**
   * Restore-time claim resolution for a persisted command chip. Answers the
   * claim `matchSpace` would make for `token` (e.g. '/goal') after awaiting
   * the source's own warmup, and never acts: a token that would open a
   * popup, run an action, or execute detached answers undefined. Rejects when
   * the warmup fails or `signal` aborts.
   */
  matchClaim?(session: ClientSessionContext, token: string, signal: AbortSignal): Promise<CommandClaim | undefined>
  /**
   * Scope-birth prewarm hook (fire-and-forget): the per-session controller
   * calls it once when the session scope comes alive so sources can fetch
   * their backing data before the first interaction.
   */
  warm?(session: ClientSessionContext): void
  /**
   * Synchronous hot-snapshot name roll for plain-text reference decoration.
   * Implementing IS the participation claim: the render side
   * scans the draft for `<trigger><name>` tokens and decorates exact matches.
   * `undefined` = backing data not warm yet — no decoration, never a fetch
   * (the render path must stay synchronous and side-effect free).
   */
  lexicon?(session: ClientSessionContext): readonly string[] | undefined
  /**
   * Subscribe to changes of this source's {@link InputTriggerSource.lexicon} answer
   * for one session (backing data settled, invalidated, or refreshed). The
   * controller re-polls lexicon on each notification; a source whose roll
   * never changes after warm omits the hook.
   * @param session - stable session projection.
   * @param listener - invalidation callback.
   * @returns unsubscribe.
   */
  subscribeLexicon?(session: ClientSessionContext, listener: () => void): () => void
  /**
   * Open a reference preview without changing or submitting the draft.
   * @param session - session owning the composer.
   * @param reference - source-owned id and optional chip glyph; text references retain their trigger.
   * @returns whether this source accepted the preview, possibly awaiting its catalog; false leaves the editor gesture unchanged.
   */
  openReference?(session: ClientSessionContext, reference: Pick<ReferenceInsert, 'ref' | 'appearance'>): boolean
  /** Reference codec; required for sources producing insert outcomes. */
  readonly codec?: ReferenceCodec
}

/** Trigger availability tier, derived from the input phase by the wiring layer. */
export interface TriggerGuard {
  /** plain: '/' and '@' live; claimed: '/' suppressed, '@' live; frozen: none. */
  readonly tier: 'plain' | 'claimed' | 'frozen'
}
