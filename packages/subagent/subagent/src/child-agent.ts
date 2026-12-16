/**
 * Shared in-process child composition: the delegation-depth budget, the
 * durable session metadata, the resolved child `AgentOptions`, the delegated
 * policy seed, and the scoped setup used by local activations.
 *
 * @module @deepseek-ai/dsh-subagent/child-agent
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions, CreateAgentOptions } from '@deepseek-ai/dsh-agent'
import type { SandboxMode } from '@deepseek-ai/dsh-sandbox'
import type { Session } from '@deepseek-ai/dsh-session'
import { PERSONA_PREFIX_SECTION } from '@deepseek-ai/dsh-system-prompt'
import type { ToolRestriction } from '@deepseek-ai/dsh-tools'
// Type-only: make `ctx.get('sandboxPolicy')`, `ctx.get('approval')`, and
// `ctx.get('permissionPresets')` resolve to their services when composed — delegation consumes them
// opportunistically (the documented `ctx.get` pattern), never as a hard dep —
// and merge the inherited permission session-event payloads.
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-permission-presets'
// Type-only: make `ctx.get('agentPresets')` resolve to the preset roster when
// composed — a child inherits its parent's composition opportunistically (the
// documented `ctx.get` pattern), never as a hard dep. A rosterless deployment
// keeps its model-facing rows on the host plane, where the child already sees
// them through the tool registry's global layer.
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
// Type-only: make `ctx.get('execHostPolicy')` resolve to the execution-host selection when composed — a child
// inherits the machines its parent may use opportunistically (the documented `ctx.get` pattern), never as a
// hard dep. The values a delegation carries have their own structural type, so the published declarations name no
// package this one only dev-depends on.
import type {} from '@deepseek-ai/dsh-exec-host-policy'
import type { WorkingDirectoryHost } from '@deepseek-ai/dsh-working-directory'
import { delegationDepthOf } from './depth.ts'
import { SubagentError } from './error.ts'

/** Thrown when starting a child would exceed the requested depth cap; `code` is `DEPTH_EXCEEDED`. */
export class SubagentDepthError extends SubagentError {
  constructor(public readonly attemptedDepth: number, public readonly maxDepth: number) {
    super(`subagent depth ${attemptedDepth} exceeds maxDepth ${maxDepth}`, 'DEPTH_EXCEEDED')
    this.name = 'SubagentDepthError'
  }
}

/**
 * Resolve the child's delegation depth from its parent and enforce an optional
 * cap. The persisted parent header is the monotone floor, so a resumed parent
 * cannot delegate as if it were top-level.
 * @param parent - the delegating parent agent.
 * @param maxDepth - optional absolute cap the resolved depth must not exceed.
 * @returns the child's non-negative safe-integer depth.
 * @throws {SubagentDepthError} when the resolved depth exceeds `maxDepth`.
 * @throws {SubagentError} `INVALID_DEPTH` when the resolved depth leaves the safe-integer range.
 */
export function resolveChildDepth(parent: Agent, maxDepth: number | undefined): number {
  const childDepth = delegationDepthOf(parent) + 1
  if (!Number.isSafeInteger(childDepth)) {
    throw new SubagentError('subagent child depth exceeds the safe-integer range', 'INVALID_DEPTH')
  }
  if (maxDepth !== undefined && childDepth > maxDepth) {
    throw new SubagentDepthError(childDepth, maxDepth)
  }
  return childDepth
}

/**
 * Capture the parent's current model choice and configured output controls.
 * A recorded choice applies even before the parent uses it in a request;
 * adapter-defaulted effort remains unselected.
 * @param parent - delegating parent Agent.
 * @returns detached Agent options for child-option merging.
 */
export function parentAgentOptionsForDelegation(parent: Agent): AgentOptions {
  const {
    provider: _createdProvider,
    model: _createdModel,
    reasoningEffort: _createdReasoningEffort,
    ...createdOptions
  } = parent.options
  return {
    ...createdOptions,
    ...parent.model.current(),
  }
}

