import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { expect, it } from 'vitest'
import NodeRuntime from '../src/index.ts'
import type { Config } from '../src/index.ts'
import { mountConfiguredRuntime, mountRuntime } from './setup.ts'
import { resolvePersistentExecution } from '../src/configuration.ts'

it.each([undefined, 'function-body', 'repl', 'script', 'scoped-repl'] as const)('loads retained execution selected from %s syntax', async (programFormat) => {
  const { runtime } = await mountRuntime(new Context(), resolvePersistentExecution(programFormat))
  expect(runtime.retainsState).toBe(true)
  expect(runtime.programFormat).toBe(programFormat === 'script' ? 'script' : 'scoped-repl')
})

it('starts fresh state for each per-call execution', async () => {
  const { runtime } = await mountRuntime(new Context(), { executionMode: 'per-call' })
  const stateOwner = {}
  const run = (program: string) => runtime.run(runtime.resolve({ program, bindings: [], stateOwner }))
  expect(runtime.programFormat).toBe('function-body')
  expect(runtime.sandboxMode).toBe('danger-full-access')
  expect((await run('globalThis.retained = 17; return retained;')).value).toBe(17)
  expect((await run('return typeof retained;')).value).toBe('undefined')
  await runtime.release(stateOwner)
})

it.each(['in-memory', 'durable', 'fresh-process', 'persistent-repl'])('rejects unsupported execution mode %s at configuration parsing', (executionMode) => {
  expect(() => z.resolve({ executionMode }, NodeRuntime.Config, {})).toThrow()
})

it.each([false, true])('clears retained state when a provider is reloaded with another execution mode (replScoped %s)', async (replScoped) => {
  const ctx = new Context()
  const owner = {}
  const { runtime: memory, fiber: memoryFiber } = await mountRuntime(ctx, { executionMode: 'persistent-in-memory', replScoped })
  const first = await memory.run(memory.resolve({ program: 'let retained = 17;', bindings: [], stateOwner: owner }))
  expect(first.error).toBeUndefined()
  expect(memory.programFormat).toBe(replScoped ? 'scoped-repl' : 'repl')
  expect(memory.sandboxMode).toBe('danger-full-access')
  await memoryFiber.dispose()
  const { runtime: perCall, fiber: perCallFiber } = await mountRuntime(ctx, { executionMode: 'per-call' })
  expect(perCall.programFormat).toBe('function-body')
  expect(perCall.sandboxMode).toBe('danger-full-access')
  expect((await perCall.run(perCall.resolve({ program: 'return typeof retained;', bindings: [], stateOwner: owner }))).value).toBe('undefined')
  await perCallFiber.dispose()
  const { runtime: resumed } = await mountRuntime(ctx, { executionMode: 'persistent-in-memory', replScoped })
  expect((await resumed.run(resumed.resolve({ program: 'typeof retained', bindings: [], stateOwner: owner }))).value).toBe('undefined')
})

it.each<NonNullable<Config['executionMode']>>(['per-call', 'persistent-in-memory', 'vm-script'])('resolves omitted cwd from the configured workspace in %s mode', async (executionMode) => {
  const workspaceRoot = join(process.cwd(), 'configured-workspace')
  const { runtime } = await mountRuntime(new Context(), { executionMode, replScoped: false }, { workspaceRoot })
  expect(runtime.resolve({ program: '', bindings: [] }).cwd).toBe(workspaceRoot)
  expect(runtime.resolve({ program: '', bindings: [], cwd: process.cwd() }).cwd).toBe(process.cwd())
})

it.each(['per-call', 'persistent-in-memory'] as const)('rejects Script retention with %s syntax', async (executionMode) => {
  await expect(mountRuntime(new Context(), { executionMode, scriptPersistence: true, replScoped: false })).rejects.toThrow('scriptPersistence')
})

// The only ptc-runtime-node mode test that omits executionMode; it pins the provider default.
it('selects the retained scoped REPL when executionMode is omitted', async () => {
  const { runtime } = await mountConfiguredRuntime(new Context(), {})
  expect(runtime.retainsState).toBe(true)
  expect(runtime.programFormat).toBe('scoped-repl')
})

// The only ptc-runtime-node mode test that omits replScoped; it pins SCOPED_REPL_BY_DEFAULT from configuration.ts.
it('runs the retained scoped REPL when persistent-in-memory omits replScoped', async () => {
  const { runtime } = await mountConfiguredRuntime(new Context(), { executionMode: 'persistent-in-memory' })
  expect(runtime.retainsState).toBe(true)
  expect(runtime.programFormat).toBe('scoped-repl')
})

it.each([false, true])('advertises Script syntax and its selected retention %s', async (scriptPersistence) => {
  const { runtime } = await mountRuntime(new Context(), { executionMode: 'vm-script', scriptPersistence })
  expect(runtime.programFormat).toBe('script')
  expect(runtime.retainsState).toBe(scriptPersistence)
  expect(runtime.executionInstructions).toContain('The final expression is awaited if it is a Promise')
  expect(runtime.executionInstructions).toContain('uncaught callback exceptions and unhandled rejections fail the active evaluation or are reported on the next call while preserving retained state')
  expect(runtime.executionInstructions).toContain('instanceof Array or Error may be false')
  expect(runtime.executionInstructions.includes('clears its variables')).toBe(scriptPersistence)
  expect(runtime.executionInstructions.includes('permanently uninitialized')).toBe(scriptPersistence)
  expect(runtime.executionInstructions.includes('Each call runs in a fresh Node process')).toBe(!scriptPersistence)
  const stateOwner = {}
  const run = (program: string) => runtime.run(runtime.resolve({ program, bindings: [], stateOwner }))
  expect(await run('let retained: number = 17; retained')).toMatchObject({ output: [], value: 17 })
  expect(await run('typeof retained')).toMatchObject({ value: scriptPersistence ? 'number' : 'undefined' })
  await runtime.release(stateOwner)
  expect(await run('typeof retained')).toMatchObject({ value: 'undefined' })
})
