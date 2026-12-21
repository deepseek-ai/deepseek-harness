import { execFile } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createDetachedSession, unsupportedModel, unsupportedInbox, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import SandboxProvider from '@deepseek-ai/dsh-sandbox'
import type { ConfinedArgv, SandboxMode, SandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import LocalSandbox from '@deepseek-ai/dsh-sandbox-local'
import { type SessionEvent, type SessionHeader, type SessionId, SessionLogOffset, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import WorkingDirectoryService from '@deepseek-ai/dsh-working-directory'
import WorktreeService from '../src/index.ts'
import type { Config } from '../src/index.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

const execute = promisify(execFile)

export async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await execute('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '', GIT_CONFIG_PARAMETERS: '', GIT_CONFIG_COUNT: '0', GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined },
  })
  return result.stdout.trim()
}

/** Unconfined fixtures must never accidentally exercise the confined branch. */
export class UnusedSandbox extends SandboxProvider {
  async confine(_argv: readonly string[], _policy: SandboxPolicy): Promise<ConfinedArgv> {
    throw new Error('unexpected confinement in a danger-full-access fixture')
  }
}

/**
 * An Agent around a constructed Session.
 * @param ctx - context with the session data service.
 * @param cwd - directory the Session's header names.
 * @param name - Session and Agent identity.
 * @param inherited - events the Session inherits from the Session it forks; none for a Session that forks nothing.
 * @returns the Agent, which no registry holds yet.
 */
async function stubAgent(ctx: Context, cwd: string, name: string, inherited: readonly SessionEvent[] = []): Promise<Agent> {
  const scope = ctx.plugin(() => {})
  const id = brandString<SessionId>(name)
  const isSeeded = inherited.length > 0
  const header: SessionHeader = { version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded, cwd }
  const session = await createDetachedSession(ctx, {
    id, seed: inherited, header, ...isSeeded ? { inheritedEventCount: SessionLogOffset(inherited.length) } : {},
  })
  return {
    id, session, options: {}, status: 'idle', ctx: scope.ctx, model: unsupportedModel(),
    inbox: unsupportedInbox(),
    send() {}, followup() {}, steer() {}, inject() {}, wake() {}, cancel() {},
    whenIdle: async () => {}, runMaintenance: task => task(new AbortController().signal),
  }
}

/**
 * An Agent around a constructed Session. Registration starts but is not awaited;
 * use {@link announcedAgent} when creation listeners must have finished.
 */
export async function testAgent(ctx: Context, cwd: string, name = 'worktree-test'): Promise<Agent> {
  const agent = await stubAgent(ctx, cwd, name)
  void registerTestAgent(ctx, agent)
  return agent
}

/** An Agent whose registration and creation listeners have finished, the linked-worktree grant's first read of `cwd` among them. */
export async function announcedAgent(ctx: Context, cwd: string, name = 'worktree-test'): Promise<Agent> {
  const agent = await stubAgent(ctx, cwd, name)
  await registerTestAgent(ctx, agent)
  return agent
}

/**
 * An Agent over a fork of another Agent's Session: its log starts with the events that Session holds, as inherited
 * events, so it works in the directory the source works in.
 * @param ctx - context with the session data service.
 * @param cwd - directory the fork's header names.
 * @param source - Agent whose Session is forked; it must hold at least one event.
 * @param name - Session and Agent identity of the fork.
 * @returns the announced Agent of the fork.
 */
export async function forkedAgent(ctx: Context, cwd: string, source: Agent, name = 'worktree-fork'): Promise<Agent> {
  const agent = await stubAgent(ctx, cwd, name, source.session.snapshotEvents())
  await registerTestAgent(ctx, agent)
  return agent
}

/**
 * An Agent whose Session's tool calls run on `host`, as a selection records them.
 * @param ctx - context with the session projections.
 * @param cwd - the Session's local directory.
 * @param host - execution host the tool calls run on.
 * @param name - Session and Agent identity.
 * @returns the announced Agent, once its selection is recorded.
 */
export async function hostedAgent(ctx: Context, cwd: string, host: { readonly id: string; readonly cwd: string }, name = 'worktree-test'): Promise<Agent> {
  const agent = await stubAgent(ctx, cwd, name)
  agent.session.append('workspace-root/change', { cwd, host })
  await registerTestAgent(ctx, agent)
  return agent
}

export async function repository(parent = tmpdir()): Promise<string> {
  const path = await realpath(await mkdtemp(join(parent, 'dsh-worktree-')))
  try {
    await git(path, 'init', '-b', 'main')
    await git(path, 'config', 'core.autocrlf', 'false')
    await git(path, 'config', 'user.name', 'Worktree fixture')
    await git(path, 'config', 'user.email', 'worktree@example.invalid')
    await git(path, 'config', 'commit.gpgSign', 'false')
    await writeFile(join(path, 'tracked.txt'), 'initial\n')
    await git(path, 'add', 'tracked.txt')
    await git(path, 'commit', '-m', 'initial')
    return path
  } catch (error) {
    await rm(path, { recursive: true, force: true })
    throw error
  }
}

/** Plugin config as the schema accepts it: the volatile `retainOnArchive` is given as its plain value. */
export type HarnessConfig = Omit<Config, 'retainOnArchive'> & { retainOnArchive?: boolean }

export async function harness(root: string, config: HarnessConfig = {}, mode: SandboxMode = 'danger-full-access'): Promise<Context> {
  const ctx = new Context()
  try {
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(LocalFileSystem, { cwd: root })
    await ctx.plugin(LocalSubprocessRuntime)
    if (mode === 'danger-full-access') await ctx.plugin(UnusedSandbox)
    else await ctx.plugin(LocalSandbox)
    await ctx.plugin(SandboxPolicyService, { mode, workspaceRoot: root })
    await ctx.plugin(WorkingDirectoryService)
    await ctx.plugin(WorktreeService, config)
    return ctx
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
}

export async function contents(path: string): Promise<string> {
  return readFile(path, 'utf8')
}

/**
 * Create a filter whose file marker and transformed output reveal its execution.
 * @param root - the owning test's private repository directory.
 * @param processFilter - fail the process-filter handshake instead of transforming stdin.
 * @returns a Git shell command and the marker it writes.
 */
export async function filterCommand(root: string, processFilter = false): Promise<{ command: string; marker: string }> {
  const script = join(root, 'filter.cjs')
  const marker = join(root, 'filter-executed')
  await writeFile(script, `
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(marker)}, 'executed\\n');
${processFilter ? 'process.exit(1);' : "process.stdout.write('filtered\\n' + fs.readFileSync(0, 'utf8'));"}
`)
  const quoted = (value: string) => `'${value.replaceAll('\\', '/').replaceAll("'", "'\\''")}'`
  return { command: `${quoted(process.execPath)} ${quoted(script)}`, marker }
}
