/** Reads the MCP servers of a Codex `config.toml` as import candidates, by the rules Codex applies to an entry. */
import { parse } from 'smol-toml'
import {
  blockedCandidate, candidateOf, entryBlock, Fields, isTable, reference, SENSITIVE_NAME, templateText, type ImportCandidate,
} from './import-shared.ts'
import type { ImportBlock } from './types.ts'

// The Codex desktop application writes entries with these names for the tools it bundles.
const APP_ENTRY_NAMES = new Set(['node_repl', 'computer-use'])
// Codex refuses these fields on an entry with a `command`.
const REMOTE_ONLY = [
  'url', 'bearer_token_env_var', 'bearer_token', 'http_headers_helper', 'http_headers', 'env_http_headers', 'oauth', 'oauth_resource', 'auth',
]
// Codex refuses these fields on an entry with a `url` and no `command`.
const COMMAND_ONLY = ['args', 'env', 'env_vars', 'cwd', 'bearer_token']

/** One `env_vars` item: a variable name, or a table that also names where Codex reads the variable. */
type EnvVar = string | { readonly name: string; readonly source?: 'local' | 'remote' }

function isEnvVars(value: unknown): value is readonly EnvVar[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string'
    || (isTable(item) && typeof item.name === 'string' && (item.source === undefined || item.source === 'local' || item.source === 'remote')))
}

/** Whether a command with an app entry name runs a tool inside the application's bundle; only the macOS forms are known. */
function isAppCommand(command: string): boolean {
  return command.includes('/ChatGPT.app/') || (!command.startsWith('/') && command.includes('.app/'))
}

/** The fields Codex reads on an entry of either kind; `elsewhere` names an environment other than this machine. */
function general(fields: Fields) {
  const startupSeconds = fields.number('startup_timeout_sec')
  const startupMs = fields.number('startup_timeout_ms')
  const toolSeconds = fields.number('tool_timeout_sec')
  const environment = fields.text('environment_id')
  return {
    disabled: fields.flag('enabled') === false,
    // Codex reads `startup_timeout_sec` before `startup_timeout_ms`.
    startupTimeoutMs: startupSeconds === undefined ? startupMs : Math.round(startupSeconds * 1000),
    toolCallTimeoutMs: toolSeconds === undefined ? undefined : Math.round(toolSeconds * 1000),
    elsewhere: environment === undefined || environment === 'local' ? undefined : environment,
  }
}

function commandServer(name: string, fields: Fields, command: string): ImportCandidate {
  const args = fields.list('args')
  const env = fields.pairs('env')
  const envVars = fields.read('env_vars', isEnvVars) ?? []
  const cwd = fields.text('cwd') ?? ''
  const { elsewhere, ...spec } = general(fields)
  const line = { command: templateText(command, false), args: args.map(arg => templateText(arg, false)) }
  const blocked: ImportBlock | undefined = entryBlock(fields.bad)
    ?? (APP_ENTRY_NAMES.has(name) && isAppCommand(command) ? { kind: 'app-entry' } : undefined)
    ?? (elsewhere === undefined ? undefined : { kind: 'environment', detail: elsewhere })
    ?? entryBlock(REMOTE_ONLY.find(key => fields.has(key)))
  if (blocked !== undefined) {
    return blockedCandidate({ name, transport: 'stdio', target: [line.command, ...line.args].join(' ') }, blocked)
  }
  const set = new Set(env.map(([key]) => key))
  // Codex passes a command the variables `env_vars` names from its own environment. The MCP manager passes every
  // inherited variable except the credential-named ones, which the entry therefore reads by reference.
  const inherited = envVars.flatMap(item => typeof item === 'string' ? [item] : item.source === 'remote' ? [] : [item.name])
    .filter(variable => SENSITIVE_NAME.test(variable) && !set.has(variable))
  return candidateOf({
    name, ...spec, transport: 'stdio',
    ...line,
    env: [
      ...env.map(([key, value]) => ({ key, value, literal: true })),
      ...inherited.map(variable => ({ key: variable, value: reference(variable), literal: false })),
    ],
    cwd: templateText(cwd, false),
  })
}

function remoteServer(name: string, fields: Fields, url: string): ImportCandidate {
  const headers = fields.pairs('http_headers')
  const envHeaders = fields.pairs('env_http_headers')
  const bearer = fields.text('bearer_token_env_var')
  const auth = fields.text('auth')
  const oauth = fields.nested('oauth')
  const clientId = oauth.text('client_id') ?? ''
  const scope = fields.list('scopes').join(' ')
  const { elsewhere, ...spec } = general(fields)
  const target = templateText(url, false)
  const blocked: ImportBlock | undefined = entryBlock(fields.bad)
    ?? (elsewhere === undefined ? undefined : { kind: 'environment', detail: elsewhere })
    ?? entryBlock(COMMAND_ONLY.find(key => fields.has(key)))
    ?? (fields.has('http_headers_helper') ? { kind: 'helper', detail: 'http_headers_helper' } : undefined)
    ?? (oauth.has('client_secret') ? { kind: 'client-secret' } : undefined)
    // `oauth` is the value Codex assumes; the other values name sign-ins only Codex performs.
    ?? (auth === undefined || auth === 'oauth' ? undefined : { kind: 'auth', detail: auth })
  if (blocked !== undefined) return blockedCandidate({ name, transport: 'streamable-http', target }, blocked)
  return candidateOf({
    name, ...spec, transport: 'streamable-http',
    url: target,
    headers: [
      ...headers.map(([key, value]) => ({ key, value, literal: true })),
      ...envHeaders.map(([key, variable]) => ({ key, value: reference(variable), literal: false })),
      ...bearer === undefined ? [] : [{ key: 'Authorization', value: `Bearer ${reference(bearer)}`, literal: false }],
    ],
    clientId,
    scope,
  })
}

/**
 * Read the servers of a Codex `config.toml`. Codex reads an entry with a `command` as a command and any other entry
 * with a `url` as a remote server, and expands no expression, so a `${…}` in a field the MCP manager expands blocks
 * the entry.
 * @param text - the file's text.
 * @returns one candidate per `mcp_servers` entry, in file order.
 * @throws when the text is not TOML or `mcp_servers` is not a table.
 */
export function readCodexServers(text: string): ImportCandidate[] {
  const servers = parse(text).mcp_servers ?? {}
  if (!isTable(servers)) throw new TypeError('mcp_servers is not a table')
  return Object.entries(servers).map(([name, entry]) => {
    if (!isTable(entry)) return blockedCandidate({ name }, { kind: 'entry', detail: `mcp_servers.${name}` })
    const fields = new Fields(entry)
    const command = fields.text('command')
    const url = fields.text('url')
    if (command !== undefined) return commandServer(name, fields, command)
    if (url !== undefined) return remoteServer(name, fields, url)
    return blockedCandidate({ name }, { kind: 'entry', detail: fields.bad ?? 'command' })
  })
}