/**
 * Resolve the child's `AgentOptions`: the parent's provider/model,
 * reasoning-effort, and maxTokens values unless the request overrides them,
 * stamped with the child's own delegation depth. Changing the route without
 * naming an effort clears the parent's route-owned effort so the selected
 * model resolves its own default.
 * @param parent - the delegating parent whose route the child inherits.
 * @param requested - per-child overrides, if any.
 * @param childDepth - the resolved delegation depth to stamp.
 * @returns the resolved options for `ctx.agents.create()`.
 */
export function resolveChildAgentOptions(
  parent: Agent,
  requested: AgentOptions | undefined,
  childDepth: number,
): AgentOptions {
  const parentOptions = parentAgentOptionsForDelegation(parent)
  const parentProvider = parentOptions.provider
  const parentModel = parentOptions.model
  const parentReasoningEffort = parentOptions.reasoningEffort
  const parentMaxTokens = parentOptions.maxTokens
  const resolved: AgentOptions = {
    ...parentProvider !== undefined ? { provider: parentProvider } : {},
    ...parentModel !== undefined ? { model: parentModel } : {},
    ...parentReasoningEffort !== undefined ? { reasoningEffort: parentReasoningEffort } : {},
    ...parentMaxTokens !== undefined ? { maxTokens: parentMaxTokens } : {},
    ...requested,
    subagentDepth: childDepth,
  }
  const routeChanged = resolved.provider !== parentProvider || resolved.model !== parentModel
  if (routeChanged && requested?.reasoningEffort === undefined) delete resolved.reasoningEffort
  return resolved
}

/**
 * Build the child session's durable creation metadata: the parent's workspace,
 * its direct lineage, coarse product origin, the recursion budget that must
 * survive persistence, the composition the child runs under, and the seeded
 * marker the manager adds when it creates the child from inherited history.
 *
 * Omitted selection uses the parent's live composition, including any switch
 * made while the parent was blank.
 * @param parent - the delegating parent agent.
 * @param childDepth - the resolved delegation depth to persist.
 * @param selectedPreset - independent selection, or omission to inherit the parent.
 * @returns the `meta` for `ctx.agents.create()`.
 */
export function childSessionMeta(
  parent: Agent,
  childDepth: number,
  selectedPreset?: string,
): NonNullable<CreateAgentOptions['meta']> {
  const parentHeader = parent.session.header
  const agentPreset = selectedPreset ?? parent.ctx.get('agentPresets')?.composedPreset(parent.ctx)
  return {
    ...parentHeader.cwd !== undefined ? { cwd: parentHeader.cwd } : {},
    ...agentPreset === undefined ? {} : { agentPreset },
    parentSession: parentHeader.id,
    // Navigation classification only; the descriptor remains the authority
    // for mode and continuation capability.
    origin: 'subagent',
    // Durable: the recursion budget must survive persistence and resume.
    delegationDepth: childDepth,
  }
}

/** The scoped composition a child agent's creation window applies. */
export interface ChildComposition {
  /** Preset to mount; omission shares a supplied creator or uses host composition. */
  readonly agentPreset?: string | undefined
  /** Historical descriptor persona reapplied only during cold resume. */
  readonly persona?: string | undefined
  /** Historical descriptor tool restriction reapplied only during cold resume. */
  readonly toolFilter?: ToolRestriction | undefined
}

/**
 * Model-facing delegation-scope and message-authorship statement for every in-process child. A
 * runtime-context contribution rather than a system-prompt section, so the
 * deployment's system prompt stays uniform across parents and children.
 */
export const SUBAGENT_DELEGATION_CONTEXT
  = 'You are a delegated subagent: your permission scope was fixed when you were started and cannot be '
    + 'widened from inside this session — operations that require approval are rejected automatically. '
    + 'When the task needs access beyond that scope, do not retry the denied operation; state the '
    + 'limitation in your reply so the delegating agent can handle it. Messages from other agents begin with '
    + '"Agent <name> sent a message:". Other user messages come from the human user, who reads this conversation '
    + 'directly. You can still message other agents to coordinate, but answer the human user in your reply.'

