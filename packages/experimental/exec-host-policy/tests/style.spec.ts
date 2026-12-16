/** The execution-host styles over a native root's entries, and definition copying. */
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool, type ToolDefinition, type ToolExecutionInput, type ToolHostId } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import type { AllowedHost } from '../src/selection.ts'
import { copyDefinition, ExecHostToolRegistry } from '../src/style.ts'
import { SwitchStyle } from '../src/switch-style.ts'
import { ParameterStyle } from '../src/parameter-style.ts'
import { PrefixStyle } from '../src/prefix-style.ts'
import { ExecHostAliases } from '../src/aliases.ts'
import type { ExecHostHandle } from '@deepseek-ai/dsh-exec-host'

const tool = (name: string, host?: 'bound' | 'explicit' | 'independent'): ToolDefinition => defineTool({
  name, description: name, parameters: {}, ...host === undefined ? {} : { host },
  output: { schema: { type: 'null' }, render: () => [] },
  execute: () => Promise.resolve(null),
})

const input = (agent?: Agent): ToolExecutionInput => ({
  name: 'x', callId: ToolCallId('x'), arguments: {}, signal: new AbortController().signal, ...agent === undefined ? {} : { agent },
})
/** Allows the local machine and the `build` execution host to every call and view. */
const everyHost = (): readonly AllowedHost[] => [{ kind: 'local' }, { kind: 'exec-host', id: 'build', cwd: '/srv' }]
/** The least an Agent must expose for a declaration to resolve its target: the Session it runs in. */
const agentOf = (sole: Agent['session']): Agent => ({ session: sole }) as Agent

