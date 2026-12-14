/** The import adapter of Codex: locates its user-level `config.toml` and reads the MCP servers the file holds. */
import { join } from 'node:path'
import { parse } from 'smol-toml'
import { blockedServer, entryBlock, Fields, fileIn, isTable, type FoundServer, type ImportAdapter } from './adapter.ts'
import type { ImportBlock } from '../types.ts'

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

function commandServer(name: string, fields: Fields, command: string): FoundServer {
  const args = fields.list('args')
  const cwd = fields.text('cwd') ?? ''
  const { disabled, elsewhere } = general(fields)
  const blocked: ImportBlock | undefined = entryBlock(fields.bad)
    ?? (APP_ENTRY_NAMES.has(name) && isAppCommand(command) ? { kind: 'app-entry' } : undefined)
    ?? (elsewhere === undefined ? undefined : { kind: 'environment', detail: elsewhere })
  if (blocked !== undefined) return blockedServer({ name }, blocked)
  return { name, disabled, transport: 'stdio', command, args, cwd }
}

function remoteServer(name: string, fields: Fields, url: string): FoundServer {
  const { disabled, elsewhere } = general(fields)
  const blocked: ImportBlock | undefined = entryBlock(fields.bad)
    ?? (elsewhere === undefined ? undefined : { kind: 'environment', detail: elsewhere })
  if (blocked !== undefined) return blockedServer({ name }, blocked)
  return { name, disabled, transport: 'streamable-http', url }
}

function read(text: string): FoundServer[] {
  const servers = parse(text).mcp_servers ?? {}
  if (!isTable(servers)) throw /* plain-error: read() fails as its parser does; the caller reports an unparseable file. */ new TypeError('mcp_servers is not a table')
  return Object.entries(servers).map(([name, entry]) => {
    if (!isTable(entry)) return blockedServer({ name }, { kind: 'entry', detail: `mcp_servers.${name}` })
    const fields = new Fields(entry)
    const command = fields.text('command')
    if (command !== undefined) return commandServer(name, fields, command)
    const url = fields.text('url')
    if (url !== undefined) return remoteServer(name, fields, url)
    return blockedServer({ name }, { kind: 'entry', detail: fields.bad ?? 'command' })
  })
}

/**
 * Reads the `mcp_servers` entries of the Codex `config.toml`, which lies in the directory `CODEX_HOME` names, or in
 * `.codex` under the home directory. Codex reads an entry with a `command` as a command and any other entry with a
 * `url` as a remote server. Of a command the adapter reads the arguments and the working directory, and of a remote
 * server the URL alone: it reads no environment variable, header, token, or OAuth setting. Reading throws when the text
 * is not TOML or `mcp_servers` is not a table.
 */
export const codexAdapter: ImportAdapter<'codex'> = {
  kind: 'codex',
  locate: (inherited, home) => fileIn(inherited('CODEX_HOME'), join(home, '.codex'), 'config.toml'),
  read,
}
