import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, readFile, symlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolCallId, type ToolCallBlock } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition, ToolHostId } from '@deepseek-ai/dsh-tools'
import { allCallsSafe, READ_ONLY_TOOLS, WRITE_TOOLS } from '../src/safe-calls.ts'
import { mountHarness, type Harness } from './fixtures/harness.ts'

const harnesses: Harness[] = []
afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.dispose()
})

async function setup(): Promise<{ h: Harness; agent: Agent; safe: (...calls: [string, unknown][]) => Promise<boolean> }> {
  const h = await mountHarness()
  harnesses.push(h)
  const agent = await h.agent('safe-calls', { auto: false })
  const safe = (...calls: [string, unknown][]): Promise<boolean> => {
    const blocks = calls.map(([name, args], index): ToolCallBlock => ({
      type: 'tool-call',
      id: ToolCallId(`c${index}`),
      name,
      arguments: typeof args === 'string' ? args : JSON.stringify(args),
    }))
    return allCallsSafe(h.ctx, agent, blocks, new AbortController().signal)
  }
  return { h, agent, safe }
}

function patch(...lines: string[]): string {
  return ['*** Begin Patch', ...lines, '*** End Patch'].join('\n')
}

describe('safe calls', () => {
  it('treats read-only tools as safe on any path, and with empty arguments', async () => {
    const { safe } = await setup()
    expect(await safe(['read', { file_path: '/etc/passwd' }], ['grep', { pattern: 'x', path: '/' }], ['todo_write', ''])).toBe(true)
    expect(await safe()).toBe(true)
  })

  it('never treats an escalation request, an unlisted tool, or invalid arguments as safe', async () => {
    const { safe } = await setup()
    expect(await safe(['read', { file_path: 'a', sandbox_permissions: 'danger-full-access' }])).toBe(false)
    expect(await safe(['write', { file_path: 'a', sandbox_permissions: 'workspace-write' }])).toBe(false)
    for (const name of ['bash', 'pwsh', 'terminal_send', 'run_code', 'web_fetch', 'subagent', 'workflow', 'mcp__x__y']) {
      expect(await safe(['read', {}], [name, {}]), name).toBe(false)
    }
    expect(await safe(['read', '{not json'])).toBe(false)
    expect(await safe(['read', '[1]'])).toBe(false)
    expect(await safe(['read', 'null'])).toBe(false)
  })

  it('treats writes inside the workspace as safe and writes outside it as unsafe', async () => {
    const { h, safe } = await setup()
    await mkdir(join(h.workspace, 'src'))
    expect(await safe(['write', { file_path: 'src/new.ts', content: 'x' }], ['edit', { file_path: join(h.workspace, 'src', 'a.ts') }])).toBe(true)
    expect(await safe(['write', { file_path: join(homedir(), 'dsh-auto-review-never-written.txt') }])).toBe(false)
    expect(await safe(['write', { content: 'no path' }])).toBe(false)
    expect(await safe(['write', { file_path: 'a\0b' }])).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('follows a symlink that escapes the workspace', async () => {
    const { h, safe } = await setup()
    await symlink(homedir(), join(h.workspace, 'home'))
    expect(await safe(['write', { file_path: 'home/escaped.txt' }])).toBe(false)
  })

  it('reviews every write when the filesystem cannot map the host\'s writable roots, such as a remote one', async () => {
    const { h, safe } = await setup()
    const mapped = vi.spyOn(h.ctx.get('fs')!, 'processPathFromHostPath').mockReturnValue(undefined)
    expect(await safe(['write', { file_path: 'a.txt', content: 'x' }])).toBe(false)
    expect(await safe(['read', { file_path: 'a.txt' }])).toBe(true)
    mapped.mockRestore()
    expect(await safe(['write', { file_path: 'a.txt', content: 'x' }])).toBe(true)
  })

  it('reviews writes that resolve to a non-local execution host while keeping remote reads safe', async () => {
    const { h, safe } = await setup()
    const writeDef = h.ctx.get('tools')!.get('write')!
    const readDef = h.ctx.get('tools')!.get('read')!
    const remoteHost = { id: 'build' as ToolHostId, cwd: '/remote' }
    const withRemote = (base: ToolDefinition, resolveHost: NonNullable<ToolDefinition['resolveHost']>): ToolDefinition => ({ ...base, resolveHost })
    const getSpy = vi.spyOn(h.ctx.get('tools')!, 'get')

    // Remote write is reviewed; remote read stays safe without calling resolveHost.
    getSpy.mockImplementation((name) => {
      if (name === 'write') return withRemote(writeDef, () => remoteHost)
      if (name === 'read') return withRemote(readDef, () => remoteHost)
      return undefined
    })
    expect(await safe(['write', { file_path: 'a.txt', content: 'x' }])).toBe(false)
    expect(await safe(['read', { file_path: 'a.txt' }])).toBe(true)

    // Throwing resolveHost fails closed to review.
    getSpy.mockImplementation(name => (
      name === 'write' ? withRemote(writeDef, () => { throw new Error('host resolution failed') }) : undefined
    ))
    expect(await safe(['write', { file_path: 'a.txt', content: 'x' }])).toBe(false)

    // Local target (resolveHost returns undefined) falls through to workspace-write checks.
    getSpy.mockImplementation(name => (
      name === 'write' ? withRemote(writeDef, () => undefined) : undefined
    ))
    expect(await safe(['write', { file_path: 'a.txt', content: 'x' }])).toBe(true)
    expect(await safe(['write', { file_path: join(homedir(), 'outside.txt'), content: 'x' }])).toBe(false)

    getSpy.mockRestore()
  })

  it('checks every apply_patch target and reviews deletions', async () => {
    const { h, safe } = await setup()
    expect(await safe(['apply_patch', { input: patch('*** Add File: a.txt', '+a', '*** Update File: b.txt', '*** Move to: c.txt', '@@', '-x', '+y') }])).toBe(true)
    expect(await safe(['apply_patch', { input: patch('*** Update File: b.txt', `*** Move to: ${join(homedir(), 'moved.txt')}`, '@@', '-x', '+y') }])).toBe(false)
    expect(await safe(['apply_patch', { input: patch('*** Delete File: a.txt') }])).toBe(false)
    expect(await safe(['apply_patch', { input: patch() }])).toBe(true)
    expect(await safe(['apply_patch', { input: 'not a patch' }])).toBe(false)
    expect(await safe(['apply_patch', { patch: patch('*** Add File: a.txt', '+a') }])).toBe(false)
    expect(h.workspace).not.toBe('')
  })

  it('treats str_replace_editor view as a read and its other commands as writes', async () => {
    const { safe } = await setup()
    expect(await safe(['str_replace_editor', { command: 'view', path: '/etc/hosts' }])).toBe(true)
    expect(await safe(['str_replace_editor', { command: 'create', path: 'new.ts', file_text: 'x' }])).toBe(true)
    expect(await safe(['str_replace_editor', { command: 'create', path: join(homedir(), 'new.ts') }])).toBe(false)
    expect(await safe(['str_replace_editor', { command: 'view' }])).toBe(false)
  })

  it('propagates a cancellation that arrives while resolving a write target', async () => {
    const { h, agent } = await setup()
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    const call: ToolCallBlock = { type: 'tool-call', id: ToolCallId('w'), name: 'write', arguments: '{"file_path":"a.txt"}' }
    await expect(allCallsSafe(h.ctx, agent, [call], controller.signal)).rejects.toThrow('cancelled')
  })

  it('treats writes as unsafe without the filesystem, working-directory, and sandbox-policy services', async () => {
    const { agent } = await setup()
    const bare = new Context()
    const call: ToolCallBlock = { type: 'tool-call', id: ToolCallId('w'), name: 'write', arguments: '{"file_path":"a.txt"}' }
    expect(await allCallsSafe(bare, agent, [call], new AbortController().signal)).toBe(false)
    await bare.fiber.dispose()
  })

  it('lists only tools in the shipped tool catalog', async () => {
    const catalog = await readFile(new URL('../../../../docs/tool-catalog.md', import.meta.url), 'utf8')
    const map = catalog.slice(catalog.indexOf('## Tool Package Map'))
    const shipped = new Set(map.split('\n').flatMap(line => line.startsWith('| `@')
      ? [...(line.split('|')[2] ?? '').matchAll(/`([a-z_]+)`/gu)].map(match => match[1]!)
      : []))
    expect(shipped.size).toBeGreaterThan(50)
    for (const name of [...READ_ONLY_TOOLS, ...WRITE_TOOLS]) expect(shipped.has(name), name).toBe(true)
  })
})
