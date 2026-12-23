/**
 * Shared fixtures: a scratch directory tree, a composition with the services the plugin injects, saved
 * environments, and announced Agents.
 */
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { agentEvents } from '@deepseek-ai/dsh-agent'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createLiveSession, MemorySessionDataService, registerTestAgent, unsupportedInbox, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import type { SandboxMode } from '@deepseek-ai/dsh-sandbox'
import type { SessionHeaderMeta, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionPersistenceSnapshot } from '@deepseek-ai/dsh-session-persistence'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import SystemPrompt, { renderContextSnapshot } from '@deepseek-ai/dsh-system-prompt'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import type { DirectoryResource, Environment, EnvironmentId, Workspace } from '@deepseek-ai/dsh-workspace'
import type { EnvironmentSource } from '../src/follow.ts'
// Type-only: declares the `environment/change` Session event.
import type {} from '../src/index.ts'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'

const cleanups: Array<() => Promise<unknown>> = []

/** Run every registered teardown, newest first. */
export async function cleanup(): Promise<void> {
  for (const task of cleanups.splice(0).reverse()) await task()
}

/**
 * A private physical directory with the named subdirectories.
 * @param names - relative directories to create below it.
 */
export async function scratch(...names: string[]): Promise<string> {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'dsh-session-environment-')))
  cleanups.push(() => rm(base, { recursive: true, force: true }))
  for (const name of names) await mkdir(join(base, name), { recursive: true })
  return base
}

/**
 * The services the plugin injects, without the plugin.
 * @param base - fallback workspace root and filesystem base.
 * @param mode - deployment file-sandbox mode.
 */
export async function compose(base: string, mode: SandboxMode = 'workspace-write'): Promise<Context> {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(LocalFileSystem, { cwd: base })
  await ctx.plugin(SandboxPolicyService, { mode, workspaceRoot: base })
  return ctx
}

/**
 * Mount the real workspace registry over an in-memory medium and no stored Session.
 * @param ctx - composition that receives `ctx.workspaceRegistry`.
 */
export async function mountRegistry(ctx: Context): Promise<void> {
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend())
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  ctx.provide('sessionPersistence', { list: async (): Promise<SessionPersistenceSnapshot[]> => [] } as never)
  await ctx.plugin(WorkspaceRegistry)
}

/**
 * Directory resources for the given paths, in order.
 * @param paths - directory paths; the first is the main directory.
 */
export function directories(...paths: string[]): DirectoryResource[] {
  return paths.map(path => ({ kind: 'dir', path }))
}

/** Saved environments that a test stores directly, with the reads the plugin makes of a workspace registry. */
export interface SavedEnvironments {
  /** What the plugin reads. */
  readonly source: EnvironmentSource
  /**
   * Store or replace one environment. The real registry stores only existing physical directories; this one
   * stores any path, as a record does whose directory changed after it was stored.
   * @param paths - its directories; the first is its main directory.
   */
  store(id: string, paths: readonly string[]): Environment
  /** Remove one environment, as the deletion of its workspace does. */
  remove(id: string): void
  /** Make a workspace whose default environment is `environmentId` account a Session. */
  account(sessionId: string, environmentId: string): void
}

/** Saved environments held in memory. */
export function savedEnvironments(): SavedEnvironments {
  const stored = new Map<string, Environment>()
  const owners = new Map<string, EnvironmentId>()
  const get = (id: EnvironmentId): Environment | undefined => stored.get(id)
  const require = (id: EnvironmentId): Environment => {
    const environment = get(id)
    if (environment === undefined) throw new Error(`environment ${JSON.stringify(id)} is not stored`)
    return environment
  }
  return {
    source: {
      environments: {
        get,
        require,
        mainDirectory: id => require(id).resources[0].path,
        setResources: () => Promise.reject(new Error('the plugin writes no environment')),
        unavailable: () => Promise.reject(new Error('the plugin asks the registry about no directory')),
      },
      resolveBySession: (sessionId) => {
        const defaultEnvironmentId = owners.get(sessionId)
        return defaultEnvironmentId === undefined ? undefined : { defaultEnvironmentId } as Workspace
      },
    },
    store(id, paths) {
      const [main, ...rest] = directories(...paths)
      if (main === undefined) throw new Error('an environment needs at least one directory')
      const environment: Environment = {
        id: brandString<EnvironmentId>(id),
        resources: [main, ...rest],
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      }
      stored.set(id, environment)
      return environment
    },
    remove: (id) => { stored.delete(id) },
    account: (sessionId, environmentId) => { owners.set(sessionId, brandString<EnvironmentId>(environmentId)) },
  }
}

/**
 * Serve saved environments to a composition as its workspace registry.
 * @param ctx - composition that receives `ctx.workspaceRegistry`.
 */
export function mountEnvironments(ctx: Context): SavedEnvironments {
  const environments = savedEnvironments()
  ctx.provide('workspaceRegistry', environments.source as never)
  return environments
}

/**
 * An Agent whose Session started in `cwd`, announced through the Agent registry.
 * @param environment - the saved environment the Session's log names before the Agent exists; omitted records none.
 * @param lineage - header fields that name the Session's creator or source; omitted for an ordinary Session.
 */
export async function announced(
  ctx: Context, cwd: string | undefined, name: string, environment?: string,
  lineage: Pick<SessionHeaderMeta, 'origin' | 'parentSession'> = {},
): Promise<{ agent: Agent; dispose: () => Promise<void> }> {
  const scope = ctx.plugin(() => {})
  const id = brandString<SessionId>(name)
  const session = await createLiveSession(ctx, { id, meta: { ...cwd === undefined ? {} : { cwd }, ...lineage } })
  if (environment !== undefined) session.append('environment/change', { id: environment })
  const agent: Agent = {
    id, session, options: {}, status: 'idle', ctx: scope.ctx, model: unsupportedModel(), inbox: unsupportedInbox(),
    send() {}, followup() {}, steer() {}, inject() {}, cancel() {}, wake() {},
    whenIdle: async () => {}, runMaintenance: task => task(new AbortController().signal),
  }
  const registration = registerTestAgent(ctx, agent)
  await registration
  return { agent, dispose: async () => { await registration() } }
}

/**
 * Propose one step of an Agent, as the loop does before each model request.
 * @param step - 1 for the first step of a turn.
 * @param signal - the turn's cancellation.
 */
export async function proposeStep(
  ctx: Context, agent: Agent, step: number, signal = new AbortController().signal,
): Promise<PreStepDecision> {
  return await agentEvents(ctx, agent).waterfall(
    'agent/pre-step',
    { modelSelection: { provider: 'mock', model: 'mock' }, messages: [], turn: 1, step, signal },
    () => Promise.resolve({ kind: 'enter' as const, messages: [] }),
  )
}

/** The directories a Session's policy grants beyond its workspace root. */
export function extraRoots(ctx: Context, agent: Agent): readonly string[] | undefined {
  return ctx.sandboxPolicy.resolve({ session: agent.session }).additionalWritableRoots
}

/** The model context of an Agent, as its next request would carry it. */
export async function contextOf(ctx: Context, agent: Agent): Promise<string> {
  return renderContextSnapshot(await ctx.systemPrompt.assemble({ agent, scope: agent }))
}

/** Every `environment/change` an Agent's Session holds, in order. */
export function recordsOf(agent: Agent): unknown[] {
  return agent.session.snapshotEvents().flatMap(event => event.type === 'environment/change' ? [event.data] : [])
}
