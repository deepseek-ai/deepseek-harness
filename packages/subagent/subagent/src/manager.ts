/**
 * Owns subagent startup, message admission, cold resume, and execution lifetimes.
 * One child lock orders input acceptance and closure; one activation map owns
 * capacity, runtime ownership, and resource release across all providers.
 *
 * @module @deepseek-ai/dsh-subagent/manager
 */

import { randomUUID } from 'node:crypto'
import { isAbsolute, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type {} from '@deepseek-ai/dsh-session-data'
import type {} from '@deepseek-ai/dsh-working-directory'
import { FiberState, type Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle, AgentOptions, CreateAgentOptions, ModelSelection } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { contentHasImage, createUserMessage, errorChain } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, MessageId, MessageSource } from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { OptionalSessionSeq, Session, SessionId, UserMessage } from '@deepseek-ai/dsh-session'
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import type { SessionObservation, SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import {
  appendDelegatedPolicyOverrides, applyChildComposition, assertExecHostsInheritable, captureDelegatedPolicyOverrides,
  childSessionMeta, resolveChildAgentOptions, resolveChildDepth,
} from './child-agent.ts'
import type { ChildComposition, DelegatedPolicyOverrides } from './child-agent.ts'
import {
  createAgentMessage, createSettlementMessage, withResultDeliveryGuidance,
} from './continuation-messages.ts'
import { installSubagentArchiveAdmission } from './archive-admission.ts'
import { foldSubagentDescriptor, snapshotSubagentDescriptor } from './descriptor.ts'
import type { SubagentDescriptorData } from './descriptor.ts'
import { catalogNames, establishCatalogChild, establishExternalCatalogChild } from './catalog.ts'
import { SubagentError } from './error.ts'
import { requireInitialModel, restorationOptions } from './model-selection.ts'
import type { LifecycleEmitter } from './lifecycle.ts'
import { ROOT_AGENT_NAME, SiblingNameReservations, agentAddress, joinAgentPath, parentAgentPath } from './names.ts'
import type { SiblingNameReservation } from './names.ts'
import type { SubagentCatalogEntry, SubagentIdentityProjection } from './projection-types.ts'
import type { SubagentRunId } from './types.ts'
import type {
  SubagentInterruptAuthority, SubagentCapacity, SubagentProvider,
  SubagentActivationSpec, SubagentActivation, SubagentMemberNames, SubagentStartRequest, SubagentRun,
  SubagentSendMessageOptions, SubagentResult, SubagentRunInfo, ResolvedSubagentStartRequest,
} from './types.ts'
import type { SubagentDelivery } from './control-types.ts'
import { ActivationPool, ChildLock, activationAgent, captureLocalResult, foldLocalResult, observeLocalFailure, requireLocalActivation } from './activation.ts'
import { AssistantOutputFold } from './assistant-output.ts'
import type { Activation, ActivationResource, LocalActivation } from './activation.ts'

/** Inputs shared by model steering and human prompt delivery. */
type ChildDeliveryOptions = {
  readonly delivery: SubagentDelivery
  readonly source: MessageSource
  readonly signal: AbortSignal
  /** Recheck the original model caller at final inbox admission. */
  readonly authorize?: () => void
  /** Record successful inbox admission before another asynchronous operation can intervene. */
  readonly onAccepted?: () => void
}

/** Package-private hooks supplied by the owning service. */
interface SubagentHost {
  /** Read the current descriptor identity through the service-owned projection. */
  identityOf(session: Session): SubagentIdentityProjection | undefined
  /** Read a live Session's direct-child catalog through the service-owned projection. */
  catalogOf(session: Session): readonly SubagentCatalogEntry[]
  /** Publish lifecycle events through the owning service's scoped dispatcher. */
  readonly emitLifecycle: LifecycleEmitter
}

/** Inputs shared by fresh and resumed Activation materialization. */
interface MaterializeBase {
  provider: string
  root: Agent
  ancestors: readonly SessionId[]
  /** Slash-separated names from the root, undefined when any link is unnamed. */
  path: string | undefined
  signal: AbortSignal
  delivery?: 'parent' | 'caller' | undefined
}

/** Creation inputs for a local residency or one external backend execution. */
type MaterializeInputs = MaterializeBase & (
  | {
    kind: 'local'
    childId: SessionId
    /**
     * Creation inputs; absent for a cold resume, which loads the persisted
     * session — including the delegation policy events a fresh creation seeded,
     * so a resume never re-captures the parent's policy.
     */
    create?: {
      /** Live creator used only while establishing the child. */
      parent: Agent
      /** Absolute initial directory for the child. */
      cwd: string
      /** Inclusive parent event captured at admission, or null for a fresh child. */
      forkAt: OptionalSessionSeq
      meta: NonNullable<CreateAgentOptions['meta']>
      /** Policy captured at delegation: the parent's sandbox override plus the approval pin. */
      delegatedPolicies: DelegatedPolicyOverrides
      /** Child-owned composition record appended after the inherited marker. */
      descriptor: SubagentDescriptorData
      /** Complete model choice captured at delegation. */
      initialModel: ModelSelection
    }
    agentOptions: AgentOptions
    composition: ChildComposition
    /** Restore only to record durable state; see {@link Activation.maintenance}. */
    maintenance?: boolean
  }
  | { kind: 'external'; start: (signal: AbortSignal) => Promise<SubagentRun> }
)

/**
 * One admitted materialization and the exact live ancestry observed at its
 * synchronous admission point. Retaining identities lets a scoped teardown
 * keep waiting even if an intermediate Agent leaves the registry meanwhile.
 */
interface Materialization {
  readonly root: Agent
  readonly settled: Promise<void>
  readonly controller: AbortController
}

/** Residency state observed by the natural-settlement watcher. */
type SettlementState = 'closed' | 'retry' | 'wait' | 'ready'

/** Result of the final child-lock settlement decision. */
type SettlementAttempt =
  | Exclude<SettlementState, 'ready'>
  | { readonly done: Promise<void> }

/** Render only the safe outer message from execution or teardown failures. */
function failureMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown teardown failure'
}

/** Own subagent requests and the resources of every live activation. */
export class SubagentManager {
  /** Child session id → its live Activation. Process-local, never durable. */
  private readonly resident = new Map<SessionId, Activation>()
  /** Root identities retain their pool across child settlement without retaining dead roots. */
  private readonly rootPools = new WeakMap<Agent, ActivationPool>()
  /** Materializations admitted before drain, tracked through publication or rollback. */
  private readonly materializations = new Set<Materialization>()
  /** Per-child serializer shared by delivery, release, and disposal. */
  private readonly locks = new ChildLock()
  /** Structural Cordis owner of every Activation handle. */
  private readonly ownerCtx: Context
  /** Exact subagent tree roots whose host teardown has closed admission. */
  private readonly closingRoots = new Set<Agent>()
  /** Sibling names held by creations that have not committed their catalog entry. */
  private readonly names = new SiblingNameReservations()
  private draining = false

  /**
   * Build one manager inside the service's Agent-injected context.
   * @param ctx - context providing Agents, Sessions, and teardown ownership.
   * @param host - descriptor reads and lifecycle publication owned by the service.
   * @param maxActiveSubagents - the current configured child capacity.
   */
  constructor(
    private readonly ctx: Context,
    private readonly host: SubagentHost,
    private readonly maxActiveSubagents: () => number,
  ) {
    // Drain managed instances before Cordis releases their owning scope.
    const scope = ctx.plugin(function activationOwner() {})
    this.ownerCtx = scope.ctx
    // This scope outlives every activation, including one whose child was
    // disposed by another owner and has already released its own listeners.
    // Global, because a child may run under a scope this manager is not in.
    scope.ctx.on('session/event', (session, event) => {
      const activation = this.resident.get(session.id)
      if (activation?.kind === 'local' && activation.handle.agent.session === session) foldLocalResult(activation, event)
    }, { global: true })
    installSubagentArchiveAdmission(ctx, (agent) => {
      const activation = this.resident.get(agent.id)
      return activation !== undefined && activationAgent(activation) === agent ? activation.ancestors : undefined
    }, session => host.identityOf(session), sessionIds => this.disposeStopped(sessionIds))
    ctx.on('agent/disposed', ({ agent }) => {
      this.closingRoots.delete(agent)
      const activation = this.resident.get(agent.id)
      if (activation?.kind === 'local' && activation.handle.agent === agent) {
        void this.close(activation, () => this.finishDisposal(activation, false)).catch((error: unknown) => {
          this.reportTeardownFailure(activation, error)
        })
      }
    })
    ctx.effect(function* (this: SubagentManager) {
      yield scope.dispose
      // A rejected drain skips the disposers yielded before it, which would
      // leave the scope's global listener on the session/event dispatch.
      yield async () => {
        try {
          await this.drain()
        } finally {
          await scope.dispose()
        }
      }
    }.bind(this), 'subagents.manager()')
  }

