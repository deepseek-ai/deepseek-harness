/**
 * Vocabulary-contract tests for the sandbox seam: the fail-closed error's
 * structured identity is what tool results and consumers key on, so its
 * shape is pinned here, next to the vocabulary that owns it. Provider
 * behavior is each implementation's suite (`dsh-sandbox-local`); consumer
 * behavior is each consumer's (`dsh-bash-sandbox`).
 */

import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { SANDBOX_PREPARATION_ERROR_CODES, SANDBOX_UNAVAILABLE, SandboxPreparationError, SandboxProvider, SandboxUnavailableError } from '@deepseek-ai/dsh-sandbox'
import type { ConfinedArgv, SandboxPolicy } from '@deepseek-ai/dsh-sandbox'

class BareProvider extends SandboxProvider {
  confine(_argv: readonly string[], _policy: SandboxPolicy): Promise<ConfinedArgv> {
    return Promise.reject(new Error('confine is unused in this test'))
  }
}

describe('SandboxUnavailableError', () => {
  it('carries the structured { name, code } identity consumers key on', () => {
    const error = new SandboxUnavailableError('read-only')
    expect(error.name).toBe('SandboxUnavailableError')
    expect(error.code).toBe(SANDBOX_UNAVAILABLE)
    expect(error).toBeInstanceOf(Error)
  })

  it('names the refused mode and the operator escape hatches in its message', () => {
    const error = new SandboxUnavailableError('workspace-write')
    expect(error.message).toContain('"workspace-write"')
    expect(error.message).toContain('danger-full-access')
    expect(error.message).not.toContain('Runner failure')
  })

  it('carries the runner detail when the failure is discovered at execution time', () => {
    // The late twin of the confine-time throw: an unprobed sole candidate
    // that fails closed at exec surfaces the SAME error, with the runner's
    // own first stderr line as the cause.
    const error = new SandboxUnavailableError('read-only', 'landlock-run: landlock is not enforced by this kernel')
    expect(error.code).toBe(SANDBOX_UNAVAILABLE)
    expect(error.message).toContain('Runner failure: landlock-run: landlock is not enforced by this kernel')
  })
})

describe('SandboxProvider.describe', () => {
  it('reports no backend description by default and honors pre-abort', async () => {
    const ctx = new Context()
    try {
      const provider = new BareProvider(ctx)
      expect(await provider.describe()).toBeUndefined()
      const reason = new Error('cancel description')
      await expect(provider.describe(AbortSignal.abort(reason))).rejects.toBe(reason)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('SandboxPreparationError', () => {
  it('carries a literal name, a closed code, and the platform failure as cause', () => {
    const cause = new Error('SetNamedSecurityInfoW failed (Win32 5)')
    const error = new SandboxPreparationError('cannot grant the workspace', 'SANDBOX_PREPARATION_FAILED', { cause })
    expect(error).toBeInstanceOf(HarnessError)
    expect(error).toMatchObject({ name: 'SandboxPreparationError', code: 'SANDBOX_PREPARATION_FAILED', cause })
    expect(SANDBOX_PREPARATION_ERROR_CODES).toEqual(['SANDBOX_PREPARATION_FAILED', 'SANDBOX_INVALID_TEMP_ROOT'])
  })
})
