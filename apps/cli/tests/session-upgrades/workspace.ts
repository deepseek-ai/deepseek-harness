/** Disposable project and home for one recording or one upgrade attempt. */
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import type { HarnessSession } from '@deepseek-ai/dsh-sdk-client'
import { failAfter } from './process.ts'

/** Keep the optional Session upload separate from the explicitly requested inference. */
export const disableSessionUpload = '- id: session-log-deepseek\n  config:\n    enabled: false\n'

/**
 * Allocate an isolated POSIX project. Both candidate launches share this home.
 * @returns Private paths and cleanup for the caller to await after all children exit.
 */
export async function workspace() {
  // The writer stores absolute paths. POSIX TMPDIR can identify the contributor.
  const parent = process.platform === 'win32' ? tmpdir() : '/tmp'
  const root = await mkdtemp(join(await realpath(parent), 'dsh-upgrade-'))
  const home = join(root, 'home')
  const project = join(root, 'project')
  const dispose = () => rm(root, { recursive: true, force: true })
  try {
    await mkdir(home)
    await mkdir(project)
    return { root, project, home, dispose, [Symbol.asyncDispose]: dispose }
  } catch (error) {
    return failAfter(error, dispose)
  }
}

/** Live credentials stay paired with the configured endpoint. Omission uses the release's default. */
export interface LiveModel {
  apiKey: string
  baseURL?: string
}

/** Only a local endpoint with a disposable key or an explicitly requested live provider. */
export type Model = { url: string } | LiveModel

/**
 * Resolve the two live provider settings without copying other launch variables.
 * @param env - launcher environment, consulted only for live operations.
 * @returns API key and optional endpoint for the selected model route.
 */
export function liveModel(env: NodeJS.ProcessEnv): LiveModel {
  const { DEEPSEEK_API_KEY: apiKey, DEEPSEEK_BASE_URL: baseURL } = env
  if (!apiKey) throw new Error('Set DEEPSEEK_API_KEY for live DeepSeek requests.')
  if (baseURL === undefined) return { apiKey }
  if (!URL.canParse(baseURL) || !['https:', 'http:'].includes(new URL(baseURL).protocol)) {
    throw new Error('Set DEEPSEEK_BASE_URL to a model endpoint or remove it.')
  }
  return { apiKey, baseURL }
}

/**
 * Construct the complete CLI environment without inheriting machine credentials or configuration.
 * @param paths - disposable project paths.
 * @param model - local provider or live DeepSeek credential.
 * @returns Environment for the dsh subprocess.
 */
export function environment(paths: Awaited<ReturnType<typeof workspace>>, model: Model): NodeJS.ProcessEnv {
  const bins = [dirname(process.execPath), '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']
  // CI extracts its verified bubblewrap archive outside the system executable directories.
  if (process.env.DSH_TEST_BWRAP_DIR) bins.unshift(process.env.DSH_TEST_BWRAP_DIR)
  const env: NodeJS.ProcessEnv = {
    PATH: bins.join(delimiter),
    HOME: paths.root, DSH_HOME: paths.home, TMPDIR: paths.root, TZ: 'UTC', LANG: 'en_US.UTF-8',
    DSH_TELEMETRY_DISABLED: '1',
  }
  if ('url' in model) return { ...env, DEEPSEEK_API_KEY: 'local-upgrade-test', DEEPSEEK_BASE_URL: model.url }
  env.DEEPSEEK_API_KEY = model.apiKey
  if (model.baseURL !== undefined) env.DEEPSEEK_BASE_URL = model.baseURL
  return env
}

/**
 * Wait for a complete SDK activity, including notifications after the prompt RPC.
 * The caller owns client shutdown on timeout as well as on success.
 * @param session - single Session being driven by this test.
 * @param prompt - user input or native SDK command.
 * @param signal - interrupt an in-flight turn before closing its client.
 * @returns Final text for the completed turn.
 */
export async function turn(session: HarnessSession, prompt: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const { promise, reject } = Promise.withResolvers<never>()
  const stop = () => { reject(signal.reason) }
  signal.addEventListener('abort', stop, { once: true })
  const timer = setTimeout(() => { reject(new Error('Timed out waiting for SDK turn completion')) }, 180_000)
  try {
    const result = await Promise.race([session.run(prompt), promise])
    if (result.sessionId !== session.id) throw new Error(`SDK returned a different Session: ${result.sessionId}`)
    if (result.finishReason !== 'completed') {
      throw new Error(`SDK ended with ${result.finishReason}`)
    }
    return result.finalResponse
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  }
}