  /**
   * Interrupt one live continuable child's current turn under the supplied authority.
   * @param targetSessionId - the durable child session id to interrupt.
   * @param authority - a trusted user operation or exact live ancestor Agent.
   */
  interrupt(
    targetSessionId: SessionId,
    authority: SubagentInterruptAuthority,
  ): void {
    if (authority.kind === 'ancestor') {
      const caller = authority.agent
      if (this.ctx.agents.get(caller.id) !== caller) {
        throw new SubagentError(
          `interrupting "${targetSessionId}" requires the exact live ancestor agent`,
          'UNAUTHORIZED',
        )
      }
      if (caller.id === targetSessionId) {
        throw new SubagentError(
          `agent "${caller.id}" cannot interrupt itself`,
          'UNAUTHORIZED',
        )
      }
    }
    const activation = this.resident.get(targetSessionId)
    if (activation === undefined) return
    if (authority.kind === 'ancestor'
      && (this.rootOf(authority.agent) !== activation.root || !activation.ancestors.includes(authority.agent.id))) {
      throw new SubagentError(
        `subagent "${targetSessionId}" is not a live descendant of agent "${authority.agent.id}"`,
        'UNAUTHORIZED',
      )
    }
    // Disposal already stopped the target with a whole-Activation teardown;
    // a second cancel would be a redundant signal on a closing handle.
    if (activation.closing !== undefined) return
    const kind = authority.kind === 'user' ? 'user' : 'parent'
    if (activation.kind === 'local') {
      activation.handle.agent.cancel({ kind }, { keepInbox: true })
    } else {
      activation.controller.abort({ kind })
      // The settlement observer reports teardown failures.
      void this.dispose(activation).catch(() => undefined)
    }
  }

  /**
   * Close admission, await every already-admitted materialization through
   * publication or rollback, then dispose every agent in the subagent tree.
   */
  async drain(): Promise<void> {
    this.draining = true
    for (const pending of this.materializations) pending.controller.abort()
    await Promise.all([...this.materializations].map(materialization => materialization.settled))
    await this.disposeRoots([...this.resident.values()], 'activation(s)')
  }

  /**
   * Join progressing subagent tree work for its root, leaving idle parked inboxes resident.
   * @param root - exact live subagent tree root; ordinary members return false.
   * @returns whether work was joined and the host must recheck root completion.
   */
  async waitForTreeWork(root: Agent): Promise<boolean> {
    if (this.rootOf(root) !== root) return false
    let observed = false
    while (true) {
      const pending = [...this.materializations].filter(item => item.root === root)
      const children = [...this.resident.values()].filter(item => item.root === root)
      observed ||= children.some(item => item.kind === 'local' && item.handle.agent.status !== 'idle')
      await Promise.all(children.flatMap(item => item.kind === 'local' ? [item.handle.agent.whenIdle()] : []))
      const waits: Promise<unknown>[] = pending.map(item => item.settled)
      for (const item of children) {
        if (item.kind === 'external' || item.closing !== undefined) {
          waits.push(item.result.promise.catch(() => undefined))
          continue
        }
        if (item.handle.agent.status !== 'idle') {
          waits.push(item.handle.agent.whenIdle())
          continue
        }
        const inbox = item.handle.agent.inbox
        if (item.failureAt === undefined && (inbox.nextTurn.length > 0 || inbox.nextStep.length > 0)) continue
        waits.push(Promise.race([item.result.promise.catch(() => undefined), item.poke.promise]))
      }
      if (waits.length > 0) {
        observed = true
        await Promise.all(waits)
        continue
      }
      // A descendant can be published while whenIdle follows another child.
      if ([...this.materializations].some(item => item.root === root && !pending.includes(item))
        || [...this.resident.values()].some(item => item.root === root && !children.includes(item))) continue
      return observed
    }
  }

  /**
   * Stop every member of the selected subagent trees; ordinary members do not close a subagent tree.
   * @param parents - exact live subagent tree roots whose instances must stop.
   */
  async drainDescendants(parents: readonly Agent[]): Promise<void> {
    const roots = new Set(parents.filter(root => this.ctx.agents.get(root.id) === root && this.rootOf(root) === root))
    for (const root of roots) this.closingRoots.add(root)
    await this.disposeScoped(item => roots.has(item.root), item => roots.has(item.root))
  }

  /**
   * Dispose the resident activations that are, or descend from, a stopped
   * Session, and abort the materializations under a stopped tree root.
   * Admission stays open, so a stopped Session that remains live can start
   * children again.
   * @param sessionIds - the Sessions `workspace/session-stop` stops.
   * @returns resolution once every selected activation is disposed and every aborted materialization settled.
   * @throws {SubagentError} `ACTIVATION_TEARDOWN_FAILED` after every disposal settles.
   */
  async disposeStopped(sessionIds: readonly SessionId[]): Promise<void> {
    const stopped = new Set(sessionIds)
    await this.disposeScoped(
      item => stopped.has(item.root.id),
      (item, id) => stopped.has(id) || item.ancestors.some(ancestor => stopped.has(ancestor)),
    )
  }

  /** Abort the selected materializations, dispose the selected resident activations, and wait for both. */
  private async disposeScoped(
    materializing: (item: Materialization) => boolean,
    resident: (item: Activation, id: SessionId) => boolean,
  ): Promise<void> {
    const pending = [...this.materializations].filter(materializing)
    for (const item of pending) item.controller.abort()
    const targets = [...this.resident].flatMap(([id, item]) => resident(item, id) ? [item] : [])
    const disposal = this.disposeRoots(targets, 'scoped activation(s)')
    const [disposed] = await Promise.allSettled([disposal, ...pending.map(item => item.settled)])
    if (disposed.status === 'rejected') throw disposed.reason
  }

  /**
   * Start one continuable background child and resolve at initial inbox acceptance.
   * Every earlier failure disposes any created handle and rolls back Activation
   * and its capacity slot without returning either id.
   * @param spec - provider, delegation request, and caller cancellation.
   * @param currentProvider - returns the bound provider for its history declaration;
   *   throws `PROVIDER_CHANGED` once that provider was removed or replaced.
   * @returns the durable child id and accepted initial prompt message id.
   */
  async startLocal(
    spec: SubagentActivationSpec,
    currentProvider: () => SubagentProvider,
  ): Promise<SubagentActivation & { messageId: MessageId }> {
    const parent = spec.parent
    this.assertAdmitting(parent)
    const ancestry = this.ancestryForChild(parent)
    const reservation = this.reserveName(parent, spec.name)
    const path = joinAgentPath(this.pathOf(parent, ancestry.root), reservation.name)
    try {
      return await this.startLocalNamed(spec, currentProvider, ancestry, reservation, path)
    } finally {
      reservation.release()
    }
  }

  /** Inherit the latest parent events except the active step and its entire tool batch. */
  private forkPoint(session: Session): OptionalSessionSeq {
    const { openTurnStartSeq, lastStepBoundary: step } = this.ctx.agents.turnBoundaryOf(session)
    const inStep = openTurnStartSeq !== null && step?.kind === 'start' && step.seq > openTurnStartSeq
    const end = inStep ? step.seq : session.seq
    return end === 0 ? null : SessionSeq(end - 1)
  }