/**
 * Compose a child before publication and restore historical descriptor overrides.
 * Explicit selection mounts the named preset. Omission joins a supplied creator's
 * current generation; a restored child without a saved preset uses host composition.
 * Registrations belong to the child's scope.
 * @param childCtx - the child agent's scoped creation context.
 * @param parent - creator for fresh delegation; absent during target-only restoration.
 * @param composition - independent preset and any overrides read from a historical descriptor.
 * @returns A promise when mounting an independent preset; otherwise completes synchronously.
 * @throws {SubagentError} `PRESET_UNAVAILABLE` when a preset is selected but the preset
 *   service is absent. An unknown or unloadable selected preset rejects with the registry's
 *   `RemoteError` code.
 */
export function applyChildComposition(
  childCtx: Context,
  parent: Agent | undefined,
  composition: ChildComposition,
): void | Promise<void> {
  if (composition.agentPreset !== undefined) {
    const presets = childCtx.get('agentPresets')
    if (presets === undefined) {
      throw new SubagentError('selecting a child agent preset requires the agent-presets service', 'PRESET_UNAVAILABLE')
    }
    return presets.mount(childCtx, composition.agentPreset).then(() => {
      applyChildOverrides(childCtx, composition)
    })
  }
  if (parent !== undefined) childCtx.get('agentPresets')?.composeFrom(childCtx, parent.ctx)
  applyChildOverrides(childCtx, composition)
}

function applyChildOverrides(childCtx: Context, composition: ChildComposition): void {
  childCtx.systemPrompt.context({
    name: 'subagent:delegation',
    order: childCtx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION'),
    text: SUBAGENT_DELEGATION_CONTEXT,
  })
  if (composition.persona !== undefined) {
    childCtx.systemPrompt.section({
      name: PERSONA_PREFIX_SECTION,
      order: childCtx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
      text: composition.persona,
    })
  }
  if (composition.toolFilter !== undefined) childCtx.tools.restrict(composition.toolFilter)
}

/** One machine of a parent's list, as a delegation carries it: the local machine, or an execution host with its directory. */
type DelegatedHost =
  | { readonly kind: 'local' }
  | { readonly kind: 'exec-host'; readonly id: string; readonly cwd: string }

/** Policy seeded onto a child session's log at the delegation boundary. */
export interface DelegatedPolicyOverrides {
  /**
   * The parent's current preset identity when it runs in Auto or Full access;
   * the child keeps it under the pinned `never` approval policy.
   */
  readonly permissionPreset: 'auto' | 'danger-full-access' | undefined
  /** The parent session's explicit sandbox-mode override, or `undefined` without one. */
  readonly sandboxMode: SandboxMode | undefined
  /**
   * `'never'` whenever the approval capability is composed, `undefined`
   * otherwise: a delegated child acts only within the sandbox scope fixed at
   * delegation, so its asks are rejected deterministically.
   */
  readonly approvalPolicy: 'never' | undefined
  /**
   * The machines the parent's tool calls may run on, and in `host` the execution host they run on now, `null`
   * for the local machine; `undefined` without the exec-host-policy service. The child starts with the list,
   * and on that machine when the list holds it; `host` is `undefined` when it does not.
   */
  readonly execHosts: {
    readonly hosts: readonly DelegatedHost[]
    readonly host: WorkingDirectoryHost | null | undefined
  } | undefined
}

/**
 * Capture the permission state to seed into one delegation. Call synchronously before
 * the child start's first await: a later parent switch belongs to the
 * parent's future, not to this child. Auto and Full access identities are
 * inherited only through the in-process DSH path so either can replace a stale
 * same-bundle fork value. Only the parent session's explicit sandbox override
 * is captured — never deployment defaults or one-shot grants — and the approval
 * policy is pinned to `'never'` regardless of the parent's own policy. The parent's
 * allowed execution hosts and current host are captured as they are at this call. A parent whose
 * calls run on a machine its own list does not hold gives the child the list alone: the child's
 * calls then run on the local machine, or on the host a fork inherited when it starts in its parent's
 * directory, and are refused there when the list lacks that machine, as the parent's are.
 * @param parent - the delegating parent agent.
 * @returns the sandbox override (or `undefined` without one), the approval pin, and the execution hosts.
 */
