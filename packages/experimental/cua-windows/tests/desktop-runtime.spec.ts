/** Opt-in real desktop admission through the shipped managed subprocess provider. */
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { NativeClient } from '@deepseek-ai/dsh-cua/native-client'
import { AppsResult, NativeAppsResult } from '@deepseek-ai/dsh-cua/protocol'
import { expect, it, onTestFinished } from 'vitest'
import { z } from 'zod'
import { Config } from '../src/index.ts'
import { WindowsNativeRuntime } from '../src/native-runtime.ts'

const helperPath = process.env.DSH_CUA_DESKTOP_TEST_HELPER
it.skipIf(!helperPath)('admits Windows desktop requests through managed WSL or native Windows processes', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LocalSubprocessRuntime)
  const runtime = new WindowsNativeRuntime(ctx, 25, 1000, process.platform === 'win32' ? 'pipe' : 'stdio')
  onTestFinished(() => runtime.dispose())
  const client = new NativeClient(ctx, { ...Config({}), helperPath: helperPath!, cwd: process.cwd() },
    (_owner, config) => runtime.connect(config))
  onTestFinished(() => client.dispose())
  const capabilities = await client.request('getCapabilities', {}, new AbortController().signal)
  expect(capabilities).toHaveProperty('permissions.accessibility', expect.any(Boolean))
  expect(capabilities).toHaveProperty('permissions.screenRecording', expect.any(Boolean))
  const rows = z.array(z.object({ pid: z.null() }).passthrough())
    .parse(await client.request('listApps', {}, new AbortController().signal))
  const apps = NativeAppsResult.parse(rows.map(({ pid: _pid, ...app }) => app))
  expect(apps.length).toBeGreaterThan(0)
  for (const app of apps) expect(app.identity).toBeNull()
  const matches = AppsResult.parse(await client.request('findApps', { query: apps[0]!.name, maxAppMatches: 1000 }, new AbortController().signal))
  expect(matches.some(app => app.id === apps[0]!.id)).toBe(true)
  for (const app of matches) {
    expect(app.identity).toBeNull()
    expect(app).not.toHaveProperty('pid')
  }
  for (const query of ['', null]) {
    const all = AppsResult.parse(await client.request('findApps', { query, maxAppMatches: 1 }, new AbortController().signal))
    expect(all.length).toBeGreaterThan(0)
  }
}, 60_000)
