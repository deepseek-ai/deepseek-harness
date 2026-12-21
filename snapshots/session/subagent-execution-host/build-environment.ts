/**
 * The shipped local execution-host provider. A source run starts the daemon from its TypeScript source, so the
 * scenario needs no build output; a run of the built packages starts the provider's built daemon.
 * The scenario names the Build box and the workspace directory its daemon runs in.
 */
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import * as ExecHostLocal from '@deepseek-ai/dsh-exec-host-local'

export * from '@deepseek-ai/dsh-exec-host-local'

/**
 * Register the Build box from the provider. A source run adds the daemon's source entry, which the provider
 * cannot resolve for itself there; `DSH_EXAMPLE_MODE=lib`, which this process inherits from the snapshot run,
 * selects the built packages.
 * @param ctx - fixture context owning the registration.
 * @param config - the provider's own configuration, named by the scenario patch.
 */
export function apply(ctx: Context, config: ExecHostLocal.Config): void {
  if (process.env.DSH_EXAMPLE_MODE === 'lib') {
    ExecHostLocal.apply(ctx, config)
    return
  }
  ExecHostLocal.apply(ctx, { ...config, daemon: fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-exec-host/src/daemon-entry.ts')) })
}
