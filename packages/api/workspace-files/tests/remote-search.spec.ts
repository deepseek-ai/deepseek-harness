import { describe, expect, it, vi } from 'vitest'
import type { ExecHostContext, ExecHostExecResult } from '@deepseek-ai/dsh-exec-host'
import { execHostWorkspaceSearch, searchWorkspaceRemote } from '../src/search.ts'
import { signal } from './harness.ts'

const spec = {
  cwd: '/remote', query: 'a', includeHidden: false, respectGitignore: false, excludedPaths: [],
  maxEntries: 1, maxResults: 10, graceMs: 100, timeoutMs: 3000, stderrMaxBytes: 100,
}
const listing = { exitCode: 0, signal: null, stdout: 'a\0', stderr: '', stdoutTruncated: false, stderrTruncated: false }

describe('remote workspace search', () => {
  it('runs the supplied binary without user configuration and ignores malformed paths', async () => {
    const exec = vi.fn(async (_argv: readonly string[]) => ({ ...listing, stdout: '/abs\0a//bad\0a\0' }))
    const host = { ripgrep: '/bin/rg', exec } as Partial<ExecHostContext>
    const result = await searchWorkspaceRemote(request =>
      execHostWorkspaceSearch(request, host as ExecHostContext), spec, signal())
    expect(exec.mock.calls[0]?.[0].slice(0, 2)).toEqual(['/bin/rg', '--no-config'])
    expect(result.matches).toMatchObject([{ path: 'a' }])
    expect(result.incomplete).toBe(false)
  })

  it('distinguishes missing ripgrep from a disconnected host', async () => {
    const missing = async () => {
      try {
        return await execHostWorkspaceSearch({ argv: [], cwd: spec.cwd }, { platform: 'linux' } as ExecHostContext)
      } catch (cause) {
        throw Object.assign(new Error(String(cause)), { code: 'EXEC_HOST_RUN_FAILED' })
      }
    }
    const search = searchWorkspaceRemote(missing, spec, signal())
    await expect(search).rejects.toMatchObject({ code: 'workspace-file/search-failed' })
    await expect(search).rejects.toThrow('ripgrep is not installed')
    const disconnected = Object.assign(new Error('offline'), { code: 'EXEC_HOST_UNREACHABLE' })
    await expect(searchWorkspaceRemote(async () => { throw disconnected }, spec, signal()))
      .rejects.toBe(disconnected)
  })

  it('rescans a capped listing and drops the partial first record of truncated output', async () => {
    const run = vi.fn<() => Promise<ExecHostExecResult>>()
      .mockResolvedValueOnce({ ...listing, stdout: 'a\0b\0' })
      .mockResolvedValueOnce({ ...listing, stdoutTruncated: true, stdout: 'atail\0a\0', exitCode: 2 })
    const result = await searchWorkspaceRemote(run, spec, signal())
    expect(run).toHaveBeenCalledTimes(2)
    expect(result).toMatchObject({ matches: [{ path: 'a' }], incomplete: true })
    await expect(searchWorkspaceRemote(async () => ({ ...listing, exitCode: 1, stdout: '' }), spec, signal()))
      .resolves.toMatchObject({ matches: [], incomplete: false })
  })

  it.each([{ exitCode: 3, stderr: 'bad listing' }, { signal: 'SIGTERM' }])('reports failed listings %o', async (fields) => {
    await expect(searchWorkspaceRemote(async () => ({ ...listing, ...fields }), spec, signal()))
      .rejects.toMatchObject({ code: 'workspace-file/search-failed' })
  })
})
