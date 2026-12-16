/**
 * User-facing permission presets over the independent sandbox-mode and
 * approval-policy knobs. A switch records the selected preset, then writes
 * changed knobs through their canonical setters. Execution, prompt narration,
 * and replay keep reading their knob folds. The preset event preserves user
 * intent when two presets share a bundle. The Auto mode integration may
 * publish one fixed preset with a synchronous admission check; while live it
 * appears in both current-session options and selectable defaults, falling back
 * to the composed default if selected and later absent. The read
 * side exposes a process catalog plus the current-value-only `permissions`
 * Session projection; the write side ships as the `/permission` command and
 * the `set` Remote, whose Session resource the session controller's resolver
 * names from `request.sessionId`.
 *
 * @module dsh-permission-presets
 */
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-agent'

import type { Volatile } from '@deepseek-ai/cordis'

import { Context, Service } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CommandDefinitionId } from '@deepseek-ai/dsh-commands/types'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type { SandboxMode } from '@deepseek-ai/dsh-sandbox'
import { SANDBOX_MODES, setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
// Side-effect type import: declaration-merges `ctx.shell` (the capability fact
// `sandboxMode` this service reads), without a value dependency on the seam.
import type {} from '@deepseek-ai/dsh-shell'
import type { ApprovalPolicy } from '@deepseek-ai/dsh-user-approval'
import { APPROVAL_POLICIES, setApprovalPolicy } from '@deepseek-ai/dsh-user-approval'
// Type-only: resolves the required projection service and optional settings/command children.
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-tools'
import type {
  PermissionCatalog,
  PermissionPresetSetRequest,
  PermissionSelection,
  PresetOption,
} from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    permissionPresets: PermissionPresetService
  }
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * Records the selected preset as durable, log-only user intent. The knob
     * events follow in the same turn and control execution; this event stays
     * out of the model transcript and lets the permission projection unit
     * preserve a selection when bundles match.
     */
    'permission/preset': { preset: string }
  }
}

/** One preset's sandbox/approval bundle and optional client presentation. */
export interface PresetSpec {
  /** The `sandbox/mode` value the preset writes through. */
  sandbox: SandboxMode
  /** The `approval/policy` value the preset writes through. */
  approval: ApprovalPolicy
  /** The display label a client shows for this preset; the raw table key when omitted. */
  name?: string
  /** One user-facing sentence on what the preset means; omitted when not configured. */
  description?: string
}

/**
 * Returned when effective knob values match no available preset. Clients may
 * show it as the current value, but it is never a switch target or event payload.
 */
export const CUSTOM_PRESET = 'custom'

/** Canonical identity of the experimental per-response review preset. */
export const AUTO_PRESET = 'auto'

/** Structured error code of a call refused because its Session selects Auto while no Auto integration is registered. */
const AUTO_PRESET_UNAVAILABLE = 'AUTO_PRESET_UNAVAILABLE'

/**
 * Fixed execution bundle for the live Auto integration. Reviewer denials are
 * final under either policy; the approval policy only decides whether a failed
 * review can ask the user. `ask` lets it ask; a stored Auto identity also
 * matches `never`, which a delegated child pins so a failed review fails its calls.
 */
const AUTO_PRESET_SPEC: PresetSpec = {
  sandbox: 'danger-full-access',
  approval: 'ask',
}

/**
 * The projection unit's knob state: the last seen value of each knob event,
 * null before an override (composition defaults apply at view time).
 */
export interface KnobState {
  /** Last `permission/preset` payload, or null. */
  preset: string | null
  /** Last `sandbox/mode` payload, or null. */
  sandbox: SandboxMode | null
  /** Last `approval/policy` payload, or null. */
  approval: ApprovalPolicy | null
}

/** Projection state for permission overrides and constructor-seed status. */
interface PermissionProjectionState extends KnobState {
  /** Whether the log contains a constructor-seed boundary. */
  seeded: boolean
}

