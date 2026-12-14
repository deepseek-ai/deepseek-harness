/**
 * The shipped local execution-host provider, over the daemon's TypeScript source so the scenario needs no build output.
 * The scenario names the Build box and the workspace directory its daemon runs in.
 */
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import * as ExecHostLocal from '@deepseek-ai/dsh-exec-host-local'

export * from '@deepseek-ai/dsh-exec-host-local'

/**
 * Register the Build box from the provider, with the daemon entry the provider cannot resolve for itself here.
 * @param ctx - fixture context owning the registration.
 * @param config - the provider's own configuration, named by the scenario patch.
 */
export function apply(ctx: Context, config: ExecHostLocal.Config): void {
  ExecHostLocal.apply(ctx, { ...config, daemon: fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-exec-host/src/daemon-entry.ts')) })
}
