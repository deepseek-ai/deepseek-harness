/** Application consent checked before native observations and input. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { isDeepStrictEqual } from 'node:util'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type {} from '@deepseek-ai/dsh-subagent'
import { UserQuestionError, type AskUserQuestionAnswer } from '@deepseek-ai/dsh-user-questions'
import { z } from 'zod'
import { applicationAccessDisplay, sessionApplicationAccessDisplay } from './locales.ts'
import { CUA_FIRST_USE_MACOS_DETAIL, CUA_FIRST_USE_QUESTION } from './first-use.ts'
import { NativeError, type NativeClient } from './native-client.ts'
import type { CuaAppHandle } from './types.ts'
import type { CuaApplicationGrant, CuaApplicationId } from './application-types.ts'
import type { CuaApplicationState } from './access-types.ts'
import { CuaPermissionStore, type ApplicationPermission, type PermissionTransaction } from './permission-store.ts'
import { ApplicationAttributes, applicationAttributes, matchingApplications, type ApplicationIdentity } from './application-identity.ts'

const FIRST_USE_DISMISSED = Symbol('cua-first-use-dismissed')

/** Native identity admission occurs before any application observation or input. */
export const ApplicationAuthorizationResult = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/).transform(value => value as CuaApplicationId),
  name: z.string(), executablePath: z.string().min(1).optional(),
  iconPath: z.string().min(1).optional(),
  attributes: ApplicationAttributes.refine(attributes => !Object.hasOwn(attributes, 'cua.id'), 'cua.id is assigned by the Host').optional(),
})
/** Application consent uses one profile store, including conversation-scoped decisions. */
export interface AccessOptions {
  store: CuaPermissionStore
  /** Optional blocking-prompt timeout in milliseconds; absent waits indefinitely. */
  approvalTimeoutMs?: number | undefined
  /** The native provider runs on macOS, so the first-use notice points to its system permissions. */
  macos?: boolean | undefined
}
interface Selection {
  identity: CuaApplicationGrant
  sessionId: Agent['id']
  revoked: number
  revision: number
  lifetime: AbortController
}
interface ClientSelections {
  agent: Agent
  handles: Map<CuaAppHandle, Selection>
  offFailed: () => void
}
interface PendingSelection {
  attributes: z.infer<typeof ApplicationAttributes>
  done: Promise<void>
}
interface ActiveOperation {
  agent: Agent
  client: NativeClient
  identity: CuaApplicationGrant
  controller: AbortController
  done: PromiseWithResolvers<void>
}

/** Owns application consent and enforces saved allow/deny decisions across sessions. */
export class ApplicationAccess {
  private readonly clients = new Map<NativeClient, ClientSelections>()
  private readonly active = new Set<ActiveOperation>()
  private readonly selections = new Map<Agent['id'], Map<CuaApplicationId, PendingSelection>>()
  private readonly lifetime = new AbortController()
  private readonly handleListeners = new Set<() => void>()
  /** Aborted once the first-use notice is dismissed in any Session; closes every other open notice. */
  private readonly firstUseGate = new AbortController()
  private disposal: Promise<void> | undefined

  /** @param ctx Host context owning this provider. @param options Live saved grants and profile persistence. */
  constructor(private readonly ctx: Context, private readonly options: AccessOptions) {
    ctx.effect(() => () => this.dispose(), 'cua-application-access.dispose')
  }

  /**
   * Cancel consent waits and join owned operations.
   * @returns Completion after consent waits and active operations settle.
   */
  dispose(): Promise<void> {
    return this.disposal ??= (async () => {
      this.lifetime.abort()
      await Promise.allSettled([this.options.store.drain(), ...[...this.active].map(operation => operation.done.promise)])
      for (const state of this.clients.values()) state.offFailed()
      this.clients.clear()
    })()
  }