const permissionStateSchema: zod.ZodType<PermissionProjectionState> = zod.object({
  preset: zod.string().nullable(),
  sandbox: zod.union([
    zod.literal('read-only'),
    zod.literal('workspace-write'),
    zod.literal('danger-full-access'),
  ]).nullable(),
  approval: zod.union([zod.literal('ask'), zod.literal('never')]).nullable(),
  seeded: zod.boolean(),
}).strict()

/** State for the empty log: every knob at its composition default. */
const EMPTY_KNOBS: KnobState = { preset: null, sandbox: null, approval: null }

/**
 * One-event permission-state transition (the projection unit's `apply`). Unrelated
 * events return the same reference — the registry's change gate.
 * @param state - the folded knob state before `event`.
 * @param event - one committed session event.
 * @returns the next state; the same reference when the event is unrelated.
 */
function applyPermissionEvent(
  state: PermissionProjectionState,
  event: SessionEvent,
): PermissionProjectionState {
  switch (event.type) {
    case 'permission/preset':
      return { ...state, preset: event.data.preset }
    case 'sandbox/mode':
      return { ...state, sandbox: event.data.mode }
    case 'approval/policy':
      return { ...state, approval: event.data.policy }
    case 'session/end-seed':
      return { ...state, seeded: true }
    default:
      return state
  }
}

/** User setting resolved when a new session receives its initial permission. */
export interface PermissionSettings {
  /** Preset pinned into a newly created session. */
  defaultPreset: string
}

/** The {@link PermissionPresetService} config: preset table, composition default, and confirmation opt-outs. */
export interface Config {
  /**
   * The preset table: name → knob bundle. Defaults to `workspace-write`
   * (workspace-write + ask) and `danger-full-access` (danger-full-access +
   * never). The names `custom` and `auto` are reserved for derived state and
   * the Auto mode integration respectively.
   */
  presets: Record<string, PresetSpec>
  /**
   * Default for new sessions. When omitted, the preset matching the composed
   * sandbox and approval defaults is used. May name a dynamically contributed
   * preset such as `auto`; when that integration is absent, it falls back to
   * the composed default.
   */
  defaultPreset: Volatile<string | undefined>
  /**
   * Preset ids whose GUI risk confirmation dialog is skipped. Persisted on the
   * permission namespace so any gated mode can opt out of repeated prompts.
   */
  skipConfirmations: Volatile<string[]>
}

/**
 * Render a failed switch for the Remote caller. `emit()` aggregates listener
 * failures, so prefer their messages over the wrapper text; a fence or
 * validation hint must survive the round trip.
 * @param error - the thrown value from the preset application.
 * @returns the actionable message, joined when several listeners failed.
 */
function failureMessage(error: unknown): string {
  if (error instanceof AggregateError) {
    /* v8 ignore next -- listener failures are Error instances */
    return error.errors.map(member => member instanceof Error ? member.message : String(member)).join('; ')
  }
  /* v8 ignore next -- the setters and the log append only throw Error subclasses */
  return error instanceof Error ? error.message : String(error)
}

/**
 * Owns the deployment's configured permission presets, the fixed Auto
 * integration hook, and their write path. Requires a confining `ctx.shell` executor and
 * `ctx.approval`; unmatched knob values are reported as
 * {@link CUSTOM_PRESET}, not an error.
 */
export class PermissionPresetService extends TypertRemoteService {
  // Inline schema call: the config catalog walks `static Config` statically.
  static Config = z.object({
    presets: z.dict(z.object({
      sandbox: z.union(SANDBOX_MODES as SandboxMode[]).required(),
      approval: z.union(APPROVAL_POLICIES as ApprovalPolicy[]).required(),
      name: z.string(),
      description: z.string(),
    })).default({
      'workspace-write': {
        sandbox: 'workspace-write', approval: 'ask',
        name: 'workspace-write', description: 'Write inside the workspace and permitted temporary directories; wider retries require approval.',
      },
      'danger-full-access': {
        sandbox: 'danger-full-access', approval: 'never',
        name: 'danger-full-access', description: 'Full file access without approval prompts.',
      },
    }),
    defaultPreset: z.string().volatile(),
    skipConfirmations: z.array(z.string()).default([]).volatile(),
  })