  /** Create one local child under a name reserved before any await. */
  private startLocalNamed(
    spec: SubagentActivationSpec,
    currentProvider: () => SubagentProvider,
    ancestry: Pick<MaterializeBase, 'root' | 'ancestors'>,
    reservation: SiblingNameReservation,
    path: string | undefined,
  ): Promise<SubagentActivation & { messageId: MessageId }> {
    const parent = spec.parent
    return this.trackStartup(ancestry.root, spec.signal, async (signal) => {
      const persistence = spec.delivery === 'caller' ? this.ctx.get('sessionPersistence') : this.requirePersistence()
      const childId = spec.childId ?? brandString<SessionId>(randomUUID())
      this.assertChildIdAvailable(childId)
      const childDepth = resolveChildDepth(parent, spec.maxDepth)
      const agentOptions = resolveChildAgentOptions(parent, spec.agentOptions, childDepth)
      const initialModel = requireInitialModel(agentOptions)
      const descriptor = snapshotSubagentDescriptor({
        mode: 'continuable',
        provider: spec.provider,
        label: spec.label,
      })
      // Capture before the first await: a later parent switch belongs to the
      // parent's future, not to this child.
      const delegatedPolicies = captureDelegatedPolicyOverrides(parent)
      const forkAt = currentProvider().inheritsParentContext ? this.forkPoint(parent.session) : null

      if (spec.agentOptions?.provider !== undefined || spec.agentOptions?.model !== undefined
        || spec.agentOptions?.reasoningEffort !== undefined) {
        await this.validateModelSelection(parent.ctx, initialModel, signal)
      }
      const cwd = await this.resolveDirectory(spec, signal)
      // `cwd` names a local directory, and a child that starts on its parent's execution host starts where its parent is.
      const host = delegatedPolicies.execHosts?.host
      if (spec.cwd !== undefined && host !== undefined && host !== null) {
        const directory = this.ctx.workingDirectory.get(parent.session)
        if (resolve(cwd) !== resolve(directory)) {
          throw new SubagentError(
            `the child cannot start in ${JSON.stringify(cwd)}: a child that starts on its parent's execution host starts only in its parent's directory ${JSON.stringify(directory)}`,
            'EXEC_HOST_CWD_UNSUPPORTED',
          )
        }
      }
      currentProvider()
      signal.throwIfAborted()
      this.assertAdmitting(parent)

      let established!: Activation
      const messageId = await this.locks.run(childId, async () => {
        signal.throwIfAborted()
        this.assertAdmitting(parent)
        this.assertChildIdAvailable(childId)
        if (spec.childId !== undefined) {
          const persisted = await persistence?.stat(childId, { signal: signal })
          signal.throwIfAborted()
          this.assertAdmitting(parent)
          this.assertChildIdAvailable(childId)
          if (persisted !== undefined) {
            throw new SubagentError(`subagent "${childId}" already exists`, 'DUPLICATE_CHILD')
          }
        }
        const activation = await this.materialize({
          kind: 'local',
          childId,
          provider: spec.provider,
          ...ancestry,
          path,
          create: {
            parent,
            cwd,
            forkAt,
            meta: childSessionMeta(parent, childDepth, spec.agentPreset),
            delegatedPolicies,
            descriptor,
            initialModel,
          },
          agentOptions,
          composition: { agentPreset: spec.agentPreset },
          signal,
          delivery: spec.delivery,
        })
        established = activation
        const child = requireLocalActivation(activation).handle.agent
        const childHeader = child.session.header
        const task = createAgentMessage(parent, agentAddress(this.pathOf(parent, ancestry.root), parent.id), spec.prompt)
        return await this.submitMaterialized(
          activation,
          spec.delivery !== 'caller'
            ? withResultDeliveryGuidance([...task.content])
            : [...task.content],
          { source: task.source, signal, delivery: 'queue', authorize: () => { this.assertAdmitting(parent) } },
          ancestry.root,
          () => {
            this.assertAdmitting(parent)
            establishCatalogChild(parent.session, childHeader, descriptor, reservation.name)
          },
        )
      })
      return { ...this.receipt(established), childId, messageId }
    })
  }

  /**
   * Start an external backend under activation ownership.
   * @param spec - task, provider, cancellation, and delivery policy.
   * @param start - execution bound to the checked provider.
   * @returns the accepted activation and its result/disposal capabilities.
   */
  async startExternal(
    spec: SubagentActivationSpec,
    start: (request: ResolvedSubagentStartRequest) => Promise<SubagentRun>,
  ): Promise<SubagentActivation> {
    const { delivery, name: requestedName, parent } = spec
    this.assertAdmitting(parent)
    const ancestry = this.ancestryForChild(parent)
    if (delivery === 'caller' && requestedName !== undefined) {
      throw new SubagentError('agent names require a cataloged child; caller-delivered external runs are not cataloged', 'UNSUPPORTED_CAPABILITY')
    }
    // Only parent-delivered external runs enter the catalog, so only they hold a name.
    const reservation = delivery === 'parent' ? this.reserveName(parent, requestedName) : undefined
    const path = joinAgentPath(this.pathOf(parent, ancestry.root), reservation?.name)
    try {
      return await this.startExternalNamed(spec, start, ancestry, reservation, path)
    } finally {
      reservation?.release()
    }
  }

  /** Start one external execution, cataloging parent-delivered runs under their reserved name. */
  private startExternalNamed(
    spec: SubagentActivationSpec,
    start: (request: ResolvedSubagentStartRequest) => Promise<SubagentRun>,
    ancestry: Pick<MaterializeBase, 'root' | 'ancestors'>,
    reservation: SiblingNameReservation | undefined,
    path: string | undefined,
  ): Promise<SubagentActivation> {
    const { provider, delivery, childId: _childId, name: _name, ...request } = spec
    const parent = request.parent
    return this.trackStartup(ancestry.root, spec.signal, async (signal) => {
      let activation: Activation | undefined
      try {
        const cwd = await this.resolveDirectory(spec, signal)
        activation = await this.materialize({
          kind: 'external',
          provider,
          ...ancestry,
          path,
          signal,
          delivery,
          start: signal => start({
            ...request, cwd, signal,
          }),
        })
        this.assertAdmitting(parent)
        signal.throwIfAborted()
        if (reservation !== undefined) {
          establishExternalCatalogChild(parent.session, activation.childId, spec.label, reservation.name)
        }
        this.accept(activation)
        return this.receipt(activation)
      } catch (error: unknown) {
        if (activation !== undefined) {
          try {
            await this.dispose(activation)
          } catch (cleanupError: unknown) {
            this.ctx.logger.warn(`subagent "${activation.childId}" admission rollback failed: ${failureMessage(cleanupError)}`)
          }
        }
        throw error
      }
    })
  }

  /** Capture the explicit or inherited directory while the parent still owns startup. */
  private async resolveDirectory(request: Pick<SubagentStartRequest, 'parent' | 'cwd'>, signal: AbortSignal): Promise<string> {
    const cwd = request.cwd !== undefined && isAbsolute(request.cwd)
      ? request.cwd
      : resolve(await this.ctx.workingDirectory.ensure(request.parent, signal), request.cwd ?? '.')
    signal.throwIfAborted()
    return cwd
  }

  /**
   * Resolve the live subagent tree root from runtime ownership, independent of creator residency.
   * @param caller - exact live Agent selecting the subagent tree.
   * @returns the live subagent tree root.
   * @throws when the caller has no active runtime owner.
   */
  rootOf(caller: Agent): Agent {
    if (this.ctx.agents.get(caller.id) !== caller) {
      throw new SubagentError('subagent tree access requires the exact live caller', 'UNAUTHORIZED')
    }
    const identity = this.host.identityOf(caller.session)
    const delegated = caller.session.header.origin === 'subagent' || identity != null && caller.session.isOwnSeq(identity.seq)
    const activation = this.resident.get(caller.id)
    if (activation !== undefined && activationAgent(activation) === caller
      && this.ctx.agents.get(activation.root.id) === activation.root) return activation.root
    if (delegated || activation !== undefined) {
      throw new SubagentError('agent has no active runtime owner', 'UNAUTHORIZED')
    }
    return caller
  }

