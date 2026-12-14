/** Remote argv wrapper that selects and applies the sandbox on the SSH host. */
import { SANDBOX_RUNNERS, SandboxProvider, SandboxUnavailableError } from '@deepseek-ai/dsh-sandbox'
import type { ConfinedArgv, SandboxBackendDescription, SandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import type {} from '@deepseek-ai/dsh-ssh'
import { z } from 'zod'

const descriptionSchema = z.object({ runner: z.enum(SANDBOX_RUNNERS), enforcement: z.enum(['full', 'partial']) }).strict().nullable()
const factsSchema = z.object({ argv: z.array(z.string()).min(1), enforcement: z.enum(['full', 'partial']), denialSignatures: z.array(z.string()), runnerFailureRules: z.array(z.object({ allowedExitCodes: z.array(z.number().int()).optional(), fatalSignatures: z.array(z.string()), informationalLines: z.array(z.string()).optional() }).strict()), backend: descriptionSchema }).strict()

/** Resolve each confinement request on the same host as its filesystem and subprocess providers. */
export class SshSandboxProvider extends SandboxProvider {
  static inject = ['ssh']
  private description: SandboxBackendDescription | undefined

  override async confine(argv: readonly string[], policy: SandboxPolicy, signal?: AbortSignal): Promise<ConfinedArgv> {
    signal?.throwIfAborted()
    try {
      const confined = await this.ctx.ssh.request('sandbox', { argv, policy }, factsSchema, signal)
      signal?.throwIfAborted()
      const { backend, ...facts } = confined
      if (backend !== null) this.description = backend
      return {
        ...facts,
        runnerFailureRules: facts.runnerFailureRules.map(rule => ({
          fatalSignatures: rule.fatalSignatures,
          ...(rule.allowedExitCodes === undefined ? {} : { allowedExitCodes: rule.allowedExitCodes }),
          ...(rule.informationalLines === undefined ? {} : { informationalLines: rule.informationalLines }),
        })),
      }
    } catch (error) {
      signal?.throwIfAborted()
      throw new SandboxUnavailableError(policy.mode, error instanceof Error ? error.message : String(error))
    }
  }

  /**
   * Report the backend observed by the latest successful confinement.
   * @param signal - checks cancellation before returning the current description.
   * @returns the remote backend description, or `undefined` before the first confinement or when absent.
   */
  override describe(signal?: AbortSignal): Promise<SandboxBackendDescription | undefined> {
    return Promise.resolve().then(() => {
      signal?.throwIfAborted()
      return this.description
    })
  }
}

export default SshSandboxProvider
