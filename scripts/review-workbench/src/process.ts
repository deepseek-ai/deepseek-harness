/** Pass only the platform, transport and authentication settings needed by each executable. */
import { execFileSync } from 'node:child_process'

const platform = new Set([
  'PATH', 'PATHEXT', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'SYSTEMROOT', 'WINDIR', 'COMSPEC',
  'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'XDG_CONFIG_HOME', 'APPDATA', 'LOCALAPPDATA',
])
const transport = /^(HTTPS?_PROXY|ALL_PROXY|NO_PROXY|SSL_CERT_FILE|SSL_CERT_DIR|SSH_AUTH_SOCK|GIT_SSL_CAINFO)$/i
const github = /^(GH_TOKEN|GITHUB_TOKEN|GH_CONFIG_DIR|GH_HOST)$/

/**
 * Prepare a noninteractive command with a bounded network wait.
 * @param tool - Only gh receives the GitHub token.
 * @param network - Apply a timeout to API and fetch operations.
 * @returns Environment and execution options for a child process.
 */
export function commandOptions(tool: 'git' | 'gh', network: boolean) {
  const env: NodeJS.ProcessEnv = { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' }
  for (const [key, value] of Object.entries(process.env)) {
    if (platform.has(key.toUpperCase()) || (network && transport.test(key)) || (tool === 'gh' && github.test(key))) env[key] = value
  }
  if (tool === 'git') {
    for (const key of ['GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_GLOBAL']) {
      if (process.env[key]) env[key] = process.env[key]
    }
  }
  if (!network) return { env }
  const timeout = Number(process.env.REVIEW_NETWORK_TIMEOUT_MS ?? 120_000)
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2_147_483_647)
    throw new Error('REVIEW_NETWORK_TIMEOUT_MS must be between 1 and 2147483647.')
  return { env, timeout }
}

/**
 * Invoke gh once, with request data on standard input.
 * @param args - API arguments.
 * @param input - Optional JSON request body.
 * @returns Decoded response for validation by the calling endpoint.
 */
export function gh(args: string[], input?: object): unknown {
  const answer = execFileSync('gh', args, {
    ...commandOptions('gh', true),
    input: JSON.stringify(input),
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  return JSON.parse(answer)
}

/**
 * Report an entry point failure without logging request bodies.
 * @param error - Rejected command or API operation.
 */
export function commandFailed(error: unknown) {
  console.error(error instanceof Error ? error.message : String(error))
  if (error instanceof Error && 'stderr' in error && Buffer.isBuffer(error.stderr))
    console.error(error.stderr.toString().trim())
  process.exitCode = 1
}
