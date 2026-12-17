/**
 * Workspace instruction loader for AGENTS.md-compatible files.
 *
 * Baseline instructions enter durable context before the first request; successful fs
 * tool touches project nested, changed, and removed instructions into the inbox.
 * Plugin lifecycle reads use the optional `ctx.fs` provider, so providerless products
 * mount it as a no-op. While the Session's tool calls target a non-local execution host,
 * the project chain comes from that execution host's checkout through the optional
 * `ctx.execHosts` service; user-global files stay on `ctx.fs`. While the optional
 * `ctx.execHostPolicy` service reports that the model can switch hosts, instruction headings
 * name the host of their file. While it reports that the model cannot switch hosts, that
 * execution host is the agent's only machine, and the user-global files in its home directory
 * follow this machine's in the same snapshot run.
 *
 * @module @deepseek-ai/dsh-agent-instructions
 */

import type {} from '@deepseek-ai/dsh-working-directory'
import type { Context } from '@deepseek-ai/cordis'
import * as nodePath from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { ExecHostRegistry, ExecHostRunner } from '@deepseek-ai/dsh-exec-host'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session, UserMessage } from '@deepseek-ai/dsh-session'
import type { ToolHostTarget, ToolExecution, ToolExecutionResult, ToolExecutionToken } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-exec-host-policy'
import { Config, resolveConfig, workspaceBaselineIdentity, type ResolvedConfig } from './config.ts'
import { executionHostHomeFiles, loadBaselineInstructionSet, type ExecutionHostFiles } from './files.ts'
import { trimmedInstructionDigest } from './digest.ts'
import {
  applyInstructionVersionUpdates,
  baselineInstructionState,
  name,
  reconcileInstructionContext,
  visibleInstructionChanges,
  agentInstructionsMessage,
  type InstructionVersionState,
  type InstructionVersionCache,
  type AgentInstructionSource,
} from './state.ts'
import {
  decodeScopeKey,
  displayPathFunctions,
  instructionCandidateGroup,
  instructionScopeKey,
  inUserGlobalChain,
  isUserGlobalDirectory,
  scopeForDisplayPath,
  type AgentInstructionChange,
  type InstructionHosts,
} from './render.ts'
import {
  defineProjectSnapshot,
  inspectProjectInstructions,
  snapshotFileSystem,
  type ProjectInstructionSnapshot,
  type ProjectSnapshotRequest,
} from './snapshot.ts'

export { Config, name }
/** Services required by workspace instruction projection. */
export const inject = ['agents', 'workingDirectory']
export {
  discoverBaselineInstructionFiles,
  loadBaselineInstructions,
} from './files.ts'
export type {
  InstructionFile,
  LoadedInstructionFile,
} from './files.ts'
export { renderAgentInstructions } from './render.ts'
export type { RenderedAgentInstructions, TruncatedInstruction } from './render.ts'

function visibleBaselineSource(
  agent: Agent,
  authorityMessages: readonly UserMessage[],
): AgentInstructionSource | undefined {
  for (const message of authorityMessages.toReversed()) {
    if (message.source.kind === 'agent-instructions' && message.source.baseline === true) {
      return message.source
    }
  }
  for (const seq of agent.session.surface.nodes.toReversed()) {
    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
    const event = agent.session.eventAt(seq)
    if (event?.type === 'user/message'
      && event.data.source.kind === 'agent-instructions'
      && event.data.source.baseline === true) return event.data.source
  }
  return undefined
}

/** What the last baseline load of a Session decided. */
interface BaselinePreparation {
  readonly identity: string
  /** Handle of the execution host whose checkout the load read; undefined for this machine's. */
  readonly host: string | undefined
  readonly excludedScopes: ReadonlySet<string>
}

