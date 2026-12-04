/**
 * `glob` and `grep` in a non-local tool environment: one self-contained function, run through `ctx.environments`,
 * starts the ripgrep executable the environment's provider installed (`env.ripgrep`) through `env.exec`, with the
 * argv the local search builds. This host then interprets the outcome with {@link interpretRipgrep}, as the local
 * search does. The `@deepseek-ai/dsh-environment` package is a development dependency imported only for types; the
 * service is read with `ctx.get('environments')`.
 *
 * A search carries no sandbox policy: ripgrep started with `--no-config` only reads, so a policy would confine nothing
 * a search does.
 * @module @deepseek-ai/dsh-tool-fs-search/environment
 */

import type { Context } from '@deepseek-ai/cordis'
import type { EnvironmentContext, EnvironmentExecResult, EnvironmentRegistry, EnvironmentRemoteFailure, EnvironmentRunner } from '@deepseek-ai/dsh-environment'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { EnvironmentUnavailableError, type ToolEnvironmentTarget, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import { SearchError, interpretRipgrep, type RipgrepRun } from './search-core.ts'

/** One search of {@link environmentSearch}: ripgrep arguments, and the directory to run in, the environment's own when undefined. */
export interface EnvironmentSearchRequest {
  readonly argv: readonly string[]
  readonly cwd: string | undefined
}

/** The outcome of one environment search: ripgrep's exec result and the directory it ran in. */
export type EnvironmentSearchResult = EnvironmentExecResult & { readonly workdir: string }

/**
 * Environment side of both tools; sent as source text, so it references only its parameters. It runs ripgrep with
 * `--no-config` before the request's arguments, so a configuration file on that machine cannot add a preprocessor.
 * @param request - ripgrep arguments and working directory.
 * @param env - the environment context the daemon passes to the function.
 * @returns ripgrep's exec result and the directory it ran in.
 * @throws Error when the environment has no ripgrep executable, or the exec call's own failure.
 */
export async function environmentSearch(request: EnvironmentSearchRequest, env: EnvironmentContext): Promise<EnvironmentSearchResult> {
  if (env.ripgrep === undefined) {
    throw new Error(`ripgrep is not installed on this ${env.platform} machine: its environment provider could not install it, `
      + 'or @vscode/ripgrep has no build for its architecture; the Harness log names the cause')
  }
  const workdir = request.cwd ?? env.cwd
  return { ...await env.exec([env.ripgrep, '--no-config', ...request.argv], { cwd: workdir }), workdir }
}

/** Valid result of {@link environmentSearch}. */
const searchResult = z.object({
  exitCode: z.number().int().nullable(), signal: z.string().nullable(), stdout: z.string(), stderr: z.string(),
  stdoutTruncated: z.boolean(), stderrTruncated: z.boolean(), workdir: z.string(),
})

/**
 * Run one ripgrep command in the environment a call targets, in the target's working directory.
 * @param exec - the call; supplies the abort signal.
 * @param target - the call's `exec.environment`.
 * @param toolName - `glob` or `grep`, used in error messages.
 * @param argv - the ripgrep arguments the local search would run.
 * @param rawOutputMaxBytes - cap on the complete raw stdout the tool will parse.
 * @returns the complete stdout, the zero-result flag and the directory ripgrep ran in.
 * @throws EnvironmentUnavailableError without an environment service; SearchError for a failed, aborted or over-cap
 *   search, and `SEARCH_RAW_OUTPUT_OVERFLOW` when the environment discarded stdout; the service's own `HarnessError`
 *   when the environment cannot run the search or its outcome is unknown.
 */
export type EnvironmentSearch = (
  exec: ToolExecution, target: ToolEnvironmentTarget, toolName: string, argv: readonly string[], rawOutputMaxBytes: number,
) => Promise<RipgrepRun>

/**
 * Create one tool's environment search. It defines {@link environmentSearch} once each time an `environments` service
 * loads, and drops that definition when the service unloads.
 * @param ctx - the plugin context; the definition's lifetime is an `environments` injection scoped to it.
 * @returns the search the tool calls for each call that targets an environment.
 */
export function createEnvironmentSearch(ctx: Context): EnvironmentSearch {
  let defined: {
    readonly environments: EnvironmentRegistry
    readonly run: EnvironmentRunner<EnvironmentSearchRequest, EnvironmentSearchResult>
  } | undefined
  ctx.inject(['environments'], (scoped) => {
    defined = { environments: scoped.environments, run: scoped.environments.define(environmentSearch, { result: searchResult }) }
    // One registry provides `environments` at a time, so its unload clears its own definition.
    scoped.effect(() => () => { defined = undefined })
  })
  return async (exec, target, toolName, argv, rawOutputMaxBytes) => {
    if (defined === undefined) throw new EnvironmentUnavailableError(target.id)
    const { environments, run } = defined
    let result: EnvironmentSearchResult
    try {
      result = await run(environments.handle(target.id), { argv, cwd: target.cwd }, { signal: exec.signal })
    } catch (error: unknown) {
      if (exec.signal.aborted) {
        throw new SearchError(`${toolName} was aborted before completion (tool timeout or caller cancellation)`, 'SEARCH_ABORTED', { cause: error })
      }
      const failure = error instanceof HarnessError && error.code === 'ENVIRONMENT_RUN_FAILED'
        ? (error as HarnessError & { readonly remote?: EnvironmentRemoteFailure }).remote
        : undefined
      if (failure === undefined) throw error
      throw new SearchError(`${toolName} search failed: ${failure.message}`, 'SEARCH_FAILED', { cause: error })
    }
    const discarded = 'produced more raw output than the environment returns, so the environment discarded earlier output'
    return { ...interpretRipgrep(toolName, exec.signal, result, rawOutputMaxBytes, discarded), workdir: result.workdir }
  }
}