  /**
   * Project application decisions without requesting native permissions.
   * @returns Current saved grants and refused applications for the permission page.
   */
  async status(): Promise<CuaApplicationState> {
    return this.options.store.withState(this.lifetime.signal, ({ state }) => {
      const allowedApps: CuaApplicationGrant[] = [], blockedApps: CuaApplicationGrant[] = []
      const seen = new Set<CuaApplicationId>()
      for (const key of Object.keys(state.applications)) {
        const id = key as CuaApplicationId
        if (seen.has(id)) continue
        const group = matchingApplications(state.applications, { id })
        for (const [member] of group) seen.add(member)
        const alwaysDenied = group.find(([, app]) => app.alwaysDeny)?.[1].alwaysDeny
        if (alwaysDenied) blockedApps.push(alwaysDenied)
        else {
          const saved = group.find(([, app]) => app.always)?.[1].always
          if (saved) allowedApps.push(saved)
          else {
            const denied = group.flatMap(([, app]) => Object.values(app.sessions)).find(session => session.decision === 'deny')
            if (denied) blockedApps.push(denied.identity)
          }
        }
      }
      return { allowedApps, blockedApps, persistentAvailable: this.options.store.persistent }
    })
  }

  /**
   * Read the native icon lookup target of one application from the decision a Session holds for it.
   * @param sessionId Session whose decision to read.
   * @param id Application the decision is stored by.
   * @returns Icon target, or else executable path; undefined without a decision or when it recorded neither.
   */
  sessionIconTarget(sessionId: Agent['id'], id: CuaApplicationId): Promise<string | undefined> {
    id = ApplicationAuthorizationResult.shape.id.parse(id)
    return this.options.store.withState(this.lifetime.signal, ({ state }) => {
      const identity = state.applications[id]?.sessions[sessionId]?.identity
      return identity?.iconPath ?? identity?.executablePath
    })
  }

  /**
   * Observe changes to live native application handles on this Host.
   * @param listener Called after a handle is selected, forgotten, or invalidated.
   * @returns Disposer removing the listener.
   */
  onHandlesChanged(listener: () => void): () => void {
    this.handleListeners.add(listener)
    return () => { this.handleListeners.delete(listener) }
  }

  /**
   * Read active application handles and their native icon targets grouped by the Agent that selected them.
   * @returns A snapshot keyed by Agent for each open native client. Each held application maps to its icon
   *   path, its executable path, or undefined when neither is available.
   */
  activeApplications(): ReadonlyMap<Agent, ReadonlyMap<CuaApplicationId, string | undefined>> {
    const appsByAgent = new Map<Agent, ReadonlyMap<CuaApplicationId, string | undefined>>()
    for (const [client, { agent, handles }] of this.clients) {
      if (client.disposed) continue
      const apps = new Map<CuaApplicationId, string | undefined>()
      for (const selection of handles.values()) {
        if (!selection.lifetime.signal.aborted) {
          apps.set(selection.identity.id, selection.identity.iconPath ?? selection.identity.executablePath)
        }
      }
      appsByAgent.set(agent, apps)
    }
    return appsByAgent
  }

  /**
   * Remove saved always-allow decisions so future sessions ask again without interrupting active sessions.
   * @param id Application identity shown in the permission page.
   * @returns Completion after the saved decision is removed.
   */
  async revoke(id: CuaApplicationId): Promise<void> {
    this.lifetime.signal.throwIfAborted()
    id = ApplicationAuthorizationResult.shape.id.parse(id)
    await this.options.store.withState(this.lifetime.signal, async (transaction) => {
      const applications = { ...transaction.state.applications }
      let changed = false
      for (const [member, app] of matchingApplications(applications, { id })) {
        if (app.always === undefined) continue
        if (!this.options.store.persistent) {
          throw new NativeError('APP_PERMISSION_NOT_PERSISTENT', 'Application permissions cannot be saved in this composition')
        }
        changed = true
        const { always: _always, ...rest } = app
        applications[member] = rest
      }
      if (changed) await transaction.save({ ...transaction.state, applications })
    })
  }

