/** Internal patch executor; tool registration and persisted result metadata are owned by its caller. */
import type { Context } from '@deepseek-ai/cordis'
import { PatchParseError } from '@deepseek-ai/dsh-fs-patch'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type { CallFiles } from '../exec-host.ts'
import type { FsSandboxController } from '../sandbox.ts'
import { commitPatch } from './execute.ts'
import { planPatch } from './plan.ts'
import { preflightPatch } from './preflight.ts'
import type { PatchExecutionReport, PatchExecutionRequest } from './types.ts'

export type { PatchExecutionReport, PatchExecutionRequest, PatchFailure, PatchFailureCode, PatchFileChange, PatchOperationOutcome, PatchOperationRecord, PatchRefusal } from './types.ts'

/**
 * Preflight a whole patch before sequential guarded mutations; business failures become records.
 * @param ctx - observation-policy events.
 * @param files - the files of the call's execution host.
 * @param sandbox - denial mapper shared with existing filesystem tools.
 * @param exec - session cwd, observation actor, and cancellation signal.
 * @param request - raw patch and policy already resolved by the caller.
 * @returns the syntax failure, the preflight refusals, or ordered commit outcomes.
 * @throws unexpected programming defects without starting further operations.
 */
export async function executePatch(
  ctx: Context, files: CallFiles, sandbox: FsSandboxController, exec: ToolExecution, request: PatchExecutionRequest,
): Promise<PatchExecutionReport> {
  let plan
  try { plan = await planPatch(files, sandbox, request) } catch (error) {
    if (!(error instanceof PatchParseError)) throw error
    return { phase: 'syntax', failure: { code: 'PATCH_SYNTAX', message: error.message } }
  }
  const [first, ...rest] = [
    ...plan.refusals,
    ...await preflightPatch(ctx, files, sandbox, exec, request.policy, plan.operations),
  ].sort((left, right) => left.operation.index - right.operation.index)
  if (first !== undefined) return { phase: 'preflight', refusals: [first, ...rest] }
  return commitPatch(ctx, files.fs, sandbox, exec, request.policy, plan.operations)
}