export function captureDelegatedPolicyOverrides(parent: Agent): DelegatedPolicyOverrides {
  const preset = parent.ctx.get('permissionPresets')?.current(parent.session)
  const execHostPolicy = parent.ctx.get('execHostPolicy')
  let execHosts: DelegatedPolicyOverrides['execHosts']
  if (execHostPolicy !== undefined) {
    const hosts = execHostPolicy.allowedHosts(parent.session)
    const current = execHostPolicy.currentHost(parent.session)
    let host: WorkingDirectoryHost | null | undefined
    if (holdsMachine(hosts, current)) host = current.kind === 'local' ? null : { id: current.id, cwd: current.cwd }
    execHosts = { hosts, host }
  }
  return {
    permissionPreset: preset === 'auto' || preset === 'danger-full-access' ? preset : undefined,
    sandboxMode: parent.ctx.get('sandboxPolicy')?.overrideOf(parent.session),
    approvalPolicy: parent.ctx.get('approval') === undefined ? undefined : 'never',
    execHosts,
  }
}

/**
 * Refuse a delegation whose captured hosts name an execution host when the child's context has no
 * exec-host-policy service, because the child's calls would run on the local machine instead. A caller checks
 * before the child's first append, so a refused child leaves no event of its own.
 * @param childCtx - the child's context, whose realm supplies the exec-host-policy service.
 * @param overrides - the policy captured at delegation.
 * @throws SubagentError `EXEC_HOSTS_UNAVAILABLE` when the captured list or current host names an execution
 *   host and the service is absent.
 */
export function assertExecHostsInheritable(childCtx: Context, overrides: DelegatedPolicyOverrides): void {
  const { execHosts } = overrides
  if (execHosts === undefined || childCtx.get('execHostPolicy') !== undefined) return
  // Without the service every call runs on the local machine, which is what a local-only delegation asks for.
  if (execHosts.host === null && execHosts.hosts.every(host => host.kind === 'local')) return
  throw new SubagentError('the child cannot inherit its parent\'s execution hosts: its tool calls can run only on the local machine', 'EXEC_HOSTS_UNAVAILABLE')
}

/**
 * Append the captured delegation policy onto the child's own log as
 * `source: 'delegation'` events after Session announcement and before Agent registration, so the
 * child's effective policy is reconstructable from its log alone. Appends land
 * after any fork seed, so fresh policy wins stale seed state; later child
 * switches still win over these events.
 *
 * The captured allowed hosts are recorded through the child's exec-host-policy service, which
 * records nothing when the child's log already holds that list. The captured `host` is not recorded
 * here: the caller passes it to `ctx.workingDirectory.set()` with the child's starting directory.
 * @param childCtx - the child's context, whose realm supplies the exec-host-policy service.
 * @param childSession - the child's announced, writable Session.
 * @param overrides - the policy captured at delegation.
 * @throws SubagentError `EXEC_HOSTS_UNAVAILABLE`, before anything is appended, as
 *   {@link assertExecHostsInheritable} refuses the delegation.
 */
export function appendDelegatedPolicyOverrides(
  childCtx: Context,
  childSession: Session,
  overrides: DelegatedPolicyOverrides,
): void {
  assertExecHostsInheritable(childCtx, overrides)
  if (overrides.sandboxMode !== undefined) {
    childSession.append('sandbox/mode', { mode: overrides.sandboxMode, source: 'delegation' })
  }
  if (overrides.approvalPolicy !== undefined) {
    childSession.append('approval/policy', { policy: overrides.approvalPolicy, source: 'delegation' })
  }
  if (overrides.permissionPreset !== undefined) {
    childSession.append('permission/preset', { preset: overrides.permissionPreset })
  }
  if (overrides.execHosts !== undefined) childCtx.get('execHostPolicy')?.setAllowedHosts(childSession, overrides.execHosts.hosts)
}

/** Whether a list holds the machine of one entry, whatever the directory of an execution host. */
function holdsMachine(hosts: readonly DelegatedHost[], host: DelegatedHost): boolean {
  return hosts.some((entry) => {
    if (entry.kind === 'local') return host.kind === 'local'
    return host.kind === 'exec-host' && entry.id === host.id
  })
}
