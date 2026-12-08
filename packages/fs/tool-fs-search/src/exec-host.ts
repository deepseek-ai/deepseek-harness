/**
 * `glob` and `grep` on a non-local execution host: one self-contained function, run through `ctx.execHosts`,
 * starts the ripgrep executable the exec host's provider installed (`host.ripgrep`) through `host.exec`, with the
 * argv the local search builds. This host then interprets the outcome with {@link interpretRipgrep}, as the local
 * search does. The `@deepseek-ai/dsh-exec-host` package is a development dependency imported only for types; the
 * service is read with `ctx.get('execHosts')`.
 *
 * A search carries no sandbox policy: ripgrep started with `--no-config` only reads, so a policy would confine nothing
 * a search does.
 * @module @deepseek-ai/dsh-tool-fs-search/exec-host
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ExecHostContext, ExecHostExecResult, ExecHostRegistry, ExecHostRemoteFailure, ExecHostRunner } from '@deepseek-ai/dsh-exec-host'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { HostUnavailableError, type ToolHostTarget, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import { SearchError, interpretRipgrep, type RipgrepRun } from './search-core.ts'

/** One search of {@link execHostSearch}: ripgrep arguments, and the directory to run in, the exec host's own when undefined. */
export interface ExecHostSearchRequest {
  readonly argv: readonly string[]
  readonly cwd: string | undefined
}

/** The outcome of one exec-host search: ripgrep's exec result and the directory it ran in. */
export type ExecHostSearchResult = ExecHostExecResult & { readonly workdir: string }

/**
 * Exec-host side of both tools; sent as source text, so it references only its parameters. It runs ripgrep with
 * `--no-config` before the request's arguments, so a configuration file on that machine cannot add a preprocessor.
 * @param request - ripgrep arguments and working directory.
 * @param host - the exec-host context the daemon passes to the function.
 * @returns ripgrep's exec result and the directory it ran in.
 * @throws Error when the exec host has no ripgrep executable, or the exec call's own failure.
 */
export async function execHostSearch(request: ExecHostSearchRequest, host: ExecHostContext): Promise<ExecHostSearchResult> {
  if (host.ripgrep === undefined) {
    throw new Error(`ripgrep is not installed on this ${host.platform} machine: its exec-host provider could not install it, `
      + 'or @vscode/ripgrep has no build for its architecture; the Harness log names the cause')
  }
  const workdir = request.cwd ?? host.cwd
  return { ...await host.exec([host.ripgrep, '--no-config', ...request.argv], { cwd: workdir }), workdir }
}

/** Valid result of {@link execHostSearch}. */
const searchResult = z.object({
  exitCode: z.number().int().nullable(), signal: z.string().nullable(), stdout: z.string(), stderr: z.string(),
  stdoutTruncated: z.boolean(), stderrTruncated: z.boolean(), workdir: z.string(),
})

/**
 * Run one ripgrep command on the exec host a call targets, in the target's working directory.
 * @param exec - the call; supplies the abort signal.
 * @param target - the call's `exec.host`.
 * @param toolName - `glob` or `grep`, used in error messages.
 * @param argv - the ripgrep arguments the local search would run.
 * @param rawOutputMaxBytes - cap on the complete raw stdout the tool will parse.
 * @returns the complete stdout, ripgrep's exit code and stderr excerpt, and the directory ripgrep ran in.
 * @throws HostUnavailableError without an exec-host service; SearchError for a failed, aborted or over-cap
 *   search, and `SEARCH_RAW_OUTPUT_OVERFLOW` when the exec host discarded stdout; the service's own `HarnessError`
 *   when the exec host cannot run the search or its outcome is unknown.
 */
export type ExecHostSearch = (
  exec: ToolExecution, target: ToolHostTarget, toolName: string, argv: readonly string[], rawOutputMaxBytes: number,
) => Promise<RipgrepRun>

/**
 * Create one tool's exec-host search. It defines {@link execHostSearch} once each time an `execHosts` service
 * loads, and drops that definition when the service unloads.
 * @param ctx - the plugin context; the definition's lifetime is an `execHosts` injection scoped to it.
 * @returns the search the tool calls for each call that targets an exec host.
 */
export function createExecHostSearch(ctx: Context): ExecHostSearch {
  let defined: {
    readonly execHosts: ExecHostRegistry
    readonly run: ExecHostRunner<ExecHostSearchRequest, ExecHostSearchResult>
  } | undefined
  ctx.inject(['execHosts'], (scoped) => {
    defined = { execHosts: scoped.execHosts, run: scoped.execHosts.define(execHostSearch, { result: searchResult }) }
    // One registry provides `execHosts` at a time, so its unload clears its own definition.
    scoped.effect(() => () => { defined = undefined })
  })
  return async (exec, target, toolName, argv, rawOutputMaxBytes) => {
    if (defined === undefined) throw new HostUnavailableError(target.id)
    const { execHosts, run } = defined
    let result: ExecHostSearchResult
    try {
      result = await run(execHosts.handle(target.id), { argv, cwd: target.cwd }, { signal: exec.signal })
    } catch (error: unknown) {
      if (exec.signal.aborted) {
        throw new SearchError(`${toolName} was aborted before completion (tool timeout or caller cancellation)`, 'SEARCH_ABORTED', { cause: error })
      }
      const failure = error instanceof HarnessError && error.code === 'EXEC_HOST_RUN_FAILED'
        ? (error as HarnessError & { readonly remote?: ExecHostRemoteFailure }).remote
        : undefined
      if (failure === undefined) throw error
      throw new SearchError(`${toolName} search failed: ${failure.message}`, 'SEARCH_FAILED', { cause: error })
    }
    const discarded = 'produced more raw output than the exec host returns, so the exec host discarded earlier output'
    return { ...interpretRipgrep(toolName, exec.signal, result, rawOutputMaxBytes, discarded), workdir: result.workdir }
  }
}
