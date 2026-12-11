/** Built tool and runtime bundles must preserve their shared structured error classes. */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url))
const bundle = fileURLToPath(new URL('../lib/index.js', import.meta.url))
const execFileAsync = promisify(execFile)
const probe = String.raw`
import assert from 'node:assert/strict'
import { Context } from './vendor/cordis/lib/index.js'
import AgentRegistry from './packages/core/agent/lib/index.js'
import SessionProjectionRegistry from './packages/session/session-projection/lib/index.js'
import LocalFileSystem from './packages/fs/fs-local/lib/index.js'
import SystemPrompt from './packages/core/system-prompt/lib/index.js'
import ToolRuntime from './packages/core/tools/lib/index.js'
import { NativeToolRegistry } from './packages/core/tools/lib/pipeline.js'
import { executeToolFixture } from './packages/test-support/tool-testkit/lib/index.js'
import { SESSION_FORMAT_VERSION } from './packages/core/session/lib/index.js'
import { createUnpublishedSession, MemorySessionDataService } from './packages/test-support/agent-loop-testkit/lib/index.js'
import { registerTestAgent } from './packages/core/agent/lib/types/testing.js'
import * as Present from './packages/deliverables/tool-present/lib/index.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const root = await mkdtemp(join(tmpdir(), 'present-built-'))
const ctx = new Context()
ctx.provide('workingDirectory', { ensure: () => Promise.resolve(root) })
try {
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  ctx.tools.setRoot(new NativeToolRegistry())
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(LocalFileSystem, { cwd: root })
  await ctx.plugin(Present, { maxFiles: 2 })
  const scope = ctx.plugin(() => {})
  const session = await createUnpublishedSession(ctx, {
    id: 'built-present', seed: [], header: { version: SESSION_FORMAT_VERSION, id: 'built-present', createdAt: 0, cwd: root, isSeeded: false },
  })
  session.append('turn/start', { turn: 1 })
  const owner = { id: 'built-present', session, ctx: scope.ctx, options: {}, status: 'idle' }
  await registerTestAgent(ctx, owner)
  const events = []
  ctx.on('tools/result', (_exec, result) => events.push(result))
  let n = 0
  for (const [files, code] of [[[{ path: 'missing' }], 'FS_NOT_FOUND'], [[{ path: 42 }], 'INVALID_ARGS']]) {
    const result = await executeToolFixture(ctx, { signal: new AbortController().signal, name: 'present', callId: 'call-' + (++n), arguments: { files }, agent: owner })
    assert.equal(result.isError, true)
    assert.equal(result.error.info.code, code)
    assert.equal(events.at(-1).error.info.code, code)
    console.log('built ToolRuntime result preserved ' + code)
  }
} finally {
  try { await ctx.fiber.dispose() }
  finally { await rm(root, { recursive: true, force: true }) }
}
`

it.skipIf(!existsSync(bundle))('preserves present error codes through built ToolRuntime results', { retry: 0 }, async ({ signal }) => {
  const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', probe], { cwd: repoRoot, signal })
  expect(stdout.trim().split('\n')).toEqual([
    'built ToolRuntime result preserved FS_NOT_FOUND',
    'built ToolRuntime result preserved INVALID_ARGS',
  ])
})
