import { Context } from '@deepseek-ai/cordis'
import { onTestFinished } from 'vitest'
import SessionStore from '@deepseek-ai/dsh-session-store'
import FileSystem from '@deepseek-ai/dsh-fs-local'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import type { SandboxMode } from '@deepseek-ai/dsh-sandbox'
import NodeRuntime from '../src/index.ts'
import type { Config } from '../src/index.ts'

type Policy = { mode?: SandboxMode; workspaceRoot?: string }

/** Mount the provider with its exact configuration. */
export async function mountConfiguredRuntime(ctx: Context, config: Config, policy: Policy = {}) {
  onTestFinished(async () => { await ctx.fiber.dispose() })
  if (!ctx.get('sessions')) await ctx.use(SessionStore)
  if (!ctx.get('fs')) await ctx.use(FileSystem)
  if (!ctx.get('subprocess')) await ctx.use(Subprocess)
  if (!ctx.get('sandbox')) await ctx.use(Sandbox, {})
  if (!ctx.get('sessionData')) await ctx.use(PersistedSessionDataService)
  if (!ctx.get('sessionProjections')) await ctx.use(SessionProjections)
  if (!ctx.get('sandboxPolicy')) await ctx.use(SandboxPolicy, { mode: 'danger-full-access', ...policy })
  const fiber = ctx.use(NodeRuntime, config)
  await fiber
  return { runtime: ctx.ptcRuntime as NodeRuntime, fiber }
}

/** Mount the provider with the given configuration. */
export async function mountRuntime(ctx: Context, config: Config = {}, policy: Policy = {}) {
  return mountConfiguredRuntime(ctx, config, policy)
}
