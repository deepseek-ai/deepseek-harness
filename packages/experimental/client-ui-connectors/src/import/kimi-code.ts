/** The import adapter of Kimi Code: locates its user-level `mcp.json` and reads the MCP servers the file holds. */
import { join } from 'node:path'
import { blockedServer, Fields, fileIn, isTable, tableAt, type FoundServer, type ImportAdapter, type Table } from './adapter.ts'

/** The transport Kimi Code reads an entry as; undefined when the entry names none and has neither a `command` nor a `url`. */
function transportOf(entry: Table, fields: Fields): string | undefined {
  if ('transport' in entry) return fields.text('transport')
  if (typeof entry.command === 'string') return 'stdio'
  if (typeof entry.url === 'string') return 'http'
  return undefined
}

function commandServer(name: string, fields: Fields): FoundServer {
  const command = fields.text('command')
  const args = fields.list('args')
  const cwd = fields.text('cwd') ?? ''
  const disabled = fields.flag('enabled') === false
  const executor = fields.text('executor') ?? 'local'
  const environment = fields.text('environment_id') ?? 'local'
  if (command === undefined || fields.bad !== undefined) return blockedServer({ name }, { kind: 'entry', detail: fields.bad ?? 'command' })
  // Kimi Code starts no command with another executor.
  if (executor !== 'local') return blockedServer({ name }, { kind: 'entry', detail: 'executor' })
  if (environment !== 'local') return blockedServer({ name }, { kind: 'environment', detail: environment })
  return { name, disabled, transport: 'stdio', command, args, cwd }
}

function remoteServer(name: string, fields: Fields): FoundServer {
  const url = fields.text('url')
  const disabled = fields.flag('enabled') === false
  if (url === undefined || fields.bad !== undefined) return blockedServer({ name }, { kind: 'entry', detail: fields.bad ?? 'url' })
  return { name, disabled, transport: 'streamable-http', url }
}

function server(name: string, entry: unknown): FoundServer {
  if (!isTable(entry)) return blockedServer({ name }, { kind: 'entry', detail: `mcpServers.${name}` })
  const fields = new Fields(entry)
  const transport = transportOf(entry, fields)
  if (transport === undefined) return blockedServer({ name }, { kind: 'entry', detail: fields.bad ?? 'command' })
  if (transport === 'stdio') return commandServer(name, fields)
  if (transport === 'http') return remoteServer(name, fields)
  return blockedServer({ name }, { kind: 'transport', detail: transport })
}

function read(text: string): FoundServer[] {
  const document: unknown = JSON.parse(text)
  if (!isTable(document)) throw /* plain-error: read() fails as its parser does; the caller reports an unparseable file. */ new TypeError('the document is not an object')
  return Object.entries(tableAt(document, 'mcpServers')).map(([name, entry]) => server(name, entry))
}

/**
 * Reads the `mcpServers` entries of the Kimi Code `mcp.json`, which lies in the directory `KIMI_CODE_HOME` names, or in
 * `.kimi-code` under the home directory. Kimi Code reads an entry by its `transport`, and one without a `transport` as a
 * command when it has a `command`, or else as a remote server when it has a `url`; it reads no `type`. Of a command the
 * adapter reads the arguments and the working directory, and of a remote server the URL alone: it reads no environment
 * variable, header, token, or OAuth setting. A command whose `executor` or `environment_id` is not `local` yields no
 * server. Reading throws when the text is not JSON, or the document or `mcpServers` is not an object.
 */
export const kimiCodeAdapter: ImportAdapter<'kimi-code'> = {
  kind: 'kimi-code',
  locate: (inherited, home) => fileIn(inherited('KIMI_CODE_HOME'), join(home, '.kimi-code'), 'mcp.json'),
  read,
}