  /** Capture creation ancestry separately from the root that owns the new instance. */
  private ancestryForChild(creator: Agent): Pick<MaterializeBase, 'root' | 'ancestors'> {
    const root = this.rootOf(creator)
    const ancestors = this.resident.get(creator.id)?.ancestors ?? []
    return { root, ancestors: [...ancestors, creator.id] }
  }

  /** Claim a sibling name against the creator's committed catalog and in-flight siblings. */
  private reserveName(parent: Agent, requested: string | undefined): SiblingNameReservation {
    return this.names.reserve(parent, catalogNames(this.host.catalogOf(parent.session)), requested)
  }

  /** Path of an exact live tree member: `''` for the root, undefined for unnamed history. */
  private pathOf(member: Agent, root: Agent): string | undefined {
    return member === root ? '' : this.resident.get(member.id)?.path
  }

  /**
   * Report the model-facing names of a live member and its direct creator.
   * @param agent - exact live root or resident tree member.
   * @returns `lead` for the root, otherwise the member's and creator's names or Session ids.
   * @throws when the caller has no active runtime owner.
   */
  namesOf(agent: Agent): SubagentMemberNames {
    const root = this.rootOf(agent)
    if (root === agent) return { self: ROOT_AGENT_NAME }
    // rootOf returns another root only for the caller's own resident Activation.
    const activation = this.resident.get(agent.id) as Activation
    const parentId = activation.ancestors.at(-1) as SessionId
    const parentPath = activation.path === undefined
      ? parentId === root.id ? '' : this.resident.get(parentId)?.path
      : parentAgentPath(activation.path)
    return { self: agentAddress(activation.path, agent.id), parent: agentAddress(parentPath, parentId) }
  }

  /**
   * Deliver to another agent in the subagent tree, restoring only the target when absent.
   * @param sender - exact live root or resident continuable Agent.
   * @param targetId - another member's durable Session id.
   * @param content - model-authored message blocks.
   * @param options - cancellation before inbox acceptance.
   * @returns the accepted inbox message id.
   */
  async sendMessage(sender: Agent, targetId: SessionId, content: ContentBlock[], options: SubagentSendMessageOptions): Promise<MessageId> {
    options.signal.throwIfAborted()
    const root = this.rootOf(sender)
    if (sender.id === targetId) throw new SubagentError('send_message requires another agent in the subagent tree', 'UNAUTHORIZED')
    this.assertAdmitting(sender)
    const message = createAgentMessage(sender, agentAddress(this.pathOf(sender, root), sender.id), content)
    const activation = this.resident.get(sender.id)
    return this.deliverToMember(root, targetId, [...message.content], {
      signal: options.signal, delivery: 'steer', source: message.source,
      authorize: () => { this.assertAdmitting(sender) },
      onAccepted: () => {
        if (activation?.kind === 'local' && activation.ancestors.at(-1) === targetId) {
          activation.omitClosingText = true
        }
      },
    })
  }

  /** Resolve the live owner through verified creation edges without activating ancestors. */
  private async resolveCreationAncestry(
    source: SessionObservation, signal: AbortSignal, root?: Agent,
  ): Promise<Pick<MaterializeBase, 'root' | 'ancestors' | 'path'>> {
    const ancestors: SessionId[] = []
    const names: (string | undefined)[] = []
    const seen = new Set<SessionId>([source.header.id])
    let { header, projections, inheritedEventCount } = source
    const pathFromRoot = (): string | undefined => names.reduce<string | undefined>(joinAgentPath, '')
    while (true) {
      signal.throwIfAborted()
      const parentId = header.parentSession
      const identity = projections?.values.subagent
      if (parentId === undefined || identity == null || identity.seq < inheritedEventCount) break
      if (seen.has(parentId)) throw new SubagentError('cyclic subagent creation ancestry', 'UNAUTHORIZED')
      seen.add(parentId)
      using parent = await this.observeContinuation(parentId, signal)
      const entry = parent.projections?.values.subagentCatalog?.find(entry => entry.id === header.id)
      if (entry === undefined) {
        throw new SubagentError('subagent is absent from its creator catalog', 'UNAUTHORIZED')
      }
      ancestors.unshift(parentId)
      names.unshift('name' in entry ? entry.name : undefined)
      if (parentId === root?.id) return { root, ancestors, path: pathFromRoot() }
      ;({ header, projections, inheritedEventCount } = parent)
    }
    if (root === undefined && ancestors.length > 0 && header.origin !== 'subagent') {
      const owner = this.ctx.agents.get(header.id)
      if (owner === undefined || this.rootOf(owner) !== owner) {
        throw new SubagentError('subagent tree root is not live', 'CONTINUATION_UNAVAILABLE')
      }
      return { root: owner, ancestors, path: pathFromRoot() }
    }
    throw new SubagentError(`agent "${source.header.id}" is not a member of this subagent tree`, 'UNAUTHORIZED')
  }

  /**
   * Deliver one host-authored prompt through the target's live subagent tree root.
   * Remote callers must be authorized for the target Session before invoking this operation.
   * @param childId - durable continuable subagent session id.
   * @param content - model-visible prompt blocks.
   * @param options - inbox destination, durable attribution, and cancellation before acceptance.
   * @returns the accepted durable message id.
   */
  async deliverPrompt(
    childId: SessionId,
    content: ContentBlock[],
    options: Pick<ChildDeliveryOptions, 'delivery' | 'source' | 'signal'>,
  ): Promise<MessageId> {
    options.signal.throwIfAborted()
    let root = this.resident.get(childId)?.root
    if (root === undefined) {
      using source = await this.observeContinuation(childId, options.signal)
      ;({ root } = await this.resolveCreationAncestry(source, options.signal))
    }
    return this.deliverToMember(root, childId, content, options)
  }

  /**
   * Record a child's next selection without running it or changing user defaults.
   * A cold child is restored for maintenance only: it holds no capacity slot,
   * publishes no lifecycle events, admits no input, and closes before return.
   * @param childId - durable continuable child Session id.
   * @param selection - complete selection; omitted effort follows adapter defaults.
   * @param authority - trusted user operation or exact live creation ancestor.
   * @param signal - cancellation before selection is recorded.
   * @returns the recorded selection after its durability barrier completes.
   */
  async selectModel(
    childId: SessionId,
    selection: Readonly<ModelSelection>,
    authority: SubagentInterruptAuthority,
    signal: AbortSignal,
  ): Promise<ModelSelection> {
    signal.throwIfAborted()
    const selected = { ...selection }
    const ancestry = this.resident.get(childId)
    let root: Agent
    let ancestors: readonly SessionId[]
    if (ancestry !== undefined) {
      ;({ root, ancestors } = ancestry)
    } else {
      using source = await this.observeContinuation(childId, signal)
      ;({ root, ancestors } = await this.resolveCreationAncestry(source, signal))
    }
    this.authorizeSelection(childId, root, ancestors, authority)
    return this.trackStartup(root, signal, async (signal) => {
      while (true) {
        const result = await this.locks.run(childId, async () => {
          signal.throwIfAborted()
          this.authorizeSelection(childId, root, ancestors, authority)
          const activation = this.resident.get(childId)
          if (activation === undefined) {
            await this.validateModelSelection(this.ctx, selected, signal)
            const restored = await this.restoreTarget(root, childId, signal, selected)
            await this.selectWhileMaintained(restored, selected, root, authority)
            return { selected }
          }
          if (activation.root !== root) throw new SubagentError('target belongs to another subagent tree', 'UNAUTHORIZED')
          const { handle } = requireLocalActivation(activation)
          await this.validateModelSelection(this.ctx, selected, signal)
          signal.throwIfAborted()
          this.authorizeSelection(childId, root, activation.ancestors, authority)
          if (activation.closing !== undefined) return { closing: activation.closing }
          await this.recordSelection(handle.agent, selected)
          return { selected }
        })
        if ('selected' in result) return result.selected
        await Promise.allSettled([result.closing])
      }
    })
  }

