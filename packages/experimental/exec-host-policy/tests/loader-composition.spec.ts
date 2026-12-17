/**
 * Real Loader composition: a cordis.yml with this plugin's row beside the native root row, the
 * file tools and a local execution-host provider whose daemon runs in its own process and directory.
 */
import { mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { createDetachedSession, registerScopedAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import ExecHostRegistry from '@deepseek-ai/dsh-exec-host'
import * as LocalExecHost from '@deepseek-ai/dsh-exec-host-local'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import LlmRuntime, { LlmAdapter, ToolCallId, type GenerateOptions, type LlmModelInfo, type LlmResolvedModelInfo, type StreamChunk } from '@deepseek-ai/dsh-llm'
import LocalSandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import type { SessionId } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import LocalSubprocess from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as ToolFs from '@deepseek-ai/dsh-tool-fs'
import * as NativeRoot from '@deepseek-ai/dsh-tool-registry-native'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
import LocalBashExecutor from '@deepseek-ai/dsh-bash-local'
import * as ShellEnv from '@deepseek-ai/dsh-shell-env'
import * as ToolBash from '@deepseek-ai/dsh-tool-bash'
import * as ToolFsSearch from '@deepseek-ai/dsh-tool-fs-search'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import * as ExecHostPolicy from '../src/index.ts'
import type { AllowedHost } from '../src/index.ts'

const daemon = fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-exec-host/src/daemon-entry.ts'))

/** 1x1 red PNG. */
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64')

/** Model catalog with one image-capable route, which `read_image` requires; the test never streams. */
class VisionAdapter extends LlmAdapter {
  override listModels(): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider: 'visual', id: 'vision-model', name: 'Vision', inputModalities: ['text', 'image'] }])
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, inputModalities: ['text', 'image'] })
  }

  override stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    throw new Error('the composition test never streams')
  }
}

/** Registers the vision route. */
const vision = {
  name: 'test-vision',
  inject: ['llm'],
  apply(ctx: Context) {
    ctx.effect(() => ctx.llm.registerAdapter(['visual'], new VisionAdapter()))
  },
}

/** A tool that touches no machine, so it runs under any host selection. */
const independent = {
  name: 'test-independent',
  inject: ['tools'],
  apply(ctx: Context) {
    ctx.tools.register(defineTool({
      name: 'note_down', description: 'Notes a thought.', parameters: {}, host: 'independent',
      output: { schema: { type: 'null' }, render: () => [{ type: 'text', text: 'noted' }] },
      execute: (_args, exec) => {
        independentHosts.push(exec.host)
        return Promise.resolve(null)
      },
    }))
  },
}
const independentHosts: unknown[] = []

/** A tool without execution-host support. */
const localOnly = {
  name: 'test-local-only',
  inject: ['tools'],
  apply(ctx: Context) {
    ctx.tools.register(defineTool({
      name: 'local_only', description: 'Runs on this machine only.', parameters: {},
      output: { schema: { type: 'null' }, render: () => [{ type: 'text', text: 'ran' }] },
      execute: () => Promise.resolve(null),
    }))
  },
}

let context: Context | undefined
let root: string | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
  independentHosts.length = 0
})

interface Booted {
  readonly ctx: Context
  readonly local: string
  readonly remote: string
}

/**
 * Boot this plugin's row through the Loader over a local native root.
 * @param options - style of the plugin row, and execution hosts to register beside `build`.
 * @returns the context and the two directories the composition uses.
 */