  static inject = ['shell', 'approval', 'sessions', 'agents', 'sessionProjections']

  private readonly presets: Record<string, PresetSpec>
  private autoAdmit: (() => void) | undefined
  private defaultSettings: () => PermissionSettings

  private permissionProjectionHandle: ProjectionHandle<PermissionProjectionState> | undefined

  constructor(ctx: Context, config: Config) {
    super(ctx, 'permissionPresets')

    ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
    // The schema defaulted the table — the cast records that runtime fact.
    this.presets = config.presets
    if (CUSTOM_PRESET in this.presets) {
      throw new Error(`permission: "${CUSTOM_PRESET}" is reserved for the derived not-a-preset state and cannot name a table entry`)
    }
    if (AUTO_PRESET in this.presets) {
      throw new Error(`permission: "${AUTO_PRESET}" is reserved and cannot name a configured preset`)
    }
    if (ctx.shell.sandboxMode === undefined) {
      throw new Error('permission: the mounted bash executor does not confine (no sandboxMode) — presets bundle a sandbox mode, so composing this plugin over an unconfined executor is a misconfiguration')
    }
    const inferredDefault = this.derive(EMPTY_KNOBS)
    const configuredDefault = config.defaultPreset.get()
    if (configuredDefault === CUSTOM_PRESET) {
      throw /* plain-error: plugin startup configuration invariant; callers do not branch on a code */ new Error(`permission: unknown default preset "${CUSTOM_PRESET}"`)
    }
    if (configuredDefault === undefined && inferredDefault === CUSTOM_PRESET) {
      throw new Error('permission: composed sandbox and approval defaults match no preset; configure defaultPreset explicitly')
    }
    if (configuredDefault !== undefined && configuredDefault !== AUTO_PRESET) {
      this.resolve(configuredDefault)
    }
    this.defaultSettings = () => {
      const defaultPreset = config.defaultPreset.get() ?? inferredDefault
      if (this.specOf(defaultPreset) !== undefined) return { defaultPreset }
      if (defaultPreset === AUTO_PRESET && inferredDefault !== CUSTOM_PRESET) return { defaultPreset: inferredDefault }
      throw new Error(`permission: unknown default preset "${defaultPreset}"`)
    }
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    ctx.on('agent/created', ({ agent }) => {
      this.pinInitialPermission(agent.session)
    }, { prepend: true })
    const selectionSchema = zod.object({
      currentValue: zod.string().min(1),
    }) as zod.ZodType<PermissionSelection>
    this.permissionProjectionHandle = await ctx.sessionProjections.register({
      key: 'permissions',
      stateVersion: 2,
      stateSchema: permissionStateSchema,
      init: () => ({ ...EMPTY_KNOBS, seeded: false }),
      apply: applyPermissionEvent,
      wire: { viewSchema: selectionSchema, view: state => ({ currentValue: this.derive(state) }) },
    })
    for (const agent of ctx.agents.list()) {
      this.pinInitialPermission(agent.session)
    }

    // A Session that still selects Auto after its integration left, as during
    // application shutdown, would otherwise run calls with Full access and no
    // review. Guards only deny, so no listener order can reopen this.
    ctx.inject(['tools'], (toolsCtx) => {
      toolsCtx.effect(() => toolsCtx.tools.guard((execution) => {
        const agent = execution.agent
        if (agent === undefined || this.autoAdmit !== undefined) return undefined
        if (this.permissionState(agent.session).preset !== AUTO_PRESET) return undefined
        return {
          reason: 'Auto mode is not available, so this call was not executed.',
          info: { name: 'AutoPresetUnavailableError', code: AUTO_PRESET_UNAVAILABLE },
        }
      }), 'permissionPresets Auto guard')
    })

    // The /permission command: the one write path a web client uses (the
    // popup contribution submits the picked preset as this line). The child
    // activates only when a command registry is composed.
    ctx.inject(['commands'], (commandCtx) => {
      commandCtx.commands.register({
        definitionId: brandString<CommandDefinitionId>('@deepseek-ai/dsh-permission-presets'),
        name: 'permission',
        description: 'Switch the permission preset (sandbox mode + approval policy)',
        input: { hint: '<preset>' },
        // No settlement text labels its value with this command's own name: a
        // surface that renders `name · text` (the web command row) would
        // otherwise read `permission · Permission preset: workspace-write.`
        handler: ({ agent, rawInput }) => {
          const name = rawInput.trim()
          if (name === '') {
            return { kind: 'success', text: `current preset ${this.current(agent.session)} (available: ${this.names.join(', ')})` }
          }
          if (!this.names.includes(name)) {
            return { kind: 'error', text: `unknown preset "${name}" (available: ${this.names.join(', ')})` }
          }
          try {
            this.apply(agent.session, name, (policy) => { this.ctx.approval.setPolicy(agent, policy) })
            return { kind: 'success', text: `preset ${name}` }
          } catch (error: unknown) {
            // The write path is a dispatch (`sandbox/mode`, `approval/policy`),
            // so a listener veto arrives as an AggregateError; surface the
            // veto reason instead of the aggregate message.
            return { kind: 'error', text: failureMessage(error) }
          }
        },
      })
    })
  }