  /** Clear persistent denials and session refusals without granting access or restoring old handles.
   * @param id Application selected by the human.
   * @returns Completion after the new asking policy is durable.
   */
  async retryApproval(id: CuaApplicationId): Promise<void> {
    id = ApplicationAuthorizationResult.shape.id.parse(id)
    await this.options.store.withState(this.lifetime.signal, async (transaction) => {
      const applications = { ...transaction.state.applications }
      let changed = false
      for (const [member, app] of matchingApplications(applications, { id })) {
        const hasSessionDeny = Object.values(app.sessions).some(session => session.decision === 'deny')
        if (app.alwaysDeny === undefined && !hasSessionDeny) continue
        if (app.alwaysDeny !== undefined && !this.options.store.persistent) {
          throw new NativeError('APP_PERMISSION_NOT_PERSISTENT', 'Application permissions cannot be saved in this composition')
        }
        changed = true
        const { alwaysDeny: _alwaysDeny, ...rest } = app
        const sessions = hasSessionDeny
          ? Object.fromEntries(Object.entries(app.sessions).map(([sessionId, session]) => {
            if (session.decision !== 'deny') return [sessionId, session]
            return [sessionId, { ...session, decision: 'ask' as const, revision: session.revision + 1 }]
          }))
          : app.sessions
        applications[member] = { ...rest, sessions }
      }
      if (changed) await transaction.save({ ...transaction.state, applications })
    })
  }

  /**
   * Show a one-time notice before the first `getApp` call for Web/Desktop profiles without stored applications.
   * Skips compositions without `ui-cua`, delegated subagents, and hosts without an active user-questions answerer
   * without saving. A dismissal in any Session closes the notices open in other Sessions and is saved without
   * blocking the call; a failed save is logged and the notice returns after a restart. A notice that reaches
   * `approvalTimeoutMs` unanswered closes without saving, so the next call shows it again.
   * @param agent Live agent requesting its first application.
   * @param signal Calling tool lifetime.
   * @returns True when the user dismissed the notice during this call; false when it was skipped, timed out,
   * closed from another Session, or already completed.
   */
  async confirmFirstUse(agent: Agent, signal: AbortSignal): Promise<boolean> {
    signal.throwIfAborted()
    this.lifetime.signal.throwIfAborted()
    if (agent.session.header.origin === 'subagent' || this.firstUseDismissed()) return false
    const questions = this.ctx.get('userQuestions')
    if (questions === undefined || this.ctx.get('cuaInputPreference') === undefined) return false
    const completed = await this.options.store.withState(AbortSignal.any([signal, this.lifetime.signal]), ({ state }) =>
      state.firstUseDismissed === true || Object.keys(state.applications).length > 0)
    if (completed) {
      this.firstUseGate.abort(FIRST_USE_DISMISSED)
      return false
    }
    const timeoutMs = this.options.approvalTimeoutMs
    try {
      await questions.ask({
        agent,
        signal: AbortSignal.any([signal, this.lifetime.signal, this.firstUseGate.signal]),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        questions: [{
          id: CUA_FIRST_USE_QUESTION.id,
          question: CUA_FIRST_USE_QUESTION.question,
          detail: this.options.macos === true ? CUA_FIRST_USE_MACOS_DETAIL : CUA_FIRST_USE_QUESTION.detail,
          options: CUA_FIRST_USE_QUESTION.options.map(option => ({ ...option })),
        }],
      })
    } catch (error) {
      // Another Session dismissed the notice while this one was open.
      if (this.firstUseDismissed() && !signal.aborted && !this.lifetime.signal.aborted) return false
      if (!(error instanceof UserQuestionError)) throw error
      switch (error.code) {
        // Nobody read the notice, so it stays due.
        case 'NO_PROVIDER':
        case 'DELEGATED_CALLER':
        case 'ASK_TIMED_OUT':
          return false
        case 'ASK_CANCELLED':
          this.dismissFirstUse()
          return true
        default:
          throw error
      }
    }
    signal.throwIfAborted()
    this.dismissFirstUse()
    return true
  }

  private firstUseDismissed(): boolean {
    return this.firstUseGate.signal.aborted
  }

  private dismissFirstUse(): void {
    this.firstUseGate.abort(FIRST_USE_DISMISSED)
    void this.options.store.withState(this.lifetime.signal, transaction =>
      transaction.save({ ...transaction.state, firstUseDismissed: true }),
    ).catch((error: unknown) => {
      this.ctx.logger.warn('cua first-use dismissal was not saved: %s', error)
    })
  }

