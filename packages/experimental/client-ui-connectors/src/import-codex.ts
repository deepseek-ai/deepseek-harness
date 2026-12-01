/** Reads the MCP servers of a Codex `config.toml` as import candidates, by the rules Codex applies to an entry. */
import { parse } from 'smol-toml'
import { blockedCandidate, candidateOf, entryBlock, Fields, isTable, type ImportCandidate } from './import-shared.ts'
import type { ImportBlock } from './types.ts'

// The Codex desktop application writes entries with these names for the tools it bundles.
const APP_ENTRY_NAMES = new Set(['node_repl', 'computer-use'])

/** Whether a command with an app entry name runs a tool inside the application's bundle; only the macOS forms are known. */
function isAppCommand(command: string): boolean {
  return command.includes('/ChatGPT.app/') || (!command.startsWith('/') && command.includes('.app/'))
}

/** The fields Codex reads on an entry of either kind; `elsewhere` names an environment other than this machine. */
function general(fields: Fields) {
  const environment = fields.text('environment_id')
  return {
    disabled: fields.flag('enabled') === false,
    elsewhere: environment === undefined || environment === 'local' ? undefined : environment,
  }
}

function commandServer(name: string, fields: Fields, command: string): ImportCandidate {
  const args = fields.list('args')
  const cwd = fields.text('cwd') ?? ''
  const { disabled, elsewhere } = general(fields)
  const blocked: ImportBlock | undefined = entryBlock(fields.bad)
    ?? (APP_ENTRY_NAMES.has(name) && isAppCommand(command) ? { kind: 'app-entry' } : undefined)
    ?? (elsewhere === undefined ? undefined : { kind: 'environment', detail: elsewhere })
  if (blocked !== undefined) return blockedCandidate({ name }, blocked)
  return candidateOf({ name, disabled, transport: 'stdio', command, args, cwd })
}

function remoteServer(name: string, fields: Fields, url: string): ImportCandidate {
  const { disabled, elsewhere } = general(fields)
  const blocked: ImportBlock | undefined = entryBlock(fields.bad)
    ?? (elsewhere === undefined ? undefined : { kind: 'environment', detail: elsewhere })
  if (blocked !== undefined) return blockedCandidate({ name }, blocked)
  return candidateOf({ name, disabled, transport: 'streamable-http', url })
}

/**
 * Read the servers of a Codex `config.toml`. Codex reads an entry with a `command` as a command and any other entry
 * with a `url` as a remote server. Of a command the import reads the arguments and the working directory, and of a
 * remote server the URL alone: it reads no environment variable, header, token, or OAuth setting. Codex expands no
 * expression, so a `${…}` in a field the MCP manager expands blocks the entry.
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
    if (command !== undefined) return commandServer(name, fields, command)
    const url = fields.text('url')
    if (url !== undefined) return remoteServer(name, fields, url)
    return blockedCandidate({ name }, { kind: 'entry', detail: fields.bad ?? 'command' })
  })
}