  /**
   * The advertised preset names: configured entries in declaration order,
   * followed by Auto while its integration is live.
   * @returns every switchable preset name.
   */
  get names(): readonly string[] {
    return [...Object.keys(this.presets), ...(this.autoAdmit === undefined ? [] : [AUTO_PRESET])]
  }

  /**
   * Read the complete process-level catalog exposed to current-session UI.
   * @returns every currently selectable preset in contribution order.
   */
  @Remote('catalog')
  catalog(): PermissionCatalog {
    const options = this.names.map(name => this.optionOf(name))
    return {
      options,
      defaultOptions: options,
      defaultPreset: this.defaultSettings().defaultPreset,
    }
  }

  /**
   * Switch one live Session to another preset, opened as a Remote call so a
   * caller's Session access is decided before any preset is resolved or any
   * knob is written. The call's `session` resource is the Session named by
   * `request.sessionId`, per {@link PermissionPresetSetRequest}; the session
   * controller's resolver names it.
   *
   * The switch appends `permission/preset` and the changed knob events to the
   * Session log, so persisted-only Sessions are refused: they have no live log
   * to append to.
   * @param request - live target Session and the preset name to switch to.
   * @returns the Session's current selection after the switch, read the way
   * the client reads it: the recorded preset while its bundle still matches,
   * otherwise the first preset whose bundle matches, otherwise `custom`.
   * @throws {RemoteError} `gateway/bad-request` for an unknown preset name or a
   * Session this process does not hold live; neither call writes.
   */
  @Remote({ name: 'set' })
  setPreset(request: PermissionPresetSetRequest): PermissionSelection {
    return this.switchPreset(request, (session, policy) => { setApprovalPolicy(session, policy) })
  }

  /**
   * Apply one preset switch, letting the caller own the approval write.
   *
   * A Remote parameter cannot carry an Agent, so a caller that holds the
   * target's Agent supplies a setter routing the approval knob through the
   * approval service; that caller then keeps the model-visible policy notice
   * its own switch produces. {@link setPreset} writes the knob directly.
   * @param request - live target Session and the preset name to switch to.
   * @param setApproval - writes the approval policy on the resolved Session.
   * @returns the Session's current selection after the switch.
   * @throws {RemoteError} `gateway/bad-request` for an unknown preset name or a
   * Session this process does not hold live; neither call writes.
   */
  private switchPreset(
    request: PermissionPresetSetRequest,
    setApproval: (session: Session, policy: ApprovalPolicy) => void,
  ): PermissionSelection {
    const session = this.callSession(request.sessionId)
    try {
      this.apply(session, request.preset, (policy) => { setApproval(session, policy) })
    } catch (error: unknown) {
      throw new RemoteError('gateway/bad-request', failureMessage(error), {}, { cause: error })
    }
    return { currentValue: this.current(session) }
  }