async function boot(options: { style?: 'switch' | 'parameter' | 'prefix'; extraHosts?: readonly string[] } = {}): Promise<Booted> {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-exec-host-policy-loader-')))
  const local = join(root, 'local')
  const remote = join(root, 'remote')
  const { mkdir } = await import('node:fs/promises')
  await mkdir(local)
  await mkdir(remote)
  const extra = (options.extraHosts ?? []).flatMap(handle => [
    '- name: cordis:exec-host-local', '  config:', `    ${JSON.stringify({ handle, displayName: handle, cwd: remote, daemon })}`,
  ])
  const modules = {
    'session-data': PersistedSessionDataService, 'session-projection': SessionProjectionRegistry, 'system-prompt': SystemPrompt,
    tools: ToolRuntime, agent: AgentRegistry,
    'fs-local': LocalFileSystem, 'working-directory': WorkingDirectory, 'tool-fs': ToolFs,
    subprocess: LocalSubprocess, sandbox: LocalSandbox, 'sandbox-policy': SandboxPolicy,
    'exec-host': ExecHostRegistry, 'exec-host-local': LocalExecHost,
    'tool-registry-native': NativeRoot, 'exec-host-policy': ExecHostPolicy, 'local-only': localOnly,
    llm: LlmRuntime, vision, attachments: LocalAttachmentStore, 'tool-fs-search': ToolFsSearch,
    'shell-env': ShellEnv, 'bash-local': LocalBashExecutor, 'tool-bash': ToolBash, independent,
    jobs: LocalJobRegistry, 'tool-jobs': ToolJobs,
  }
  const file = join(root, 'cordis.yml')
  await writeFile(file, [
    '- name: cordis:session-data',
    '- name: cordis:session-projection',
    '- name: cordis:system-prompt', '  config:', "    personaPrefix: ''",
    '- name: cordis:tools',
    '- name: cordis:agent',
    '- name: cordis:llm', '- name: cordis:vision',
    '- name: cordis:attachments', '  config:', `    dshHome: ${JSON.stringify(join(root, 'home'))}`,
    '- name: cordis:fs-local', '  config:', `    cwd: ${JSON.stringify(local)}`,
    '- name: cordis:working-directory', '  config:', `    defaultDirectory: ${JSON.stringify(local)}`,
    '- name: cordis:tool-fs',
    '- name: cordis:subprocess', '- name: cordis:sandbox',
    '- name: cordis:sandbox-policy', '  config:', '    mode: danger-full-access',
    '- name: cordis:exec-host',
    '- name: cordis:exec-host-local', '  config:', `    ${JSON.stringify({ handle: 'build', displayName: 'Build box', cwd: remote, daemon })}`,
    ...extra,
    '- name: cordis:tool-registry-native',
    // The style applies to the root the row above selects, including after it reloads.
    '- name: cordis:exec-host-policy', ...options.style === undefined ? [] : ['  config:', `    style: ${options.style}`],
    '- name: cordis:local-only',
    '- name: cordis:independent',
    '- name: cordis:tool-fs-search', '  config:', '    sampleOverCapGlobResults: false',
    '- name: cordis:jobs', '  config:', '    pumpPollMs: 25', '- name: cordis:tool-jobs',
    '- name: cordis:shell-env', '- name: cordis:bash-local', '  config:', '    timeoutMs: 20000', '- name: cordis:tool-bash',
  ].join('\n') + '\n')
  const ctx = new Context()
  context = ctx
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  Object.assign(ctx.loader.builtins, modules)
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(file).href } })
  await ctx.loader.await()
  for (const entry of ctx.loader.entries()) await entry.fiber?.await()
  return { ctx, local, remote }
}

/**
 * Register an Agent whose Session may use the given machines.
 * @param hosts - the Session's allowed hosts; this machine and the build host when omitted, so its model can switch between them.
 */
async function agent(ctx: Context, remote: string, hosts?: readonly AllowedHost[]): Promise<Agent> {
  const session = await createDetachedSession(ctx, { id: brandString<SessionId>('exec-host-policy-loader') })
  ctx.execHostPolicy.setAllowedHosts(session, hosts ?? [{ kind: 'local' }, { kind: 'exec-host', id: 'build', cwd: remote }])
  return await registerScopedAgent(ctx, session, { provider: 'visual', model: 'vision-model' })
}

let nextCall = 0

/** Run model calls as one batch through the selected root, as the agent loop does. */
async function run(ctx: Context, owner: Agent, name: string, args: Record<string, unknown>) {
  const { results } = await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: ToolCallId(`call-${++nextCall}`), name, arguments: JSON.stringify(args) }],
    signal: new AbortController().signal, agent: owner,
  })
  const result = results[0]!.result
  return { result, text: result.content.map(block => block.type === 'text' ? block.text : '').join('') }
}

const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false)

/** Whether a process, or with a negative id a process group, still exists on this machine. */
function running(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
    throw error
  }
}

/** The background job id a `bash` start reports. */
function startedJob(text: string): string {
  const id = /^started background job (\S+)$/.exec(text)?.[1]
  if (id === undefined) throw new Error(`not a background start: ${text}`)
  return id
}

/** Read a job's output once it has settled, waiting through `job_output` as the model does. */
async function settled(ctx: Context, owner: Agent, jobId: string): Promise<string> {
  return (await run(ctx, owner, 'job_output', { job_id: jobId, wait: true, timeout_ms: 20_000 })).text
}