  /** Recheck exact caller identities after asynchronous validation and storage work. */
  private authorizeSelection(
    childId: SessionId, root: Agent, ancestors: readonly SessionId[], authority: SubagentInterruptAuthority,
  ): void {
    this.assertAdmitting(root)
    if (authority.kind === 'user') return
    const caller = authority.agent
    if (caller.id === childId || this.rootOf(caller) !== root || !ancestors.includes(caller.id)) {
      throw new SubagentError(`subagent "${childId}" is not a descendant of the selecting agent`, 'UNAUTHORIZED')
    }
    this.assertAdmitting(caller)
  }

  /** Validate a choice without persisting adapter-defaulted controls; LLM failures keep their class and code. */
  private async validateModelSelection(ctx: Context, selection: ModelSelection, signal: AbortSignal): Promise<void> {
    const llm = ctx.get('llm')
    if (llm === undefined) {
      throw new SubagentError('cannot validate the selected subagent model because the LLM service is unavailable', 'MODEL_UNAVAILABLE')
    }
    try {
      await llm.resolveCallConfig(selection, signal)
    } catch (error: unknown) {
      signal.throwIfAborted()
      throw error
    }
  }

  /**
   * Record a choice through a maintenance restoration and begin its release
   * from the idle phase it owns. Input that reaches the Agent meanwhile cannot
   * start a turn, and the release cancels it. A restored Agent that an
   * `agent/created` listener already woke rejects the choice with
   * `CONTINUATION_UNAVAILABLE`, and the release cancels the started turn.
   */
  private async selectWhileMaintained(
    activation: Activation, selection: ModelSelection, root: Agent, authority: SubagentInterruptAuthority,
  ): Promise<void> {
    let closed: Promise<void> | undefined
    const close = (): Promise<void> => closed ??= this.close(activation, () => this.finishDisposal(activation, false))
    try {
      const { agent } = requireLocalActivation(activation).handle
      let maintained: Promise<void>
      try {
        maintained = agent.runMaintenance(async () => {
          try {
            this.authorizeSelection(activation.childId, root, activation.ancestors, authority)
            await this.recordSelection(agent, selection)
          } finally {
            // Begin release while this task owns the idle phase; the outer finally observes its outcome.
            void close().catch(() => undefined)
          }
        })
      } catch (error: unknown) {
        // Restoration ends its own maintenance first, so a wake requested during `agent/created` starts a turn.
        throw new SubagentError(
          `subagent "${activation.childId}" received input while restored for model selection; continue it before changing its model`,
          'CONTINUATION_UNAVAILABLE',
          { cause: error },
        )
      }
      await maintained
    } finally {
      try {
        await close()
      } catch (error: unknown) {
        // The selection outcome is already settled; release failure is reported separately.
        this.reportTeardownFailure(activation, error)
      }
    }
  }

  /** Append a choice through the child's live Session and confirm it in the durable log. */
  private async recordSelection(agent: Agent, selection: ModelSelection): Promise<void> {
    const persistence = this.requirePersistence()
    const session = agent.session
    const before = session.seq
    try {
      agent.model.select(selection)
      const appended = session.seq > before
      const recordedSeq = appended ? before : session.seq - 1
      if (!await agent.ctx.sessions.flush(session)) {
        throw new Error('no Session durability listener participated')
      }
      await using stored = await persistence.open(agent.id, 'read')
      const { events } = await stored.read(recordedSeq, 1)
      const event = events[0]
      if (!isDeepStrictEqual(stored.header, session.header) || event?.seq !== recordedSeq
        || (appended && (event.type !== 'model/selection' || !isDeepStrictEqual(event.data, selection)))) {
        throw new Error('the recorded selection is not present in the durable child log')
      }
    } catch (error: unknown) {
      throw this.selectionPersistenceFailure(agent.id, error)
    }
  }

  /** Preserve an uncertain durable outcome instead of reporting that no change occurred. */
  private selectionPersistenceFailure(childId: SessionId, error: unknown): SubagentError {
    return new SubagentError(
      `model selection for subagent "${childId}" may have changed, but persistence could not be confirmed; reload its state before retrying`,
      'PERSISTENCE_UNCONFIRMED',
      { cause: error },
    )
  }

  /** Admit local input synchronously before any teardown can begin. */
  private deliver(activation: Activation, message: UserMessage, delivery: SubagentDelivery): void {
    if (activation.closing !== undefined || activation.maintenance) {
      throw new SubagentError(
        'subagent activation is being disposed; the message was not accepted',
        'ACTIVATION_CLOSING',
      )
    }
    const local = requireLocalActivation(activation)
    if (delivery === 'steer') local.handle.agent.steer(message)
    else local.handle.agent.followup(message)
  }

  /**
   * Reject one child identity already owned by a live Agent or Session.
   * @param childId - proposed durable child session id.
   */
  private assertChildIdAvailable(childId: SessionId): void {
    if (this.resident.has(childId) || this.ctx.agents.get(childId) !== undefined || this.ctx.get('sessions')?.get(childId) !== undefined) {
      throw new SubagentError(`subagent "${childId}" already exists`, 'DUPLICATE_CHILD')
    }
  }

  /**
   * Apply activation admission to a resident parent before delivering input.
   * @param parent - exact live Agent receiving the message.
   * @param message - durable user message to deliver.
   * @param delivery - receiving inbox destination.
   */
  private sendWaking(parent: Agent, message: UserMessage, delivery: SubagentDelivery): void {
    const parentActivation = this.resident.get(parent.id)
    if (parentActivation !== undefined && activationAgent(parentActivation) === parent) {
      try {
        this.deliver(parentActivation, message, delivery)
      } finally {
        this.wake(parentActivation)
      }
      return
    }
    if (delivery === 'steer') parent.steer(message)
    else parent.followup(message)
  }

  /**
   * Reject new work from closing members or subagent trees.
   * @param agent - exact live caller whose instance and subagent tree must admit work.
   */
  private assertAdmitting(agent: Agent): void {
    const closing = this.closingTeardownFor(agent)
    if (closing === undefined) {
      if (this.resident.get(agent.id)?.closing !== undefined) {
        throw new SubagentError(`subagent "${agent.id}" is closing`, 'ACTIVATION_CLOSING')
      }
      return
    }
    throw new SubagentError(
      closing === 'manager'
        ? 'subagents are draining; the operation was not admitted'
        : `subagent tree "${closing.id}" is draining; the operation was not admitted`,
      'DRAINING',
    )
  }

  /**
   * Create or resume one child Agent and publish its Activation.
   * @param inputs - reconstruction and admission inputs for the residency epoch.
   * @returns the published process-local Activation.
   */
  private materialize(inputs: MaterializeInputs): Promise<Activation> {
    this.assertAdmitting(inputs.root)
    inputs.signal.throwIfAborted()
    // Maintenance runs no work, so it does not compete for execution capacity.
    const releaseSlot = inputs.kind === 'local' && inputs.maintenance === true
      ? () => {}
      : this.rootPool(inputs.root).reserve(this.maxActiveSubagents())
    return this.materializeTracked(inputs, releaseSlot).catch((error: unknown) => {
      releaseSlot()
      throw error
    })
  }

  /** Keep subagent tree shutdown and host waits joined to preparation, publication, and rollback. */
  private trackStartup<T>(root: Agent, signal: AbortSignal, start: (signal: AbortSignal) => Promise<T>): Promise<T> {
    this.assertAdmitting(root)
    signal.throwIfAborted()
    const settled = Promise.withResolvers<void>()
    const controller = new AbortController()
    const materialization: Materialization = { root, settled: settled.promise, controller }
    this.materializations.add(materialization)
    return start(AbortSignal.any([signal, controller.signal])).catch((error: unknown) => {
      if (error instanceof Error && error.name === 'AbortError') this.assertAdmitting(root)
      throw error
    }).finally(() => {
      this.materializations.delete(materialization)
      settled.resolve()
    })
  }

  /**
   * Stop and release one Activation through its memoized close transaction.
   * @param activation - exact residency epoch to close.
   * @returns the shared close transaction.
   */
  private dispose(activation: Activation): Promise<void> {
    return this.close(activation, () => this.finishDisposal(activation, true))
  }