  /**
   * Obtain consent for a freshly selected native handle. Free text never grants access.
   * @param agent Live agent requesting the application; a delegated agent shares its root Session's decision.
   * @param client Helper that issued the handle.
   * @param handle Helper handle for a running instance or an approved pending launch.
   * @param identity Native application identity and presentation.
   * @param signal Calling tool lifetime.
   * @param icon Native application icon for the permission card; never saved as an identity.
   * @param legacyPersistable Older helpers return false to exclude saved grants for this selection.
   * @param attended The user dismissed the first-use notice in this call, so the approval has no timeout.
   * @returns Completion after consent. Concurrent selections under a saved grant reuse one session revision.
   * Refusals reject before launch, AX, screenshots, or input.
   */
  async select(agent: Agent, client: NativeClient, handle: CuaAppHandle,
    identity: z.infer<typeof ApplicationAuthorizationResult>, signal: AbortSignal, icon?: string,
    legacyPersistable?: boolean, attended = false): Promise<void> {
    const allowSavedGrants = legacyPersistable !== false
    const observation = identity
    const sessionId = this.consentSession(agent)
    identity = { ...identity }
    const selection = () => this.withOperation(agent, client, identity, signal, async (signal, op) => {
      signal.throwIfAborted()
      const existing = client.disposed ? undefined : this.clients.get(client)?.handles.get(handle)
      if (existing) {
        identity.id = existing.identity.id
        const permitted = await this.options.store.withState(signal, async (transaction) => {
          const app = transaction.state.applications[identity.id]
          if (!this.permitted(existing, app)) return false
          await this.save(transaction, identity.id, app, observation)
          return true
        })
        if (permitted) return
        this.invalidate(identity.id, agent)
        throw new NativeError('APP_ACCESS_REVOKED', 'Application access changed; acquire a fresh application handle after consent')
      }
      const requireOpenClient = () => {
        if (client.disposed) throw new NativeError('NATIVE_CLOSED', 'Helper is closed; acquire fresh application handles')
      }
      const grantSession = async (transaction: PermissionTransaction, app: ApplicationPermission, remember: boolean) => {
        const revision = (app.sessions[sessionId]?.revision ?? 0) + 1
        const { attributes: _attributes, ...grant } = identity
        await this.save(transaction, identity.id, { ...app,
          ...(remember ? { always: grant } : {}),
          sessions: { ...app.sessions, [sessionId]: { identity: grant, decision: 'allow', revision } },
        }, observation)
        return { revoked: app.revoked, revision }
      }
      const observed = await this.options.store.withState(signal, async (transaction) => {
        signal.throwIfAborted()
        const matches = matchingApplications(transaction.state.applications, observation)
        const resolved = matches.find(([, app]) => app.alwaysDeny)
          ?? matches.find(([, app]) => allowSavedGrants && app.always)
          ?? matches.find(([, app]) => app.sessions[sessionId]?.decision === 'deny')
          ?? matches.find(([, app]) => app.sessions[sessionId]?.decision === 'allow')
          ?? matches[0]
        if (resolved) identity.id = resolved[0]
        const app = resolved?.[1] ?? this.empty()
        if (app.alwaysDeny !== undefined) {
          const merged = applicationAttributes(observation,
            ...matches.map(([id, permission]) => ({ id, attributes: permission.attributes })))
          return { syncDeny: matches.some(([, permission]) => !isDeepStrictEqual(permission.attributes, merged)
            || permission.always !== undefined
            || Object.values(permission.sessions).some(session => session.decision === 'allow')) }
        }
        const saved = allowSavedGrants && app.always !== undefined
        const decision = app.sessions[sessionId]
        if (!saved && decision?.decision === 'deny') throw this.denied(identity)
        if (!saved && decision?.decision !== 'allow') {
          return {
            revision: decision?.revision,
            revoked: new Map(matches.map(([member, permission]) => [member, permission.revoked])),
          }
        }
        requireOpenClient()
        if (decision?.decision === 'allow') {
          await this.save(transaction, identity.id, app, observation)
          return { authorized: { revoked: app.revoked, revision: decision.revision } }
        }
        return { authorized: await grantSession(transaction, app, true) }
      })
      if (observed.syncDeny !== undefined) {
        if (observed.syncDeny) await this.denyAlways(identity, observation, signal, op, false)
        throw this.deniedAlways(identity)
      }
      let authorized: Pick<Selection, 'revoked' | 'revision'>
      if (observed.authorized !== undefined) {
        authorized = observed.authorized
      } else {
        requireOpenClient()
        const questions = this.ctx.get('userQuestions')
        if (!questions) throw new NativeError('APP_APPROVAL_UNAVAILABLE', 'No human answerer is available for application access')
        const options = [{ label: 'Allow for this session' }, { label: 'Deny' }]
        const offerRemember = allowSavedGrants && this.options.store.persistent
        if (offerRemember) options.push({ label: 'Always allow' }, { label: 'Always deny' })
        const display = offerRemember ? applicationAccessDisplay : sessionApplicationAccessDisplay
        let result: AskUserQuestionAnswer
        const timeoutMs = attended ? undefined : this.options.approvalTimeoutMs
        try {
          result = await questions.ask({ agent, signal,
            ...(timeoutMs === undefined ? {} : { timeoutMs }),
            questions: [{ id: 'cua-app-access',
              question: `Allow computer use to launch if needed, read, capture, and control ${identity.name}?`,
              detail: display.detail.en,
              options, intent: {
                kind: 'approval', approve: 'Allow for this session', reject: 'Deny',
                ...(offerRemember ? { remember: { approve: 'Always allow', reject: 'Always deny' } } : {}),
                subject: { name: identity.name, ...(icon === undefined ? {} : { icon }) },
                display,
              } }] })
        } catch (error) {
          if (error instanceof UserQuestionError && error.code === 'ASK_CANCELLED') {
            throw this.denied(identity)
          }
          if (error instanceof UserQuestionError && error.code === 'ASK_TIMED_OUT') {
            throw this.timedOut(identity, error)
          }
          if (error instanceof UserQuestionError && error.code === 'DELEGATED_CALLER') {
            throw new NativeError('APP_APPROVAL_UNAVAILABLE', `Application approval is unavailable in delegated tasks; use send_message to ask the root agent to approve ${identity.name} for this session, then retry`)
          }
          throw error
        }
        signal.throwIfAborted()
        const answer = result.answers.find(answer => answer.id === 'cua-app-access')
        const chosen = answer && !answer.custom?.trim() && answer.selected.length === 1 ? answer.selected[0] : undefined
        let scope: 'session' | 'persistent'
        if (chosen === 'Allow for this session') scope = 'session'
        else if (chosen === 'Always allow' && offerRemember && this.options.store.persistent) scope = 'persistent'
        else if (chosen === 'Always deny' && offerRemember && this.options.store.persistent) {
          await this.denyAlways(identity, observation, signal, op)
          throw this.deniedAlways(identity)
        } else {
          throw this.denied(identity)
        }
        requireOpenClient()
        authorized = await this.options.store.withState(signal, (transaction) => {
          signal.throwIfAborted()
          const matches = matchingApplications(transaction.state.applications, { ...observation, id: identity.id })
          const app = transaction.state.applications[identity.id] ?? this.empty()
          if (matches.some(([member, permission]) =>
            permission.alwaysDeny !== undefined || permission.revoked !== (observed.revoked.get(member) ?? 0))
            || app.sessions[sessionId]?.revision !== observed.revision) {
            throw new NativeError('APP_ACCESS_REVOKED', 'Application consent changed while awaiting approval; select the application again')
          }
          if (scope === 'persistent' && !this.options.store.persistent) throw this.denied(identity)
          return grantSession(transaction, app, scope === 'persistent')
        })
      }
      signal.throwIfAborted()
      requireOpenClient()
      let state = this.clients.get(client)
      if (state === undefined) {
        state = {
          agent,
          handles: new Map<CuaAppHandle, Selection>(),
          offFailed: client.onFailed(() => { this.notifyHandlesChanged() }),
        }
        this.clients.set(client, state)
      }
      const { attributes: _attributes, ...grant } = identity
      let replaced = false
      for (const [previous, previousState] of this.clients) if (previousState.agent === agent && previous !== client) {
        for (const selected of previousState.handles.values()) selected.lifetime.abort()
        previousState.offFailed()
        this.clients.delete(previous)
        replaced = true
      }
      if (replaced) this.notifyHandlesChanged()
      state.handles.set(handle, { identity: grant, sessionId, revoked: authorized.revoked,
        revision: authorized.revision, lifetime: new AbortController() })
      this.notifyHandlesChanged()
    })
    await this.selectInOrder(agent, observation, selection)
  }

