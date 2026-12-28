/** Subprocess providers use isolated profiles and local model servers. */
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { startMessagesFixture } from '../../../../packages/subagent/subagent-claude-code/tests/messages-fixture.ts'
import { startResponsesFixture } from '../../../../packages/subagent/subagent-codex/tests/responses-fixture.ts'
import type { workspace } from './workspace.ts'

/** External providers that create a delegated run in the released app. */
export type Delegate = 'acp' | 'dsh-sdk' | 'codex' | 'claude-code'

/**
 * Identify delegates that publish an independent DSH Session store.
 * @param delegate - provider selected by the plan.
 * @returns Whether to capture and verify the worker's own log.
 */
export function hasWorkerStore(delegate?: Delegate) {
  return delegate === 'acp' || delegate === 'dsh-sdk'
}

/** The independent worker's answer must reach the parent through the real provider. */
export const workerAnswer = 'Survey worker confirmed the southern area.'

/** A local endpoint, scoped to one recording even when patch construction fails. */
export class WorkerModel {
  server?: { requests: unknown[]; close(): Promise<void> }

  /** Drain the endpoint and ensure a real request reached it. */
  async [Symbol.asyncDispose]() {
    if (!this.server) return
    await this.server.close()
    assert(this.server.requests.length > 0, 'Expected local worker inference')
  }
}

/**
 * Start loopback inference for published companion CLIs or drive another installed dsh process.
 * @param owner - per-recording resources, closed after the parent CLI exits.
 * @param provider - selected delegated runtime.
 * @param paths - private home containing the worktree.
 * @param bin - exact npm writer used for both DSH processes.
 * @param env - isolated parent environment containing only a local model route.
 * @returns Patch with the published provider and its delegation tool.
 */
export async function delegatedProfile(
  owner: WorkerModel, provider: Delegate, paths: Awaited<ReturnType<typeof workspace>>,
  bin: string, env: NodeJS.ProcessEnv,
): Promise<string> {
  const home = join(paths.root, 'worker')
  await mkdir(home)
  const local = { HOME: paths.root, XDG_CONFIG_HOME: home, NO_PROXY: '127.0.0.1,localhost' }
  const reply = { kind: 'complete', text: workerAnswer } as const
  async function settings() {
    switch (provider) {
      case 'acp':
        return { command: process.execPath, args: [bin, '--profile', 'acp'], permission: 'reject', env: { ...env, DSH_HOME: home } }
      case 'dsh-sdk':
        return { dshBin: bin, profile: 'sdk', dshHome: home, model: 'deepseek-flash', env: { ...env, DSH_HOME: home } }
      case 'codex': {
        const server = await startResponsesFixture([reply])
        owner.server = server
        await writeFile(join(home, 'config.toml'), [
          'model = "fixture-model"', 'model_provider = "fixture"', 'sandbox_mode = "read-only"',
          'check_for_update_on_startup = false', 'disable_response_storage = true',
          '[model_providers.fixture]', 'name = "Survey"', 'base_url = "' + server.baseUrl + '"',
          'env_key = "OPENAI_API_KEY"', 'wire_api = "responses"', 'requires_openai_auth = false',
          '[analytics]', 'enabled = false', '',
        ].join('\n'))
        return { env: { ...local, CODEX_HOME: home, OPENAI_API_KEY: 'local-survey' } }
      }
      case 'claude-code': {
        const server = await startMessagesFixture(reply)
        owner.server = server
        return { env: {
          ...local, CLAUDE_CONFIG_DIR: home, ANTHROPIC_API_KEY: 'local-survey', ANTHROPIC_BASE_URL: server.baseUrl,
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: '1',
          DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
        } }
      }
    }
  }
  return JSON.stringify([
    { insert: [{ id: 'survey-worker', name: '@deepseek-ai/dsh-subagent-' + provider, config: await settings() }] },
    { id: 'tool-subagent', config: { provider, toolName: 'subagent', maxDepth: 'provider-managed' } },
  ])
}