  /** Close admission synchronously and share one release, including startup rollback. */
  private close(activation: Activation, release: () => Promise<void>): Promise<void> {
    if (activation.closing !== undefined) return activation.closing
    const completion = Promise.withResolvers<void>()
    activation.closing = completion.promise
    void release().then(completion.resolve, completion.reject)
    return completion.promise
  }

  /** Dispose independent roots and report every branch failure after all settle. */
  private async disposeRoots(
    roots: readonly Activation[],
    failureSubject: 'activation(s)' | 'scoped activation(s)',
  ): Promise<void> {
    const failures = await Promise.all(roots.map(async (activation) => {
      try {
        await this.dispose(activation)
        return undefined
      } catch (error: unknown) {
        return error
      }
    }))
    const reasons = failures.filter(failure => failure !== undefined)
    if (reasons.length > 0) {
      throw new SubagentError(
        `subagent teardown failed for ${reasons.length} ${failureSubject}: `
        + reasons.map(reason => failureMessage(reason)).join('; '),
        'ACTIVATION_TEARDOWN_FAILED',
      )
    }
  }

  /** Return the subagent tree teardown that closed admission for this exact Agent. */
  private closingTeardownFor(agent: Agent): Agent | 'manager' | undefined {
    if (this.draining) return 'manager'
    const root = this.rootOf(agent)
    return this.closingRoots.has(root) ? root : undefined
  }

  /**
   * Observe the shared capacity of a live tree member.
   * @param caller - exact live root or resident child selecting the tree.
   * @returns occupied slots and the current configured limit, without reserving capacity.
   */
  capacityOf(caller: Agent): SubagentCapacity {
    return {
      running: this.rootPools.get(this.rootOf(caller))?.size ?? 0,
      limit: this.maxActiveSubagents(),
    }
  }

  /** Share one capacity pool across every instance in a subagent tree. */
  private rootPool(parent: Agent): ActivationPool {
    let pool = this.rootPools.get(parent)
    if (pool === undefined) {
      pool = new ActivationPool()
      this.rootPools.set(parent, pool)
    }
    return pool
  }

  /** Perform one tracked materialization through publication or rollback. */
  private async materializeTracked(
    inputs: MaterializeInputs,
    releaseSlot: () => void,
  ): Promise<Activation> {
    const { provider, root } = inputs
    inputs.signal.throwIfAborted()
    let resource: ActivationResource
    if (inputs.kind === 'external') {
      const controller = new AbortController()
      const cancelStartup = (): void => { controller.abort(inputs.signal.reason) }
      inputs.signal.addEventListener('abort', cancelStartup, { once: true })
      try {
        const run = await inputs.start(controller.signal)
        resource = { kind: 'external', run, controller }
        void run.result.catch(() => undefined)
        try { this.assertChildIdAvailable(run.id) } catch (error: unknown) {
          await run.dispose()
          throw error
        }
      } finally {
        inputs.signal.removeEventListener('abort', cancelStartup)
      }
    } else {
      const { create, childId } = inputs
      const setup = async (childCtx: Context, child: Agent): Promise<void> => {
        // Only fresh creation appends the descriptor and delegated policy after
        // the inherited marker; a cold resume replays those persisted events.
        if (inputs.composition.agentPreset !== undefined) {
          await applyChildComposition(childCtx, create?.parent, inputs.composition)
        }
        if (create !== undefined) {
          assertExecHostsInheritable(childCtx, create.delegatedPolicies)
          // The parent alone consumes input that was still queued at the cut.
          if (create.forkAt !== null) child.inbox.clear()
          if (inputs.composition.agentPreset !== undefined) {
            child.session.append('agent-preset/selected', { agentPreset: inputs.composition.agentPreset })
          }
          child.session.append('subagent/descriptor', create.descriptor)
          child.session.append('model/selection', create.initialModel)
          appendDelegatedPolicyOverrides(childCtx, child.session, create.delegatedPolicies)
          const workingDirectory = childCtx.get('workingDirectory')
          if (workingDirectory === undefined) {
            throw new SubagentError('local subagents require the working-directory service', 'WORKING_DIRECTORY_UNAVAILABLE')
          }
          await workingDirectory.set(child, create.cwd, inputs.signal, create.delegatedPolicies.execHosts?.host)
        }
        if (inputs.composition.agentPreset === undefined) await applyChildComposition(childCtx, create?.parent, inputs.composition)
      }
      const agents = this.ownerCtx.agents
      const options = { agentOptions: inputs.agentOptions, signal: inputs.signal, setup }
      let handle: AgentHandle
      if (create === undefined) {
        handle = await agents.resume({ ...options, resumeSessionId: childId })
      } else if (create.forkAt === null) {
        handle = await agents.create({ ...options, sessionId: childId, meta: create.meta })
      } else {
        const data = await create.parent.session.readonlyView().fork(childId, {
          at: create.forkAt,
          meta: create.meta,
          signal: inputs.signal,
        })
        handle = await agents.createFromData(data, options)
      }

      resource = {
        kind: 'local',
        handle,
        output: new AssistantOutputFold(),
        work: undefined,
        outputFailure: undefined,
        workFailure: undefined,
        failureAt: undefined,
        poke: Promise.withResolvers<void>(),
        omitClosingText: false,
      }
    }
    const childId = resource.kind === 'local' ? resource.handle.agent.id : resource.run.id
    const activation: Activation = {
      releaseSlot,
      childId,
      runId: brandString<SubagentRunId>(randomUUID()),
      provider,
      ...resource,
      root,
      ancestors: inputs.ancestors,
      path: inputs.path,
      delivery: inputs.delivery ?? 'parent',
      result: Promise.withResolvers<SubagentResult>(),
      closing: undefined,
      accepted: false,
      maintenance: inputs.kind === 'local' && inputs.maintenance === true,
    }
    void activation.result.promise.catch(() => undefined)
    this.resident.set(childId, activation)
    try {
      this.assertAdmitting(root)
      inputs.signal.throwIfAborted()
      const wakeSettlement = (): void => { this.wake(activation) }
      if (activation.kind === 'local') {
        observeLocalFailure(activation, wakeSettlement)
        activation.handle.agent.ctx.on('agent/inbox/inserted', wakeSettlement)
        activation.handle.agent.ctx.on('agent/inbox/claimed', () => {
          // Claimed input means the closing text may report work the child's
          // last message to its parent did not.
          activation.omitClosingText = false
          wakeSettlement()
        })
        activation.handle.agent.ctx.on('agent/inbox/discarded', wakeSettlement)
        // A tool call logged after the message also voids it; logged calls
        // cannot be skipped by tool policy. `send_message` is not concurrency
        // safe, so a later call in its step is logged after it executes.
        activation.handle.agent.ctx.on('session/event', (_session, event) => {
          if (event.type === 'tool/call') activation.omitClosingText = false
        })
      }
      // Listeners may read the resident Agent or drain it immediately. Publish
      // after residency and inbox listeners, as the last rollback-protected step.
      if (!activation.maintenance) this.host.emitLifecycle('subagent/start', this.runInfo(activation), root)
    } catch (error: unknown) {
      /* v8 ignore next -- rollback failure must not mask the admission failure
       * that prevented this operation from returning an accepted message id. */
      await this.rollbackUnpublished(activation, error).catch(() => undefined)
      throw error
    }
    return activation
  }

  /** Identity shared by one residency epoch's start/end pair, including cold resumes. */
  private runInfo(activation: Activation): SubagentRunInfo {
    return {
      runId: activation.runId,
      provider: activation.provider,
      parentSessionId: activation.ancestors.at(-1) as SessionId,
      id: activation.childId,
      local: activation.kind === 'local',
    }
  }

  /** Record acceptance and begin settlement observation before returning the receipt. */
  private accept(activation: Activation): void {
    activation.accepted = true
    if (activation.kind === 'local') {
      this.watchLocalSettlement(activation)
    } else {
      const finish = (): Promise<void> => this.close(activation, () => this.finishDisposal(activation, false))
      void activation.run.result.then(finish, finish).catch((error: unknown) => { this.reportTeardownFailure(activation, error) })
    }
  }