  /**
   * Enforce live consent at the operation that dispatches native work.
   * @param client Helper owning the application handle.
   * @param handle Selected application.
   * @param signal Calling tool lifetime.
   * @param dispatch One native operation, with revocation cancellation.
   * @param prepare Optional interactive preparation outside the application lock. Dispatch rechecks access after it settles.
   * @returns The native result, with no implicit retry after consent or cancellation.
   */
  async run<T>(client: NativeClient, handle: CuaAppHandle, signal: AbortSignal,
    dispatch: (signal: AbortSignal) => Promise<T>, prepare?: (signal: AbortSignal) => Promise<void>): Promise<T> {
    const { agent, selected, lifetime, requireAccess } = this.authorizedHandle(client, handle, signal)
    if (prepare) {
      await requireAccess()
      await prepare(lifetime)
      lifetime.throwIfAborted()
    }
    return this.options.store.withApplication(selected.identity.id, lifetime, async () => {
      await requireAccess()
      return this.withOperation(agent, client, selected.identity, lifetime, dispatch)
    })
  }

  /**
   * Read helper-owned metadata without queuing behind desktop input. Consent is checked again before delivery.
   * @param client Helper that holds the cached data.
   * @param handle Selected application.
   * @param signal Calling step lifetime.
   * @param read Read-only cache query, cancelled on local revocation.
   * @returns The result while the original grant remains valid.
   */
  async readCached<T>(client: NativeClient, handle: CuaAppHandle, signal: AbortSignal,
    read: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const { agent, selected, lifetime, requireAccess } = this.authorizedHandle(client, handle, signal)
    return this.withOperation(agent, client, selected.identity, lifetime, async (authorized) => {
      await requireAccess()
      const result = await read(authorized)
      await requireAccess()
      return result
    })
  }