function expectedRelativeRoot(
  identity: string | undefined,
  preparedIdentity: string | undefined,
  resolved: ResolvedConfig,
): string | undefined {
  if (preparedIdentity === undefined) return undefined
  if (identity !== undefined && identity !== preparedIdentity) return undefined
  const prefix = '{"projectRoot":'
  const suffix = workspaceBaselineIdentity(resolved, '', '').slice(prefix.length + 2)
  return preparedIdentity.slice(prefix.length, -suffix.length)
}

function buildSnapshotRequest(
  agent: Agent,
  resolved: ResolvedConfig,
  cwd: string,
  authorityMessages: readonly UserMessage[],
  pending: readonly UserMessage[],
  touchedPaths: readonly string[],
  prepared: BaselinePreparation | undefined,
  versions: ReadonlyMap<string, InstructionVersionState> | undefined,
): ProjectSnapshotRequest {
  const effective = visibleInstructionChanges(agent, authorityMessages)
  const extraDirectories = new Set<string>()
  const addScopeDir = (scope: string): void => {
    const { directory } = decodeScopeKey(scope)
    if (!inUserGlobalChain(directory)) extraDirectories.add(directory)
  }
  for (const scope of effective.keys()) addScopeDir(scope)
  for (const message of pending) {
    /* v8 ignore next -- pending holds only agent-instructions messages from inbox.nextStep. */
    if (message.source.kind !== 'agent-instructions') continue
    for (const change of message.source.changes) addScopeDir(change.scope)
  }
  const relativeRoot = expectedRelativeRoot(
    visibleBaselineSource(agent, authorityMessages)?.baselineIdentity,
    prepared?.identity,
    resolved,
  )
  const expectedVersions: Record<string, string> = {}
  if (relativeRoot !== undefined && versions !== undefined) {
    const reusable = touchedPaths.length === 0 && pending.length > 0
      ? visibleInstructionChanges(agent, [...authorityMessages, ...pending])
      : effective
    for (const [scope, cached] of versions) {
      const { directory, candidateName } = decodeScopeKey(scope)
      if (isUserGlobalDirectory(directory)) continue
      const previous = reusable.get(scope)
      if (previous === undefined || previous.action === 'remove' || previous.digest !== cached.digest) continue
      // A project candidate is keyed by its project-relative path, an execution-host home file by its absolute path.
      expectedVersions[displayPathFunctions(directory).join(directory, candidateName)] = cached.version
    }
  }
  return {
    cwd,
    projectRootMarkers: resolved.projectRootMarkers,
    instructionFileCandidates: resolved.instructionFileCandidates,
    localInstructionFileCandidates: resolved.localInstructionFileCandidates,
    extraDirectories: [...extraDirectories],
    touchedPaths,
    expectedVersions,
    ...relativeRoot === undefined ? {} : { expectedRelativeRoot: relativeRoot },
    maxSourceBytes: resolved.maxSourceBytes,
  }
}

function isAgentInstructionsMessage(message: UserMessage): boolean {
  return message.source.kind === 'agent-instructions'
}

function sameContextPayload(left: UserMessage, right: UserMessage): boolean {
  return isDeepStrictEqual(left.content, right.content)
    && isDeepStrictEqual(left.source, right.source)
}

const FILE_TOUCH_TOOL_NAMES = new Set(['read', 'write', 'edit'])

/** The file a successful file-tool call touched, in the execution host `exec.host` names. */
function filePathFromExecution(exec: ToolExecution): string | undefined {
  if (!FILE_TOUCH_TOOL_NAMES.has(exec.name)) return undefined
  if (typeof exec.arguments !== 'object' || exec.arguments === null) return undefined
  if (!('file_path' in exec.arguments) || typeof exec.arguments.file_path !== 'string') return undefined
  const filePath = exec.arguments.file_path.trim()
  return filePath.length > 0 ? filePath : undefined
}