/** Every file under a directory, by relative path, with its bytes. */
async function snapshot(directory: string): Promise<Record<string, string>> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true })
  const files = entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name))
  return Object.fromEntries(await Promise.all(files.map(async file => [file.slice(directory.length + 1), (await readFile(file)).toString('base64')] as const)))
}

/** Same relative paths with different contents on each machine, plus files only the remote one has. */
async function fixtures(local: string, remote: string): Promise<void> {
  const { mkdir } = await import('node:fs/promises')
  for (const [directory, label] of [[local, 'local'], [remote, 'remote']] as const) {
    await mkdir(join(directory, 'sub'))
    await writeFile(join(directory, 'note.txt'), `${label} note\n`)
    await writeFile(join(directory, 'sub', 'find.txt'), `needle ${label}\n`)
  }
  await writeFile(join(remote, 'remote-only.txt'), 'only remote\nsecond line\n')
  await writeFile(join(remote, 'doomed.txt'), 'delete me\n')
  await writeFile(join(remote, 'red.png'), PNG_1X1)
}

describe('tool execution hosts through real Loader composition', () => {
  it('runs read, write and edit on the selected host, refuses other tools there, and returns to this machine', async () => {
    const { ctx, local, remote } = await boot()
    const owner = await agent(ctx, remote)
    expect(ctx.tools.getAll().map(tool => tool.name)).toEqual(expect.arrayContaining(['read', 'write', 'edit', 'list_host', 'change_host', 'local_only']))

    const listed = await run(ctx, owner, 'list_host', {})
    expect(listed.text).toBe('Available hosts:\n"local" ("Local machine")\n"build" ("Build box")')
    const selected = await run(ctx, owner, 'change_host', { host: 'build' })
    expect(selected.text).toBe(`Tool calls now run on "build" (Build box) in ${JSON.stringify(remote)}.`)
    const prompt = await ctx.systemPrompt.assemble({ agent: owner, scope: owner, session: owner.session })
    expect(prompt.contexts.find(entry => entry.name === 'exec-host-policy:current')?.text).toContain(`on host "build" (Build box) in directory ${JSON.stringify(remote)}`)

    const written = await run(ctx, owner, 'write', { file_path: 'note.txt', content: 'one\ntwo\n' })
    expect(written.result.isError).toBe(false)
    expect(await readFile(join(remote, 'note.txt'), 'utf8')).toBe('one\ntwo\n')
    expect(await exists(join(local, 'note.txt'))).toBe(false)

    const read = await run(ctx, owner, 'read', { file_path: 'note.txt' })
    expect(read.result.isError).toBe(false)
    expect(read.text).toContain('two')

    const edited = await run(ctx, owner, 'edit', { file_path: 'note.txt', old_string: 'two', new_string: 'three' })
    expect(edited.result.isError).toBe(false)
    expect(await readFile(join(remote, 'note.txt'), 'utf8')).toBe('one\nthree\n')

    const refused = await run(ctx, owner, 'local_only', {})
    expect(refused.result.isError && refused.result.error.info).toEqual({ name: 'HostUnsupportedError', code: 'HOST_UNSUPPORTED' })

    const back = await run(ctx, owner, 'change_host', { host: 'local' })
    expect(back.text).toBe('Tool calls now run on "local" (Local machine) in the working directory.')
    expect((await run(ctx, owner, 'local_only', {})).result.isError).toBe(false)
    const localWrite = await run(ctx, owner, 'write', { file_path: 'note.txt', content: 'local\n' })
    expect(localWrite.result.isError).toBe(false)
    expect(await readFile(join(local, 'note.txt'), 'utf8')).toBe('local\n')
    expect(await readFile(join(remote, 'note.txt'), 'utf8')).toBe('one\nthree\n')
    // Each selection keeps the local working directory, which the working-directory service still reports.
    expect(owner.session.snapshotEvents().filter(event => event.type === 'workspace-root/change').map(event => event.data))
      .toEqual([{ cwd: local, host: { id: 'build', cwd: remote } }, { cwd: local }])
    expect(ctx.workingDirectory.get(owner.session)).toBe(local)
  }, 30_000)

  it('refuses a call on this machine for a Session that may use the build host alone, before policy listeners run', async () => {
    const { ctx, local, remote } = await boot()
    const build: AllowedHost = { kind: 'exec-host', id: 'build', cwd: remote }
    const owner = await agent(ctx, remote, [build])
    const policed: string[] = []
    ctx.on('tools/pre-execute', (exec, next) => { policed.push(exec.name); return next() })
    // One machine leaves the model nothing to switch to.
    expect(ctx.tools.get('list_host', owner)).toBeUndefined()
    expect(ctx.tools.get('change_host', owner)).toBeUndefined()

    const refused = await run(ctx, owner, 'write', { file_path: 'note.txt', content: 'never\n' })
    expect(refused.result.isError && refused.result.error.info).toEqual({ name: 'HostNotAllowedError', code: 'HOST_NOT_ALLOWED' })
    expect(refused.text).toBe('Error: Tool calls of this session cannot run on the local machine, host "local". Allowed hosts: "build".')
    expect(policed).toEqual([])
    expect(await exists(join(local, 'note.txt'))).toBe(false)

    ctx.execHostPolicy.setCurrentHost(owner.session, build)
    expect((await run(ctx, owner, 'write', { file_path: 'note.txt', content: 'remote\n' })).result.isError).toBe(false)
    expect(policed).toEqual(['write'])
    expect(await readFile(join(remote, 'note.txt'), 'utf8')).toBe('remote\n')
    expect(await exists(join(local, 'note.txt'))).toBe(false)
  }, 30_000)

  it('runs a background command on the selected host and stops it there after the Session switched back', async () => {
    const { ctx, local, remote } = await boot()
    const owner = await agent(ctx, remote)
    expect((await run(ctx, owner, 'change_host', { host: 'build' })).result.isError).toBe(false)

    const exited = await run(ctx, owner, 'bash', {
      command: 'sleep 0.2; echo value-42; echo warn >&2; exit 7', description: 'Print a value', run_in_background: true,
    })
    expect(exited.result.isError).toBe(false)
    const exitedId = startedJob(exited.text)
    expect(await settled(ctx, owner, exitedId)).toBe('value-42\n[stderr]\nwarn\n[status: completed, exit code: 7]')

    const long = await run(ctx, owner, 'bash', {
      command: 'sleep 30 & echo $$ $! > pids; wait', description: 'Hold a process group', run_in_background: true,
    })
    const longId = startedJob(long.text)
    const pids = join(remote, 'pids')
    const [group, child] = await vi.waitFor(async () => {
      const written = await readFile(pids, 'utf8')
      expect(written).toMatch(/^\d+ \d+\n$/)
      return written.trim().split(' ').map(Number) as [number, number]
    }, { timeout: 10_000, interval: 25 })
    expect(running(-group)).toBe(true)
    // The Session's following calls run on this machine; the job stays on the host it started on.
    expect((await run(ctx, owner, 'change_host', { host: 'local' })).result.isError).toBe(false)
    expect((await run(ctx, owner, 'bash', { command: 'pwd', description: 'Show the directory' })).text).toContain(local)
    expect((await run(ctx, owner, 'job_kill', { job_id: longId })).text).toBe(`requested cancellation of job ${longId}`)
    expect(await settled(ctx, owner, longId)).toBe('(no new output)\n[status: killed, stopped on host "build"]')
    expect(running(-group)).toBe(false)
    expect(running(child)).toBe(false)
    expect(await exists(join(local, 'pids'))).toBe(false)
  }, 60_000)

  it('keeps calls on the selected host across a reload of the root plugin, and refuses calls while it is unloaded', async () => {
    const { ctx, local, remote } = await boot()
    const owner = await agent(ctx, remote)
    const rootRow = [...ctx.loader.entries()].find(entry => entry.options.name === 'cordis:tool-registry-native')!
    await rootRow.update({ disabled: true })
    // Without its base root the scope is unavailable; calls never fall back to local tools.
    await expect(run(ctx, owner, 'write', { file_path: 'gap.txt', content: 'gap\n' })).rejects.toMatchObject({ code: 'TOOL_REGISTRY_UNAVAILABLE' })
    expect(await exists(join(local, 'gap.txt'))).toBe(false)
    await rootRow.update({ disabled: false })
    expect((await run(ctx, owner, 'change_host', { host: 'build' })).result.isError).toBe(false)
    expect((await run(ctx, owner, 'write', { file_path: 'note.txt', content: 'after reload\n' })).result.isError).toBe(false)
    expect(await readFile(join(remote, 'note.txt'), 'utf8')).toBe('after reload\n')
    expect(await exists(join(local, 'note.txt'))).toBe(false)
    expect((await run(ctx, owner, 'read', { file_path: 'note.txt' })).text).toContain('after reload')
    expect((await run(ctx, owner, 'local_only', {})).result.isError).toBe(true)
  }, 30_000)

  it('runs every supported tool against the remote copy, leaves the local copy byte for byte, and refuses unsupported tools', async () => {
    const { ctx, local, remote } = await boot()
    await fixtures(local, remote)
    const before = await snapshot(local)
    const owner = await agent(ctx, remote)
    expect((await run(ctx, owner, 'change_host', { host: 'build' })).result.isError).toBe(false)

    expect((await run(ctx, owner, 'read', { file_path: 'note.txt' })).text).toContain('remote note')
    const image = await run(ctx, owner, 'read_image', { file_path: 'red.png' })
    expect(image.result.isError).toBe(false)
    expect(image.result.content.some(block => block.type === 'image')).toBe(true)
    expect((await run(ctx, owner, 'write', { file_path: 'created.txt', content: 'created remotely\n' })).result.isError).toBe(false)
    expect((await run(ctx, owner, 'edit', { file_path: 'note.txt', old_string: 'remote note', new_string: 'remote edited' })).result.isError).toBe(false)
    const patch = [
      '*** Begin Patch',
      '*** Add File: added.txt', '+added remotely',
      '*** Update File: remote-only.txt', '*** Move to: moved.txt', '@@', ' only remote', '-second line', '+patched line',
      '*** Delete File: doomed.txt',
      '*** End Patch',
    ].join('\n')
    const patched = await run(ctx, owner, 'apply_patch', { input: patch })
    expect(patched.result.isError).toBe(false)

    const globbed = await run(ctx, owner, 'glob', { pattern: '**/*.txt' })
    expect(globbed.text).toContain('moved.txt')
    expect(globbed.text).toContain('created.txt')
    expect(globbed.text).not.toContain('doomed.txt')
    const grepped = await run(ctx, owner, 'grep', { pattern: 'needle' })
    expect(grepped.text).toContain('needle remote')
    expect(grepped.text).not.toContain('needle local')
    const shell = await run(ctx, owner, 'bash', { command: 'cat note.txt && ls && pwd', description: 'Inspect the remote directory' })
    expect(shell.result.isError).toBe(false)
    expect(shell.text).toContain('remote edited')
    expect(shell.text).toContain('moved.txt')
    expect(shell.text).toContain(remote)

    const refused = await run(ctx, owner, 'local_only', {})
    expect(refused.result.isError && refused.result.error.info).toEqual({ name: 'HostUnsupportedError', code: 'HOST_UNSUPPORTED' })
    expect((await run(ctx, owner, 'note_down', {})).result.isError).toBe(false)
    expect(independentHosts).toEqual([undefined])

    expect(await readFile(join(remote, 'note.txt'), 'utf8')).toBe('remote edited\n')
    expect(await readFile(join(remote, 'created.txt'), 'utf8')).toBe('created remotely\n')
    expect(await readFile(join(remote, 'added.txt'), 'utf8')).toBe('added remotely\n')
    expect(await readFile(join(remote, 'moved.txt'), 'utf8')).toBe('only remote\npatched line\n')
    expect(await exists(join(remote, 'remote-only.txt'))).toBe(false)
    expect(await exists(join(remote, 'doomed.txt'))).toBe(false)
    expect(await snapshot(local)).toEqual(before)

    expect((await run(ctx, owner, 'change_host', { host: 'local' })).result.isError).toBe(false)
    expect((await run(ctx, owner, 'read', { file_path: 'note.txt' })).text).toContain('local note')
    expect((await run(ctx, owner, 'grep', { pattern: 'needle' })).text).toContain('needle local')
    expect((await run(ctx, owner, 'bash', { command: 'cat note.txt', description: 'Read the local note' })).text).toContain('local note')
    expect((await run(ctx, owner, 'local_only', {})).result.isError).toBe(false)
    expect(await snapshot(local)).toEqual(before)
  }, 60_000)

  it('refuses a load whose prefixed names collide for execution hosts that no Session may use', async () => {
    // The two handles normalize to one prefix. No Session lists either host, so the collision is visible only if the
    // load validates every registered host rather than the local machine alone. Rows load concurrently, so the
    // message names them in either order.
    const named = /^execution hosts "(a\.b|a_b)" and "(a\.b|a_b)" both name their tools "a_b_<tool>"; change one execution host's handle$/
    await expect(boot({ style: 'prefix', extraHosts: ['a.b', 'a_b'] })).rejects.toThrow(named)
  })
})