  /** Release an Activation whose start edge was not published. */
  private rollbackUnpublished(activation: Activation, error: unknown): Promise<void> {
    return this.close(activation, async () => {
      try {
        await (activation.kind === 'local' ? activation.handle.dispose() : activation.run.dispose())
      } finally {
        this.resident.delete(activation.childId)
        activation.releaseSlot()
        activation.result.reject(error)
      }
    })
  }

  /** Let a settlement watcher re-check residency after relevant state changes. */
  private wake(activation: Activation): void {
    if (activation.kind === 'external') return
    activation.poke.resolve()
    activation.poke = Promise.withResolvers<void>()
  }

  /** Follow one Activation to natural settlement. */
  private watchLocalSettlement(activation: LocalActivation): void {
    void (async () => {
      while (true) {
        const idleObservation = activation.poke
        await activation.handle.agent.whenIdle()
        if (activation.closing !== undefined) return
        const readiness = await this.locks.run(activation.childId, () => Promise.resolve(
          this.settlementState(activation, idleObservation),
        ))
        if (readiness === 'closed') return
        if (readiness === 'retry') continue
        if (readiness === 'wait') {
          await idleObservation.promise
          continue
        }

        const finalSeq = activation.handle.agent.session.seq
        await this.flushFinalState(activation)
        const attempt = await this.locks.run<SettlementAttempt>(activation.childId, () => {
          const state = this.settlementState(activation, idleObservation)
          if (state !== 'ready') return Promise.resolve(state)
          if (activation.handle.agent.session.seq !== finalSeq) {
            return Promise.resolve('retry')
          }
          let done!: Promise<void>
          try {
            void activation.handle.agent.runMaintenance(() => {
              done = this.close(activation, () => this.finishDisposal(activation, false))
              return Promise.resolve()
            })
          } catch (_error: unknown) {
            // Another activity already owns the Agent's idle phase.
            return Promise.resolve('retry')
          }
          return Promise.resolve({ done })
        })

        if (typeof attempt === 'string') {
          if (attempt === 'closed') return
          continue
        }
        try {
          await attempt.done
        } catch (error: unknown) {
          this.reportTeardownFailure(activation, error)
        }
        return
      }
    })()
  }

  /** Report disposal failure once after the natural settlement observer finishes. */
  private reportTeardownFailure(activation: Activation, error: unknown): void {
    this.ctx.logger.warn(`subagent "${activation.childId}" activation teardown failed: ${failureMessage(error)}`)
  }

  /** Check pending input before closing admission. */
  private settlementState(
    activation: LocalActivation,
    observation: PromiseWithResolvers<void>,
  ): SettlementState {
    if (activation.closing !== undefined) return 'closed'
    if (activation.poke !== observation) return 'retry'
    const inbox = activation.handle.agent.inbox
    if (activation.failureAt === undefined && (inbox.nextTurn.length > 0 || inbox.nextStep.length > 0)) return 'wait'
    return 'ready'
  }

  /** Stop and release one instance without affecting its creation descendants. */
  private async finishDisposal(activation: Activation, stop: boolean): Promise<void> {
    this.wake(activation)
    const { childId } = activation
    const failures: SubagentError[] = []
    let result: SubagentResult = { output: [], stopReason: 'error' }
    let resultFailure: { error: unknown } | undefined
    let externalDisposal: Promise<void> | undefined
    const child = activationAgent(activation)
    const detail = (error: unknown): string => child === undefined
      ? failureMessage(error)
      : errorChain(error)
    try {
      if (activation.kind === 'external') {
        if (stop) {
          activation.controller.abort({ kind: 'parent' })
          // Some backends settle their result only when disposal begins.
          externalDisposal = Promise.resolve().then(() => activation.run.dispose())
          void externalDisposal.catch(() => undefined)
        }
        result = await activation.run.result
      } else {
        if (stop) {
          activation.handle.agent.cancel({ kind: 'parent' })
          const idle = activation.handle.agent.whenIdle()
          await idle
          await this.flushFinalState(activation)
        }
        result = captureLocalResult(activation)
      }
    } catch (error: unknown) {
      resultFailure = { error }
      failures.push(new SubagentError(
        `subagent "${childId}" activation teardown failed: ${detail(error)}`,
        'ACTIVATION_TEARDOWN_FAILED',
        { cause: error },
      ))
    }
    try {
      if (activation.kind === 'local') await activation.handle.dispose()
      else await (externalDisposal ?? activation.run.dispose())
    } catch (error: unknown) {
      failures.push(new SubagentError(
        `subagent "${childId}" activation handle disposal failed: ${detail(error)}`,
        'ACTIVATION_TEARDOWN_FAILED',
        { cause: error },
      ))
    }

    let failure: SubagentError | undefined
    if (failures.length === 1) {
      failure = failures[0]
    } else if (failures.length > 1) {
      failure = new SubagentError(
        `subagent "${childId}" activation teardown failed at ${failures.length} boundaries: `
        + failures.map(item => detail(item)).join('; '),
        'ACTIVATION_TEARDOWN_FAILED',
        { cause: new AggregateError(failures) },
      )
    }
    if (failure !== undefined && result.stopReason === 'completed' && child !== undefined
      && (child.inbox.nextStep.length > 0 || child.inbox.nextTurn.length > 0)) {
      result = { ...result, stopReason: 'error' }
    }
    this.resident.delete(childId)
    activation.releaseSlot()
    const terminal: SubagentResult = failure === undefined ? result : { output: [], stopReason: 'error' }
    this.notifySettlement(activation, result)
    // The sole end publication follows resource release and parent notification,
    // before result delivery.
    if (!activation.maintenance) {
      this.host.emitLifecycle('subagent/end', {
        ...this.runInfo(activation),
        stopReason: terminal.stopReason,
        ...terminal.output.length === 0 ? {} : { lastAssistantMessage: terminal.output },
      }, activation.root)
    }
    if (resultFailure === undefined) activation.result.resolve(result)
    else activation.result.reject(resultFailure.error)
    if (failure !== undefined) throw failure
  }

  /** Deliver the captured execution result to the durable direct parent after cleanup. */
  private notifySettlement(activation: Activation, terminal: SubagentResult): void {
    if (!activation.accepted || activation.delivery === 'caller') return
    try {
      const parentId = activation.ancestors.at(-1) as SessionId
      const parent = this.ctx.agents.get(parentId)
      if (parent === undefined || parent.ctx.fiber.state !== FiberState.ACTIVE
        || this.rootOf(parent) !== activation.root) return
      const message = createSettlementMessage(
        activation.childId, agentAddress(activation.path, activation.childId), terminal,
        activation.kind === 'local', activation.kind === 'local' && activation.omitClosingText,
      )
      if (this.closingTeardownFor(parent) !== undefined) {
        parent.inject(message)
        return
      }
      this.sendWaking(parent, message, parent.status === 'idle' ? 'queue' : 'steer')
    } catch (error: unknown) {
      this.ctx.logger.warn(
        `subagent "${activation.childId}" settlement notice was not delivered to its parent: `
        + errorChain(error),
      )
    }
  }

  /** Request a best-effort final session flush before closing natural-settlement admission. */
  private async flushFinalState(activation: LocalActivation): Promise<void> {
    try {
      await activation.handle.agent.ctx.sessions.flush(activation.handle.agent.session)
    } catch (error: unknown) {
      this.ctx.logger.warn(
        `subagent "${activation.childId}" best-effort final session flush failed; `
        + `the persisted state may be unavailable or stale on resume: ${errorChain(error)}`,
      )
    }
  }

  /** Return capabilities bound to an exact activation instead of a future same-id instance. */
  private receipt(activation: Activation): SubagentActivation {
    return {
      childId: activation.childId,
      name: agentAddress(activation.path, activation.childId),
      result: activation.result.promise,
      dispose: () => this.dispose(activation),
    }
  }