export function apply(ctx: Context, config: Config): void {
  const resolved: ResolvedConfig = resolveConfig(config)
  const instructionVersions: InstructionVersionCache = new WeakMap()
  const baselinePreparations = new WeakMap<Session, BaselinePreparation>()
  const projectionLifecycle = new AbortController()
  /** A touched path and the target of the call that touched it; undefined for the local host. */
  type ProjectionTouch = { agent: Agent; path: string; host: ToolHostTarget | undefined }
  let execHostSnapshot: {
    readonly execHosts: ExecHostRegistry
    readonly inspect: ExecHostRunner<ProjectSnapshotRequest, ProjectInstructionSnapshot>
  } | undefined
  ctx.inject(['execHosts'], (scope) => {
    execHostSnapshot = { execHosts: scope.execHosts, inspect: defineProjectSnapshot(scope.execHosts) }
    // One registry provides `execHosts` at a time, so its unload clears its own runner.
    scope.effect(() => () => { execHostSnapshot = undefined }, 'agent-instructions.execHostSnapshot')
  })
  const executionTouches = new Map<ToolExecutionToken, ProjectionTouch[]>()
  ctx.effect(
    () => () => {
      projectionLifecycle.abort(new Error('agent-instructions disposed'))
      executionTouches.clear()
    },
    'agent-instructions.projectionLifecycle',
  )
  // Emit listeners are not awaited, so each projection must compose against the
  // inbox produced by earlier file results for the same agent.
  const projectionTails = new WeakMap<Agent, Promise<void>>()
  // Execution ancestry and the enclosing durable step are the two commit
  // boundaries before an asynchronous projection may mutate the agent inbox.
  const stepTouches = new WeakMap<Session, ProjectionTouch[]>()

  /** Whether a touch was made in the checkout that `host` selects. */
  const inCheckout = (
    touch: ProjectionTouch,
    host: { readonly id: string; readonly cwd: string } | undefined,
  ): boolean => touch.host?.id === host?.id && touch.host?.cwd === host?.cwd

  const compose = async (
    agent: Agent,
    signal: AbortSignal,
    claimed: readonly UserMessage[],
    pending: readonly UserMessage[],
    touches: readonly ProjectionTouch[] = [],
  ): Promise<UserMessage | undefined> => {
    signal.throwIfAborted()
    if (resolved.maxBytes <= 0 || !Number.isFinite(resolved.maxBytes)) {
      return undefined
    }
    const fileSystem = ctx.get('fs')
    if (fileSystem === undefined) return undefined
    const content: UserMessage['content'][number][] = []
    const changes: AgentInstructionChange[] = []
    let desiredBaseline = false
    const authorityMessages = [...claimed]
    // The project chain follows the checkout the Session's tool calls target; user-global files come from ctx.fs and,
    // while that execution host is the agent's only machine, also from its home directory.
    const host = ctx.workingDirectory.host(agent.session)
    // A preparation and the cached file versions describe one host's files, so neither outlives a host switch.
    let prepared = baselinePreparations.get(agent.session)
    if (prepared?.host !== host?.id) {
      baselinePreparations.delete(agent.session)
      prepared = undefined
    }
    if (prepared === undefined) instructionVersions.delete(agent.session)
    // While the model can switch hosts, headings name the host of each instruction file.
    const execHostPolicy = ctx.get('execHostPolicy')
    const canSwitchHosts = execHostPolicy?.canSwitchHosts(agent.session)
    let hosts: InstructionHosts | undefined
    if (execHostPolicy !== undefined && canSwitchHosts === true) {
      hosts = { userGlobal: execHostPolicy.localAlias, project: host?.id ?? execHostPolicy.localAlias }
    }
    const touchedPaths = touches.filter(touch => inCheckout(touch, host)).map(touch => touch.path)
    const cwd = host === undefined ? await ctx.workingDirectory.ensure(agent, signal) : host.cwd
    const request = buildSnapshotRequest(
      agent,
      resolved,
      cwd,
      authorityMessages,
      pending,
      touchedPaths,
      prepared,
      instructionVersions.get(agent.session),
    )
    let snapshot: ProjectInstructionSnapshot
    let executionHost: ExecutionHostFiles | undefined
    if (host === undefined) {
      snapshot = await inspectProjectInstructions(request, { files: fileSystem, path: nodePath, signal })
    } else {
      try {
        const remote = execHostSnapshot
        if (remote === undefined) throw new Error('no execution host registry is loaded')
        const handle = remote.execHosts.handle(host.id)
        let homeFiles: string[] = []
        // The home directory comes from the connection's handshake, which the snapshot run needs anyway.
        if (canSwitchHosts === false) {
          const { home, platform } = await remote.execHosts.capabilities(handle, { signal })
          homeFiles = executionHostHomeFiles(home, platform)
        }
        snapshot = await remote.inspect(handle, { ...request, homeFiles }, { signal })
        executionHost = { id: host.id, homeFiles }
      } catch (error: unknown) {
        signal.throwIfAborted()
        // An unreachable checkout keeps the visible instructions, so the agent can still select another host.
        ctx.logger.warn('workspace instructions of execution host %s are unavailable: %o', host.id, error)
        return pending[0]
      }
    }
    const projectRoot = snapshot.projectRoot
    const projectFileSystem = snapshotFileSystem(snapshot)
    const userGlobalFileSystem = host === undefined ? snapshotFileSystem(snapshot, fileSystem) : fileSystem
    const identity = workspaceBaselineIdentity(resolved, cwd, projectRoot)
    if (touchedPaths.length === 0 && pending.length > 0 && prepared?.identity === identity) return pending[0]
    const visibleBaseline = visibleBaselineSource(agent, authorityMessages)
    const baselinePresent = visibleBaseline !== undefined
    const keepVisibleBaseline = visibleBaseline?.baselineIdentity === identity
    let excludedBaselineScopes = keepVisibleBaseline && prepared?.identity === identity
      ? prepared.excludedScopes
      : undefined
    let nextPreparation: BaselinePreparation | undefined
    if (!baselinePresent || !keepVisibleBaseline || excludedBaselineScopes === undefined) {
      const replacePreviousBaseline = baselinePresent && !keepVisibleBaseline
      const instructions = await loadBaselineInstructionSet({
        cwd,
        dshHome: resolved.dshHome,
        agentsHome: resolved.agentsHome,
        projectRootMarkers: resolved.projectRootMarkers,
        maxBytes: resolved.maxBytes,
        maxSourceBytes: resolved.maxSourceBytes,
        instructionFileCandidates: resolved.instructionFileCandidates,
        localInstructionFileCandidates: resolved.localInstructionFileCandidates,
        projectRoot,
        replacePreviousBaseline,
        hosts,
        executionHost,
        signal,
      }, userGlobalFileSystem, projectFileSystem)
      const baseline = baselineInstructionState(instructions?.included ?? [])
      const observedBaseline = baselineInstructionState(instructions?.observed ?? [])
      const includedDigestsByGroup = new Map<string, Set<string>>()
      for (const file of instructions?.included ?? []) {
        const group = instructionCandidateGroup(scopeForDisplayPath(file.displayPath))
        const digests = includedDigestsByGroup.get(group) ?? new Set<string>()
        digests.add(trimmedInstructionDigest(file.content))
        includedDigestsByGroup.set(group, digests)
      }
      // A duplicate inherits its winner's budget omission. Only duplicates of
      // represented content remain eligible for promotion during reconciliation.
      const excludedScopes = new Set(observedBaseline.changes.keys())
      for (const scope of baseline.changes.keys()) excludedScopes.delete(scope)
      for (const file of instructions?.deduped ?? []) {
        const group = instructionCandidateGroup(scopeForDisplayPath(file.displayPath))
        if (includedDigestsByGroup.get(group)?.has(trimmedInstructionDigest(file.content))) {
          excludedScopes.delete(instructionScopeKey(file.displayPath))
        }
      }
      excludedBaselineScopes = excludedScopes
      nextPreparation = { identity, host: host?.id, excludedScopes }
      let versionStates = instructionVersions.get(agent.session)
      if (versionStates === undefined && baseline.versions.size > 0) {
        versionStates = new Map()
        instructionVersions.set(agent.session, versionStates)
      }
      for (const [scope, state] of baseline.versions) versionStates?.set(scope, state)
      if (!keepVisibleBaseline && instructions !== undefined && instructions.rendered.text.length > 0) {
        const baselineContent = agentInstructionsMessage(instructions.rendered.text).content
        content.push(...baselineContent)
        const replacementScopes = new Set(baseline.changes.keys())
        const replacementRemovals = replacePreviousBaseline
          ? visibleBaseline.changes.flatMap(change => (
            change.action === 'remove' || replacementScopes.has(change.scope)
              ? []
              : [{ action: 'remove' as const, scope: change.scope, path: change.path }]
          ))
          : []
        const baselineChanges = [...replacementRemovals, ...baseline.changes.values()]
        changes.push(...baselineChanges)
        authorityMessages.push(createUserMessage({
          content: baselineContent,
          source: {
            kind: 'agent-instructions',
            form: 'instructions',
            baseline: true,
            baselineIdentity: identity,
            changes: baselineChanges,
          },
        }))
        desiredBaseline = true
      }
    }
    const update = await reconcileInstructionContext(
      agent,
      resolved,
      instructionVersions,
      userGlobalFileSystem,
      {
        cwd,
        projectFileSystem,
        authorityMessages,
        scopeMessages: pending,
        includeBaselineScopes: keepVisibleBaseline,
        ...keepVisibleBaseline ? { excludedBaselineScopes } : {},
        touchedPaths,
        projectRoot,
        hosts,
        executionHost,
        signal,
      },
    )
    if (update !== undefined) {
      content.push(...update.context.content)
      /* v8 ignore next -- reconciliation constructs only agent-instructions contexts. */
      if (update.context.source.kind === 'agent-instructions') {
        changes.push(...update.context.source.changes)
      }
      applyInstructionVersionUpdates(agent.session, update.versionUpdates, instructionVersions)
    }
    if (nextPreparation !== undefined) baselinePreparations.set(agent.session, nextPreparation)
    if (content.length === 0) return undefined
    return createUserMessage({
      content,
      source: {
        kind: 'agent-instructions',
        form: 'instructions',
        ...desiredBaseline ? { baseline: true } : {},
        ...desiredBaseline ? { baselineIdentity: identity } : {},
        changes,
      },
    })
  }

  const syncInbox = (agent: Agent, claimed: readonly UserMessage[], desired: UserMessage | undefined): void => {
    const pending = agent.inbox.nextStep.filter(isAgentInstructionsMessage)
    const alreadySupplied = desired !== undefined && (
      claimed.some(message => sameContextPayload(message, desired))
      || agent.session.surface.nodes.some((seq) => {
        // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
        const event = agent.session.eventAt(seq)
        return event?.type === 'user/message' && sameContextPayload(event.data, desired)
      })
    )
    if (desired === undefined || alreadySupplied) {
      for (const message of pending) agent.inbox.remove(message.id)
      return
    }
    const reusable = pending.find(message => sameContextPayload(message, desired))
    if (reusable !== undefined) {
      for (const message of pending) {
        if (message !== reusable) agent.inbox.remove(message.id)
      }
      return
    }
    const replaced = pending[0]
    if (replaced === undefined) agent.inbox.prepend('next-step', desired)
    else agent.inbox.replace(replaced.id, desired)
    for (const message of pending.slice(1)) agent.inbox.remove(message.id)
  }

  const composeAndSync = async (
    agent: Agent,
    signal: AbortSignal,
    claimed: readonly UserMessage[],
    touches: readonly ProjectionTouch[] = [],
  ): Promise<void> => {
    const pending = agent.inbox.nextStep.filter(isAgentInstructionsMessage)
    const desired = await compose(agent, signal, claimed, pending, touches)
    signal.throwIfAborted()
    syncInbox(agent, claimed, desired)
  }

  const queueProjection = (touch: ProjectionTouch): void => {
    const { agent } = touch
    const previous = projectionTails.get(agent) ?? Promise.resolve()
    const current = previous.then(() => composeAndSync(agent, projectionLifecycle.signal, [], [touch]))
      .catch((error: unknown) => {
        if (!projectionLifecycle.signal.aborted) ctx.logger.warn('workspace instruction refresh failed: %o', error)
      })
    projectionTails.set(agent, current)
    void current.then(() => {
      if (projectionTails.get(agent) === current) projectionTails.delete(agent)
    })
  }

  const waitForProjections = async (agent: Agent): Promise<void> => {
    let projection: Promise<void> | undefined
    while ((projection = projectionTails.get(agent)) !== undefined) await projection
  }

  const stepIsOpen = (session: Session): boolean => {
    const boundary = ctx.agents.turnBoundaryOf(session)
    return boundary.openTurnStartSeq !== null
      && boundary.lastStepBoundary?.kind === 'start'
      && boundary.lastStepBoundary.seq > boundary.openTurnStartSeq
  }

  const projectTouch = (touch: ProjectionTouch): void => {
    const session = touch.agent.session
    if (!stepIsOpen(session)) {
      queueProjection(touch)
      return
    }
    const pending = stepTouches.get(session)
    if (pending === undefined) stepTouches.set(session, [touch])
    else pending.push(touch)
  }

  ctx.on('session/event', (session, event) => {
    if (event.type !== 'step/end') return
    const pending = stepTouches.get(session)
    if (pending === undefined) return
    stepTouches.delete(session)
    for (const touch of pending) queueProjection(touch)
  })

  ctx.on('agent/pre-step', async (
    { agent, messages, step, signal },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    await waitForProjections(agent)
    const pending = agent.inbox.nextStep.filter(isAgentInstructionsMessage)
    const desired = await compose(agent, signal, messages, pending)
    signal.throwIfAborted()
    // An empty first entry owns a no-step turn; keep context pending instead
    // of turning it into a standalone request. Later entries may be tool continuations.
    if (decision.kind === 'reject' || (step === 1 && decision.messages.length === 0)) {
      syncInbox(agent, messages, desired)
      return decision
    }
    // A proceeding step settles the pending context: it either enters below as
    // `desired`, or its payload is already covered by the batch, so nothing stays pending.
    for (const message of pending) agent.inbox.remove(message.id)
    if (desired === undefined || decision.messages.some(message => sameContextPayload(message, desired))) {
      return decision
    }
    // Fold the context right after the claimed batch, so the direct prompt
    // precedes it and the driver-appended runtime context follows it.
    const lastClaimedIndex = decision.messages.findLastIndex(message => messages.includes(message))
    const entered = decision.messages.toSpliced(lastClaimedIndex + 1, 0, desired)
    return { ...decision, messages: entered }
  })

  ctx.on('tools/result', (exec: ToolExecution, result: ToolExecutionResult) => {
    const touches = executionTouches.get(exec.token) ?? []
    executionTouches.delete(exec.token)
    if (!result.isError && exec.agent !== undefined && !exec.signal.aborted) {
      const ownPath = filePathFromExecution(exec)
      if (ownPath !== undefined) touches.push({ agent: exec.agent, path: ownPath, host: exec.host })
    }
    if (exec.parent !== undefined) {
      if (touches.length > 0) {
        const parentTouches = executionTouches.get(exec.parent.token)
        if (parentTouches === undefined) executionTouches.set(exec.parent.token, touches)
        else parentTouches.push(...touches)
      }
      return
    }
    for (const touch of touches) projectTouch(touch)
  })
}