  /**
   * Read the live Session one Remote call names.
   * @param sessionId - id carried by the request.
   * @returns the live Session.
   * @throws {RemoteError} `gateway/bad-request` when no live Session carries the id.
   */
  private callSession(sessionId: PermissionPresetSetRequest['sessionId']): Session {
    const session = this.ctx.sessions.get(sessionId)
    if (session === undefined) {
      throw new RemoteError('gateway/bad-request', `permission: no live session "${sessionId}"`, {})
    }
    return session
  }

  /**
   * Publish the fixed Auto preset for the calling integration's effect
   * lifetime.
   * @param admit - synchronous gate run before live Auto selection, fresh-session default seeding, or restore.
   * @returns the async effect disposer that removes Auto.
   */
  registerAuto(admit: () => void): () => Promise<void> {
    return this.ctx.effect(() => {
      if (this.autoAdmit !== undefined) throw new Error('permission: preset "auto" is already registered')
      this.autoAdmit = admit
      this.emitCatalogChanged()
      return () => {
        this.autoAdmit = undefined
        this.emitCatalogChanged()
      }
    }, 'permissionPresets.registerAuto()')
  }

  /**
   * The preset currently selected as the default for future sessions.
   * @returns the resolved settings value, or the composition default without
   * a mounted settings provider.
   */
  get defaultPreset(): string {
    return this.defaultSettings().defaultPreset
  }

  private permissionState(session: Session): PermissionProjectionState {
    if (this.permissionProjectionHandle === undefined) {
      throw new Error('permission: presets are not ready; await plugin activation before creating or restoring a session')
    }
    return this.permissionProjectionHandle.stateOf(session)
  }

  /**
   * Resolve the preset matching the effective knob values. A still-matching
   * last selection wins shared-bundle ties, and a still-selected Auto also
   * matches the `never` approval policy; otherwise the first configured
   * match wins. Returns
   * {@link CUSTOM_PRESET} when no available preset matches.
   * @param session - the session whose knob state is read.
   * @returns the effective preset name, or `custom` when nothing matches.
   */
  current(session: Session): string {
    return this.derive(this.permissionState(session))
  }

  /** Resolve the preset for one folded knob state (the shared mathematics of `current` and the projection unit). */
  private derive(state: KnobState): string {
    const sandbox = state.sandbox ?? this.ctx.shell.sandboxMode
    const approval = state.approval ?? this.ctx.approval.config.policy ?? 'ask'
    const matches = (spec: PresetSpec): boolean => spec.sandbox === sandbox && spec.approval === approval
    if (state.preset !== null) {
      const spec = this.specOf(state.preset)
      if (spec !== undefined && matches(spec)) return state.preset
      if (state.preset === AUTO_PRESET && spec?.sandbox === sandbox && approval === 'never') return AUTO_PRESET
    }
    for (const [name, spec] of Object.entries(this.presets)) {
      if (matches(spec)) return name
    }
    return CUSTOM_PRESET
  }

  /**
   * Resolve an available preset's knob bundle.
   * @param name - the preset name to resolve.
   * @returns the configured bundle.
   * @throws when `name` is neither configured nor the currently live Auto preset.
   */
  resolve(name: string): PresetSpec {
    const spec = this.specOf(name)
    if (spec === undefined) {
      throw new Error(`permission: unknown preset "${name}" (known: ${this.names.join(', ')})`)
    }
    return spec
  }

  /**
   * Build the client option for an available preset or {@link CUSTOM_PRESET}.
   * A missing label falls back to the preset key.
   * @param name - a configured preset key, live `auto`, or `custom`.
   * @returns the option a client renders.
   * @throws when `name` is neither a configured preset, live `auto`, nor `custom`.
   */
  optionOf(name: string): PresetOption {
    if (name === CUSTOM_PRESET) {
      return { value: CUSTOM_PRESET, name: 'Custom', description: 'Current sandbox and approval settings do not match a preset.' }
    }
    const spec = this.resolve(name)
    return {
      value: name,
      name: spec.name ?? name,
      ...spec.description !== undefined ? { description: spec.description } : {},
      // Auto runs without a sandbox and its warning comes from a separately loaded browser plugin.
      ...name === AUTO_PRESET ? { requiresConfirmation: true as const } : {},
    }
  }