  /** Serialize target restoration and inbox admission; closure is awaited outside the lock. */
  private async deliverToMember(
    root: Agent, childId: SessionId, content: ContentBlock[], options: ChildDeliveryOptions,
  ): Promise<MessageId> {
    while (true) {
      this.assertAdmitting(root)
      options.signal.throwIfAborted()
      const result = await this.locks.run(childId, async () => {
        if (childId === root.id) {
          if (contentHasImage(content)) await this.assertImageCapable(root, options.signal)
          options.signal.throwIfAborted()
          options.authorize?.()
          this.assertAdmitting(root)
          const message = createUserMessage({ content, source: options.source })
          this.sendWaking(root, message, options.delivery)
          options.onAccepted?.()
          return { messageId: message.id }
        }
        const activation = this.resident.get(childId)
        if (activation === undefined) {
          const restored = await this.restoreTarget(root, childId, options.signal)
          return { messageId: await this.submitMaterialized(restored, content, options, root) }
        }
        if (activation.root !== root) throw new SubagentError('target belongs to another subagent tree', 'UNAUTHORIZED')
        requireLocalActivation(activation)
        if (activation.closing === undefined && contentHasImage(content)) {
          await this.assertImageCapable(requireLocalActivation(activation).handle.agent, options.signal)
        }
        if (activation.closing !== undefined) return { closing: activation.closing }
        const messageId = this.submitAdmitted(activation, content, options, root)
        return { messageId }
      })
      if ('messageId' in result) return result.messageId
      await Promise.allSettled([result.closing])
    }
  }

  /** Read continuation history, preserving cancellation and reporting unavailable storage. */
  private async observeContinuation(childId: SessionId, signal: AbortSignal): Promise<SessionObservation> {
    const query = this.requireSessionQuery()
    try {
      return await query.observeSession(childId, { signal })
    } catch (error: unknown) {
      signal.throwIfAborted()
      throw new SubagentError(`subagent "${childId}" is unavailable`, 'NOT_RESUMABLE', { cause: error })
    }
  }

  /**
   * Reconstruct only the target under its subagent tree root; the caller owns
   * acceptance or rollback. A selection restores it for maintenance instead.
   * @param root - exact live subagent tree root that owns the child.
   * @param childId - durable continuable child Session id.
   * @param signal - cancellation through publication.
   * @param maintenanceSelection - choice being recorded; it also supplies the route of a child that has none.
   * @returns the published Activation.
   */
  private async restoreTarget(
    root: Agent, childId: SessionId, signal: AbortSignal, maintenanceSelection?: ModelSelection,
  ): Promise<Activation> {
    return this.trackStartup(root, signal, async (signal) => {
      using source = await this.observeContinuation(childId, signal)
      this.assertAdmitting(root)
      // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
      const ownEvents = source.events.slice(source.inheritedEventCount)
      let descriptor: ReturnType<typeof foldSubagentDescriptor>
      try {
        descriptor = foldSubagentDescriptor(ownEvents)
      } catch (error: unknown) {
        throw new SubagentError(
          `subagent "${childId}" has a corrupt continuation descriptor and cannot be resumed; choose a different target`,
          'NOT_RESUMABLE',
          { cause: error },
        )
      }
      if (descriptor === undefined || descriptor.mode !== 'continuable') {
        throw new SubagentError(
          `subagent "${childId}" has no supported continuation state and cannot be resumed; choose a different target`,
          'NOT_RESUMABLE',
        )
      }
      const { ancestors, path } = await this.resolveCreationAncestry(source, signal, root)
      // Releasing a maintenance restoration cancels queued input, so leave pending input to an execution.
      const pending = source.projections?.values.inbox
      if (maintenanceSelection !== undefined && pending !== undefined
        && pending['next-turn'].length + pending['next-step'].length > 0) {
        throw new SubagentError(
          `subagent "${childId}" has pending input; continue it before changing its model`,
          'CONTINUATION_UNAVAILABLE',
        )
      }
      const agentOptions = restorationOptions(descriptor, source.projections?.values.modelSelection?.next, maintenanceSelection)
      let activation: Activation
      try {
        const projectedPreset = source.projections?.values.agentPreset
        // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
        if (projectedPreset === undefined && source.events.some(event => event.type === 'agent-preset/selected')) {
          throw new SubagentError(`subagent "${childId}" has no agent preset projection for restoration`, 'NOT_RESUMABLE')
        }
        const agentPreset = projectedPreset ?? source.header.agentPreset
        activation = await this.materialize({
          kind: 'local',
          childId,
          provider: descriptor.provider,
          root,
          ancestors,
          path,
          agentOptions,
          composition: {
            agentPreset: agentPreset ?? undefined,
            persona: descriptor.persona,
            toolFilter: descriptor.toolFilter,
          },
          signal,
          maintenance: maintenanceSelection !== undefined,
        })
      } catch (error: unknown) {
        signal.throwIfAborted()
        if (error instanceof SubagentError) throw error
        throw new SubagentError(`subagent "${childId}" is unavailable`, 'NOT_RESUMABLE', { cause: error })
      }
      return activation
    })
  }

  /** Admit a materialized child, commit its creation fact, and release it on failure. */
  private async submitMaterialized(
    activation: Activation,
    content: ContentBlock[],
    options: ChildDeliveryOptions,
    parent: Agent,
    commit?: () => void,
  ): Promise<MessageId> {
    try {
      if (contentHasImage(content)) {
        await this.assertImageCapable(requireLocalActivation(activation).handle.agent, options.signal)
        if (activation.closing !== undefined) {
          throw new SubagentError(`subagent "${activation.childId}" is closing`, 'ACTIVATION_CLOSING')
        }
      }
      const messageId = this.submitAdmitted(activation, content, options, parent)
      commit?.()
      this.accept(activation)
      return messageId
    } catch (error: unknown) {
      try {
        await this.dispose(activation)
      } catch (cleanupError: unknown) {
        this.ctx.logger.warn(
          `subagent continuation: disposal after admission or catalog append failure also failed: ${String(cleanupError)}`,
        )
      }
      throw error
    }
  }

  /** Build and submit one message across the final synchronous admission cutoff. */
  private submitAdmitted(
    activation: Activation,
    content: ContentBlock[],
    options: ChildDeliveryOptions,
    parent: Agent,
  ): MessageId {
    const message = createUserMessage({ content, source: options.source })
    options.signal.throwIfAborted()
    options.authorize?.()
    this.assertAdmitting(parent)
    try {
      this.deliver(activation, message, options.delivery)
    } finally {
      this.wake(activation)
    }
    options.onAccepted?.()
    return message.id
  }

  /** Refuse image content for the selection held through inbox admission. */
  private async assertImageCapable(
    agent: Agent,
    signal: AbortSignal,
  ): Promise<void> {
    const selection = agent.model.current()
    if (selection === undefined) return
    const { provider, model } = selection
    const llm = this.ctx.get('llm')
    /* v8 ignore next -- without an LLM registry, delivery defers to projection. */
    if (llm === undefined) return
    const info = await llm.resolveModelInfo(provider, model, signal)
    if (info.inputModalities !== undefined && !info.inputModalities.includes('image')) {
      throw new SubagentError(
        `Model "${model}" does not support image input.`,
        'MODEL_DOES_NOT_SUPPORT_IMAGES',
      )
    }
  }

  /** Resolve the persistence service continuable children require, or fail loud. */
  private requirePersistence(): SessionPersistence {
    const persistence = this.ctx.get('sessionPersistence')
    if (persistence === undefined) {
      throw new SubagentError(
        'continuable subagents require session persistence (load a dsh-session-persistence backend)',
        'PERSISTENCE_UNAVAILABLE',
      )
    }
    return persistence
  }

  /** Resolve the Session query service used for cold child observations. */
  private requireSessionQuery(): SessionQueryEngine {
    const query = this.ctx.get('sessionQuery')
    if (query === undefined) {
      throw new SubagentError(
        'continuable subagents require session query (load @deepseek-ai/dsh-session-query)',
        'CONTINUATION_UNAVAILABLE',
      )
    }
    return query
  }
}

export default SubagentManager
