/** The import adapter of Antigravity: locates its user-level `mcp_config.json` and reads the MCP servers the file holds. */
import { resolve } from 'node:path'
import { blockedServer, Fields, isTable, tableAt, userHome, type FoundServer, type ImportAdapter } from './adapter.ts'

function server(name: string, entry: unknown): FoundServer {
  if (!isTable(entry)) return blockedServer({ name }, { kind: 'entry', detail: `mcpServers.${name}` })
  const fields = new Fields(entry)
  const disabled = fields.flag('disabled') === true
  const command = fields.text('command')
  if (command !== undefined) {
    const args = fields.list('args')
    const cwd = fields.text('cwd') ?? ''
    if (fields.bad !== undefined) return blockedServer({ name }, { kind: 'entry', detail: fields.bad })
    return { name, disabled, transport: 'stdio', command, args, cwd }
  }
  // Antigravity accepts `serverUrl` as another key of the URL.
  const url = fields.text('url') ?? fields.text('serverUrl')
  if (url === undefined || fields.bad !== undefined) return blockedServer({ name }, { kind: 'entry', detail: fields.bad ?? 'command' })
  return { name, disabled, transport: 'streamable-http', url }
}

function read(text: string): FoundServer[] {
  // Antigravity creates the file empty.
  if (text.trim() === '') return []
  const document: unknown = JSON.parse(text)
  if (!isTable(document)) throw /* plain-error: read() fails as its parser does; the caller reports an unparseable file. */ new TypeError('the document is not an object')
  return Object.entries(tableAt(document, 'mcpServers')).map(([name, entry]) => server(name, entry))
}

/**
 * Reads the `mcpServers` entries of the Antigravity `mcp_config.json`, which lies in `.gemini/config` under the home
 * directory, the one `HOME` names, or else `USERPROFILE`; no variable of Antigravity names another directory.
 * Antigravity reads an entry with a `command` as a command, and one with a `url` or a `serverUrl` as a streamable HTTP
 * server; `disabled` switches a server off. Of a command the adapter reads the arguments and the working directory,
 * and of a remote server the URL alone: it reads no environment variable, header, or OAuth setting. An empty file
 * holds no server. Reading throws when the text is not JSON, or the document or `mcpServers` is not an object.
 */
export const antigravityAdapter: ImportAdapter<'antigravity'> = {
  kind: 'antigravity',
  locate: (inherited, home) => resolve(userHome(inherited, home), '.gemini', 'config', 'mcp_config.json'),
  read,
}