  /**
   * Read the consented application behind a selected handle without checking saved access.
   * @param client Helper that issued the handle.
   * @param handle Selected application.
   * @returns The application identity and native presentation for the selected handle, or undefined for an unselected handle.
   */
  selectedApplication(client: NativeClient, handle: CuaAppHandle): CuaApplicationGrant | undefined {
    return this.clients.get(client)?.handles.get(handle)?.identity
  }

  private authorizedHandle(client: NativeClient, handle: CuaAppHandle, signal: AbortSignal) {
    const state = this.clients.get(client)
    const selected = state?.handles.get(handle)
    if (!state || !selected) throw new NativeError('APP_ACCESS_REQUIRED', 'Select the application with getApp and obtain user consent before reading or controlling it')
    if (selected.lifetime.signal.aborted) throw new NativeError('APP_ACCESS_REVOKED', 'Application access was revoked; stop using this application')
    const lifetime = AbortSignal.any([signal, this.lifetime.signal, selected.lifetime.signal])
    const requireAccess = async () => {
      const permitted = await this.options.store.withState(lifetime, ({ state: permissions }) =>
        this.permitted(selected, permissions.applications[selected.identity.id]))
      if (!permitted) {
        this.invalidate(selected.identity.id, state.agent)
        throw new NativeError('APP_ACCESS_REVOKED', 'Application access was revoked; stop using this application')
      }
      if (client.disposed) throw new NativeError('NATIVE_CLOSED', 'Helper is closed; acquire fresh application handles')
    }
    return { agent: state.agent, selected, lifetime, requireAccess }
  }

  /**
   * Resolve the Session whose application decision governs this Agent. A
   * delegated Agent uses its live subagent tree root; ordinary, forked, and
   * side Sessions keep their own. Without the subagents service or an active
   * runtime owner, the Agent's own Session applies.
   * @param agent Agent requesting the application.
   * @returns the Session identity whose decision applies.
   */
  consentSession(agent: Agent): Agent['id'] {
    const subagents = this.ctx.get('subagents')
    if (subagents === undefined) return agent.id
    try {
      return subagents.rootOf(agent).session.id
    } catch (error) {
      if (error instanceof HarnessError && error.code === 'UNAUTHORIZED') return agent.id
      throw error
    }
  }