describe('exec host styles', () => {
  it('binds each entry once to the Session selection, leaving explicit and independent entries unchanged', async () => {
    const fixtureCtx = new Context()
    onTestFinished(() => fixtureCtx.fiber.dispose())
    await fixtureCtx.plugin(MemorySessionDataService)
    const session = await createUnpublishedSession(fixtureCtx, { id: brandString<SessionId>('root') })
    const target = { id: brandString<ToolHostId>('build'), cwd: '/srv' }
    // Keyed by the Session interface, which is what an Agent carries; the store's class only creates them.
    const selected = new Map<Agent['session'], typeof target>([[session, target]])
    const inner = new NativeToolRegistry()
    const bind = (exec: Readonly<ToolExecutionInput>) => exec.agent === undefined ? undefined : selected.get(exec.agent.session)
    const root = new SwitchStyle(bind).rewrite(inner)
    const bound = tool('bound', 'bound')
    const explicit = tool('explicit', 'explicit')
    const independent = tool('independent', 'independent')
    const removeBound = inner.register(bound)
    inner.register(explicit)
    inner.register(independent)
    const entry = root.get('bound')!
    expect(entry).not.toBe(bound)
    expect(entry.origin).toBe(bound)
    expect(root.get('bound')).toBe(entry)
    expect(root.getAll()).toEqual([entry, explicit, independent])
    expect(root.getAll()[0]).toBe(entry)
    expect(root.get('explicit')).toBe(explicit)
    expect(root.get('independent')).toBe(independent)
    expect(root.get('missing')).toBeUndefined()
    expect(entry.resolveHost!({}, input(agentOf(session)))).toBe(target)
    expect(entry.resolveHost!({}, input())).toBeUndefined()
    removeBound()
    expect(root.get('bound')).toBeUndefined()
  })

  it('names the inner definition of each derived entry as its origin', () => {
    const aliases = new ExecHostAliases({ list: () => [{ handle: brandString<ExecHostHandle>('build'), displayName: 'Build' }] }, 'local')
    const styles = [new SwitchStyle(() => undefined), new ParameterStyle(aliases, { parameter: 'host' }, (_exec, id) => ({ id }), everyHost), new PrefixStyle(aliases, { separator: '_' }, (_exec, id) => ({ id }), everyHost, everyHost)]
    for (const style of styles) {
      const inner = new NativeToolRegistry()
      const definition = tool('write', 'bound')
      inner.register(definition)
      const derived = style.rewrite(inner).getAll().filter(entry => entry !== definition)
      expect(derived.length).toBeGreaterThan(0)
      for (const entry of derived) expect(entry.origin).toBe(definition)
    }
  })

  it('refuses a PTC program entry in the prefix style, listed or named', () => {
    const aliases = new ExecHostAliases({ list: () => [{ handle: brandString<ExecHostHandle>('build'), displayName: 'Build' }] }, 'local')
    const entry = tool('run_code', 'bound')
    // A PTC root offers its program entry; registries reserve the name otherwise.
    const ptcRoot = { get: (name: string) => name === 'run_code' ? entry : undefined, getAll: () => [entry] }
    const view = new PrefixStyle(aliases, { separator: '_' }, (_exec, id) => ({ id }), everyHost, everyHost).rewrite(ptcRoot)
    const message = 'the prefix style cannot offer the PTC program entry "run_code" under prefixed names'
    expect(() => view.getAll()).toThrow(message)
    expect(() => view.get('build_run_code')).toThrow(message)
  })

  it('binds a program entry to its Session\'s host, and refuses another host that the Session may not use', () => {
    const aliases = new ExecHostAliases({ list: () => [{ handle: brandString<ExecHostHandle>('build'), displayName: 'Build' }] }, 'local')
    const build = { id: brandString<ToolHostId>('build'), cwd: '/srv' }
    const hosts: readonly AllowedHost[] = [{ kind: 'exec-host', id: 'build', cwd: '/srv' }]
    const allowed = (): readonly AllowedHost[] => hosts
    // A PTC root offers its program entry; registries reserve the name otherwise.
    const program = tool('run_code', 'bound')
    const write = tool('write', 'bound')
    const ptcRoot = { get: (name: string) => [program, write].find(entry => entry.name === name), getAll: () => [program, write] }
    // The program starts: its call reaches the Session's host like any other bound entry.
    const switched = new SwitchStyle(() => build).rewrite(ptcRoot)
    expect(switched.get('run_code')!.resolveHost!({}, input())).toEqual(build)
    // A named machine outside the list is still refused, before a program starts.
    const named = new ParameterStyle(aliases, { parameter: 'host' }, (_exec, id) => ({ id, cwd: '/srv' }), allowed).rewrite(ptcRoot)
    expect(named.get('run_code')!.resolveHost!({ host: 'build' }, input())).toEqual(build)
    expect(() => named.get('run_code')!.resolveHost!({ host: 'gpu' }, input())).toThrow(expect.objectContaining({
      name: 'ToolArgsError', code: 'INVALID_ARGS',
    }))
  })

  it('offers the entries of the roots view it includes, rewritten by its style, and no tools of its own', () => {
    const inner = new NativeToolRegistry()
    const definition = tool('write', 'bound')
    inner.register(definition)
    const registry = new ExecHostToolRegistry(new SwitchStyle(() => undefined))
    expect(registry.getAll()).toEqual([])
    expect(registry.get('write')).toBeUndefined()
    expect(() => registry.register()).toThrow('an execution-host registry has no tools of its own')
    const remove = registry.include(inner)
    expect(() => registry.include(inner)).toThrow('an execution-host registry includes one roots view')
    const entry = registry.get('write')!
    expect(entry.origin).toBe(definition)
    expect(registry.getAll()).toEqual([entry])
    remove()
    expect(registry.getAll()).toEqual([])
    // A stale disposer leaves a later inclusion in place.
    registry.include(inner)
    remove()
    expect(registry.get('write')).toBe(entry)
  })

  it('copies a definition with its prototype and getters', () => {
    class Described {
      constructor(private readonly text: string) {}
      get description(): string { return this.text }
    }
    const original = Object.assign(new Described('described'), { name: 'copied' }) as Described & Partial<ToolDefinition>
    const copy = copyDefinition(original as ToolDefinition, { timeoutMs: 5 })
    expect(Object.getPrototypeOf(copy)).toBe(Described.prototype)
    expect(copy.description).toBe('described')
    expect(copy.timeoutMs).toBe(5)
    expect(original.timeoutMs).toBeUndefined()
  })
})