  /**
   * Record a changed preset, then update each changed knob through its own
   * setter. Selecting the effective preset again appends nothing.
   * @param session - the session the switch belongs to.
   * @param name - the preset to switch to; unknown names throw.
   */
  set(session: Session, name: string): void {
    this.apply(session, name, (policy) => { setApprovalPolicy(session, policy) })
  }

  /** Apply one preset through its durable identity and canonical knob setters. */
  private apply(session: Session, name: string, setApproval: (policy: ApprovalPolicy) => void): void {
    const spec = this.resolve(name)
    if (name === AUTO_PRESET) this.autoAdmit?.()
    const current = this.current(session)
    const knobs = this.permissionState(session)
    const updateKnobs = (): void => {
      if (spec.sandbox !== (knobs.sandbox ?? this.ctx.shell.sandboxMode)) {
        setSandboxMode(session, spec.sandbox)
      }
      if (spec.approval !== (knobs.approval ?? this.ctx.approval.config.policy ?? 'ask')) {
        setApproval(spec.approval)
      }
    }
    if (current !== name) session.append('permission/preset', { preset: name })
    updateKnobs()
  }

  /**
   * Fill every missing permission fact during Agent creation. A
   * genuinely fresh session uses the current user default; seeded or partially
   * initialized sessions preserve their effective knob values and only gain
   * the missing durable facts. A stored Auto identity requires its live
   * integration and passes its admission check before
   * creation completes. Creation while the permission reader is still registering
   * fails so the publishing caller can roll back.
   */
  private pinInitialPermission(session: Session): void {
    const state = this.permissionState(session)
    const { preset, sandbox, approval, seeded } = state
    if (preset === AUTO_PRESET) {
      if (this.autoAdmit === undefined) {
        throw new Error('permission: cannot restore preset "auto" without its active integration')
      }
      this.autoAdmit()
    }
    if (preset === null && sandbox === null && approval === null && !seeded) {
      const name = this.defaultPreset
      const spec = this.resolve(name)
      if (name === AUTO_PRESET) this.autoAdmit?.()
      session.append('permission/preset', { preset: name })
      setSandboxMode(session, spec.sandbox)
      setApprovalPolicy(session, spec.approval)
      return
    }

    const effective = this.derive(state)
    if (preset === null && effective !== CUSTOM_PRESET) {
      session.append('permission/preset', { preset: effective })
    }
    if (sandbox === null) {
      setSandboxMode(session, this.ctx.shell.sandboxMode as SandboxMode)
    }
    if (approval === null) {
      setApprovalPolicy(session, this.ctx.approval.config.policy ?? 'ask')
    }
  }

  /** Publish a non-vetoing payload-free catalog invalidation. */
  private emitCatalogChanged(): void {
    for (const listener of this.ctx.events.dispatch('emit', ['permission-presets/catalog-changed']) as Array<() => unknown>) {
      try {
        const returned = listener()
        if (returned != null && typeof (returned as PromiseLike<unknown>).then === 'function') {
          void Promise.resolve(returned as PromiseLike<unknown>).catch((error: unknown) => {
            this.ctx.logger.warn(`permission: catalog-changed listener failed: ${error instanceof Error ? error.message : String(error)}`)
          })
        }
      } catch (error: unknown) {
        this.ctx.logger.warn(`permission: catalog-changed listener failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  /** Resolve one configured or currently live fixed preset without throwing. */
  private specOf(name: string): PresetSpec | undefined {
    return this.presets[name]
      ?? (name === AUTO_PRESET && this.autoAdmit !== undefined ? AUTO_PRESET_SPEC : undefined)
  }
}

export default PermissionPresetService