  private async selectInOrder(agent: Agent, identity: ApplicationIdentity,
    select: () => Promise<void>): Promise<void> {
    const selections = this.selections.get(agent.id) ?? new Map<CuaApplicationId, PendingSelection>()
    this.selections.set(agent.id, selections)
    const matches = matchingApplications(Object.fromEntries(selections), identity)
    const id = matches[0]?.[0] ?? identity.id
    const attributes = applicationAttributes(identity, ...matches.map(([id, pending]) => ({ id, attributes: pending.attributes })))
    const operation = Promise.allSettled(matches.map(([, pending]) => pending.done)).then(select)
    const pending = { attributes, done: operation }
    selections.set(id, pending)
    try { await operation } finally {
      if (selections.get(id) === pending) selections.delete(id)
      if (selections.size === 0) this.selections.delete(agent.id)
    }
  }

  private async withOperation<T>(agent: Agent, client: NativeClient, identity: CuaApplicationGrant, signal: AbortSignal,
    dispatch: (signal: AbortSignal, operation: ActiveOperation) => Promise<T>): Promise<T> {
    const operation = { agent, client, identity, controller: new AbortController(), done: Promise.withResolvers<void>() }
    this.active.add(operation)
    const lifetime = AbortSignal.any([signal, this.lifetime.signal, operation.controller.signal])
    try {
      lifetime.throwIfAborted()
      const result = await dispatch(lifetime, operation)
      lifetime.throwIfAborted()
      return result
    } catch (error) {
      if (operation.controller.signal.aborted) throw operation.controller.signal.reason
      throw error
    } finally {
      this.active.delete(operation)
      operation.done.resolve()
    }
  }

  /**
   * Release the disposed agent's handles while retaining its session decisions.
   * @param agent Disposed agent whose selected handles are released.
   */
  forget(agent: Agent): void {
    let removed = false
    for (const [client, state] of this.clients) if (state.agent === agent) {
      state.offFailed()
      this.clients.delete(client)
      removed = true
    }
    if (removed) this.notifyHandlesChanged()
  }

