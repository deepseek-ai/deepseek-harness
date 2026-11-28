/** Reads the MCP servers of a Claude Code `.claude.json` as import candidates, by the rules Claude Code applies to an entry. */
import {
  blockedCandidate, candidateOf, entryBlock, Fields, isTable, templateText, type ImportCandidate, type SpecRow, type Table,
} from './import-shared.ts'
import type { ImportBlock } from './types.ts'

// The `type` values Claude Code reads as a streamable HTTP server.
const REMOTE_TYPES = new Set(['http', 'streamable-http'])
// Claude Code ignores a smaller per-server `timeout`.
const MIN_TIMEOUT_MS = 1000

/** What the file states about an entry outside the entry itself. */
interface Scope {
  /** The project directory of a local-scope entry. */
  readonly project?: string | undefined
  /** Whether the project has the entry switched off. */
  readonly disabled: boolean
}

/** The table a field holds, empty when the field is absent or null. */
function tableAt(owner: Table, key: string): Table {
  const value = owner[key] ?? {}
  if (!isTable(value)) throw new TypeError(`${key} is not an object`)
  return value
}

/** Claude Code expands `${NAME}` in a header or environment value, so only a value without one is literal text. */
function row([key, value]: readonly [string, string]): SpecRow {
  const converted = templateText(value, true)
  return { key, value: converted, literal: converted === value }
}

function candidate(name: string, entry: unknown, scope: Scope): ImportCandidate {
  const { project } = scope
  if (!isTable(entry)) return blockedCandidate({ name, project }, { kind: 'entry', detail: `mcpServers.${name}` })
  const fields = new Fields(entry)
  // Claude Code reads an entry without a `type` as a command.
  const type = fields.text('type') ?? 'stdio'
  const command = fields.text('command')
  const url = fields.text('url')
  const timeout = fields.number('timeout')
  const spec = {
    name,
    project,
    disabled: scope.disabled,
    toolCallTimeoutMs: timeout === undefined || timeout < MIN_TIMEOUT_MS ? undefined : timeout,
  }
  const target = templateText(url ?? '', true)
  if (type === 'stdio') {
    const args = fields.list('args').map(arg => templateText(arg, true))
    const env = fields.pairs('env').map(row)
    if (command === undefined) {
      // An entry with a `url` and no `type` is a remote server whose `type` is missing.
      return blockedCandidate({ name, project, target }, { kind: 'entry', detail: fields.bad ?? (url === undefined ? 'command' : 'type') })
    }
    const line = { command: templateText(command, true), args }
    if (fields.bad !== undefined) {
      return blockedCandidate({ name, project, transport: 'stdio', target: [line.command, ...args].join(' ') }, { kind: 'entry', detail: fields.bad })
    }
    // A local-scope command runs in its project directory.
    return candidateOf({ ...spec, transport: 'stdio', ...line, env, cwd: templateText(project ?? '', false) })
  }
  if (!REMOTE_TYPES.has(type)) return blockedCandidate({ name, project, target }, { kind: 'transport', detail: type })
  const headers = fields.pairs('headers').map(row)
  const oauth = fields.nested('oauth')
  const clientId = oauth.text('clientId') ?? ''
  const scopes = oauth.text('scopes') ?? ''
  const blocked: ImportBlock | undefined = entryBlock(fields.bad ?? (url === undefined ? 'url' : undefined))
    ?? (fields.has('headersHelper') ? { kind: 'helper', detail: 'headersHelper' } : undefined)
  if (blocked !== undefined) return blockedCandidate({ name, project, transport: 'streamable-http', target }, blocked)
  return candidateOf({ ...spec, transport: 'streamable-http', url: target, headers, clientId, scope: scopes })
}

/**
 * Read the servers of a Claude Code `.claude.json`: the user-scope servers under `mcpServers`, then each project's
 * local-scope servers under `projects.<directory>.mcpServers`. Claude Code expands `${NAME}` from its environment in a
 * command, an argument, a URL, and a header or environment value, which the import writes as the credential reference
 * `NAME`; any other `${…}` form blocks the entry.
 * @param text - the file's text.
 * @returns one candidate per entry, the user-scope entries first.
 * @throws when the text is not JSON, or the document or one of the tables that hold servers is not an object.
 */
export function readClaudeCodeServers(text: string): ImportCandidate[] {
  const document: unknown = JSON.parse(text)
  if (!isTable(document)) throw new TypeError('the document is not an object')
  const user = Object.entries(tableAt(document, 'mcpServers')).map(([name, entry]) => candidate(name, entry, { disabled: false }))
  const projects = tableAt(document, 'projects')
  const local = Object.keys(projects).flatMap((project) => {
    const settings = tableAt(projects, project)
    // The `/mcp` panel records a server the user switched off for the project here.
    const off = settings.disabledMcpServers
    return Object.entries(tableAt(settings, 'mcpServers')).map(([name, entry]) => candidate(name, entry, {
      project, disabled: Array.isArray(off) && off.includes(name),
    }))
  })
  return [...user, ...local]
}
