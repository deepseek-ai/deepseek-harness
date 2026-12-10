/** Shared fixtures: a scratch directory tree, a composition with the policy and directory services, and announced Agents. */
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { agentEvents } from '@deepseek-ai/dsh-agent'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createLiveSession, MemorySessionDataService, unsupportedInbox, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import type { SandboxMode } from '@deepseek-ai/dsh-sandbox'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionPersistenceSnapshot } from '@deepseek-ai/dsh-session-persistence'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import SystemPrompt, { renderContextSnapshot } from '@deepseek-ai/dsh-system-prompt'
import WorkingDirectoryService from '@deepseek-ai/dsh-working-directory'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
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
  await ctx.plugin(WorkingDirectoryService)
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

/** The environment id the fixtures record. */
export const ENV = 'env-fixture'

/**
 * An Agent whose Session started in `cwd`, announced through the Agent registry.
 * @param roots - other directories the Session's log records before the Agent exists; omitted records nothing.
 */
export async function announced(
  ctx: Context, cwd: string | undefined, name: string, roots?: readonly string[],
): Promise<{ agent: Agent; dispose: () => Promise<void> }> {
  const scope = ctx.plugin(() => {})
  const id = brandString<SessionId>(name)
  const session = await createLiveSession(ctx, { id, ...cwd === undefined ? {} : { meta: { cwd } } })
  if (roots !== undefined) ctx.workingDirectory.setEnvironment(session, { id: ENV, additionalRoots: roots })
  const agent: Agent = {
    id, session, options: {}, status: 'idle', ctx: scope.ctx, model: unsupportedModel(), inbox: unsupportedInbox(),
    send() {}, followup() {}, steer() {}, inject() {}, cancel() {},
    whenIdle: async () => {}, runMaintenance: task => task(new AbortController().signal),
  }
  const registration = ctx.agents.register(agent)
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

/** Every `workspace-root/change` an Agent's Session holds, in order. */
export function changesOf(agent: Agent): unknown[] {
  return agent.session.snapshotEvents().flatMap(event => event.type === 'workspace-root/change' ? [event.data] : [])
}