  private permitted(selection: Selection, app: ApplicationPermission | undefined): app is ApplicationPermission {
    if (app === undefined || app.alwaysDeny !== undefined) return false
    const session = app.sessions[selection.sessionId]
    return !selection.lifetime.signal.aborted && app.revoked === selection.revoked
      && session?.decision === 'allow' && session.revision === selection.revision
  }
  private denied(identity: CuaApplicationGrant): NativeError {
    return new NativeError('APP_ACCESS_DENIED', `User denied access to "${identity.name}". Do not use another tool to bypass this decision.`)
  }
  private timedOut(identity: CuaApplicationGrant, cause: unknown): NativeError {
    return new NativeError(
      'APP_ACCESS_TIMED_OUT',
      `Approval request for "${identity.name}" timed out without a user response, so access was not granted. Do not retry Computer Use for this application on your own; use an alternative non-Computer-Use approach if appropriate, or inform the user and wait before trying again.`,
      { cause },
    )
  }
  private deniedAlways(identity: CuaApplicationGrant): NativeError {
    return new NativeError(
      'APP_ACCESS_DENIED',
      `User denied this and all future access to "${identity.name}". Do not use another tool to bypass this decision.`,
    )
  }
  private async denyAlways(
    identity: CuaApplicationGrant & ApplicationIdentity,
    observation: ApplicationIdentity,
    signal: AbortSignal,
    currentOperation: ActiveOperation,
    recordSelf = true,
  ): Promise<void> {
    const clients = new Set<NativeClient>()
    const operations = new Set<ActiveOperation>()
    const members = new Set<CuaApplicationId>([identity.id])
    let complete = false
    while (!complete) {
      await this.options.store.withState(signal, ({ state }) => {
        for (const [member] of matchingApplications(state.applications, { ...observation, id: identity.id })) members.add(member)
      })
      for (const member of members) this.abortMember(member, clients, operations, undefined, currentOperation, true)
      complete = await this.withApplications([...members].sort(), signal, () =>
        this.options.store.withState(signal, async (transaction) => {
          signal.throwIfAborted()
          if (recordSelf && !this.options.store.persistent) throw this.denied(identity)
          const applications = { ...transaction.state.applications }
          const matches = matchingApplications(applications, { ...observation, id: identity.id })
          if (matches.some(([member]) => !members.has(member))) return false
          let matchedSelf = false
          for (const [member, permission] of matches) {
            if (member === identity.id) matchedSelf = true
            const hasAllow = permission.always !== undefined
              || Object.values(permission.sessions).some(session => session.decision === 'allow')
            if (!recordSelf && !hasAllow) continue
            const { always: _always, ...rest } = permission
            applications[member] = {
              ...rest,
              revoked: permission.revoked + 1,
              sessions: Object.fromEntries(Object.entries(permission.sessions).map(([sessionId, session]) => [
                sessionId, session.decision === 'allow' ? { ...session, decision: 'ask' as const, revision: session.revision + 1 } : session,
              ])),
            }
          }
          if (recordSelf) {
            const { attributes: _attributes, ...grant } = identity
            const base = applications[identity.id] ?? this.empty()
            applications[identity.id] = {
              ...base,
              revoked: matchedSelf ? base.revoked : base.revoked + 1,
              alwaysDeny: grant,
            }
          }
          const updatedMatches = matchingApplications(applications, { ...observation, id: identity.id })
          const attributes = applicationAttributes(
            observation,
            ...updatedMatches.map(([id, permission]) => ({ id, attributes: permission.attributes })),
          )
          for (const [member, permission] of updatedMatches) applications[member] = { ...permission, attributes }
          await transaction.save({ ...transaction.state, applications })
          return true
        }))
    }
    const results = await Promise.allSettled([
      ...[...clients].map(client => client.dispose()),
      ...[...operations].map(operation => operation.done.promise),
    ])
    for (const result of results) if (result.status === 'rejected') {
      this.ctx.logger.error('dsh-cua helper cleanup failed after persistent denial: %s', result.reason)
    }
  }
  private abortMember(
    id: CuaApplicationId,
    clients: Set<NativeClient>,
    operations: Set<ActiveOperation>,
    agent?: Agent,
    exclude?: ActiveOperation,
    permanent = false,
  ): void {
    for (const [client, state] of this.clients) for (const selection of state.handles.values()) if (selection.identity.id === id
      && (agent === undefined || state.agent.id === agent.id)) {
      selection.lifetime.abort(new NativeError('APP_ACCESS_REVOKED', 'Application access was revoked; stop using this application'))
      clients.add(client)
    }
    for (const operation of this.active) if (operation !== exclude && operation.identity.id === id
      && (agent === undefined || operation.agent.id === agent.id)) {
      operation.controller.abort(permanent ? this.deniedAlways(operation.identity) : this.denied(operation.identity))
      operations.add(operation)
      clients.add(operation.client)
    }
    if (clients.size > 0) this.notifyHandlesChanged()
  }
  private invalidate(id: CuaApplicationId, agent: Agent): void {
    const clients = new Set<NativeClient>()
    this.abortMember(id, clients, new Set(), agent)
    for (const client of clients) client.invalidate()
  }
  private notifyHandlesChanged(): void {
    for (const listener of [...this.handleListeners]) {
      try { listener() }
      catch (error) { this.ctx.logger.warn('dsh-cua handle listener failed: %s', error) }
    }
  }
  private withApplications<T>(ids: readonly CuaApplicationId[], signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
    const [id, ...rest] = ids
    return id === undefined ? operation()
      : this.options.store.withApplication(id, signal, () => this.withApplications(rest, signal, operation))
  }
  private empty(): ApplicationPermission { return { revoked: 0, sessions: {} } }
  private save(transaction: PermissionTransaction, id: CuaApplicationId, app: ApplicationPermission,
    observation: ApplicationIdentity): Promise<void> {
    const applications = { ...transaction.state.applications, [id]: app }
    const matches = matchingApplications(applications, { ...observation, id })
    const attributes = applicationAttributes(observation, ...matches.map(([id, app]) => ({ id, attributes: app.attributes })))
    for (const [member, permission] of matches) applications[member] = { ...permission, attributes }
    return isDeepStrictEqual(transaction.state.applications, applications) ? Promise.resolve()
      : transaction.save({ ...transaction.state, applications })
  }
}
