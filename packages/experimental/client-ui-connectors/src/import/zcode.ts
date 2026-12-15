/** The import adapter of ZCode: locates its user-level `config.json` and reads the MCP servers the file holds. */
import { resolve } from 'node:path'
import { blockedServer, Fields, isTable, tableAt, type FoundServer, type ImportAdapter, type Table } from './adapter.ts'

// The `type` values ZCode reads as a streamable HTTP server: its CLI reads `remote` as `http`, and the server form of
// its desktop application saves `streamableHttp`.
const REMOTE_TYPES = new Set(['http', 'remote', 'streamableHttp'])

/** The type ZCode reads an entry as; undefined when the entry names none and has neither a `command` nor a `url`. */
function typeOf(entry: Table): string | undefined {
  if (typeof entry.type === 'string') return entry.type
  if (typeof entry.command === 'string') return 'stdio'
  if (typeof entry.url === 'string') return 'http'
  return undefined
}

function server(name: string, entry: unknown): FoundServer {
  if (!isTable(entry)) return blockedServer({ name }, { kind: 'entry', detail: `mcp.servers.${name}` })
  const fields = new Fields(entry)
  const type = typeOf(entry)
  // Older ZCode versions wrote the switch as `enable`.
  const disabled = fields.flag('enabled') === false || fields.flag('enable') === false
  if (type === undefined) return blockedServer({ name }, { kind: 'entry', detail: fields.bad ?? 'command' })
  if (type === 'stdio') {
    const command = fields.text('command')
    const args = fields.list('args')
    const cwd = fields.text('cwd') ?? ''
    if (command === undefined || fields.bad !== undefined) return blockedServer({ name }, { kind: 'entry', detail: fields.bad ?? 'command' })
    return { name, disabled, transport: 'stdio', command, args, cwd }
  }
  if (!REMOTE_TYPES.has(type)) return blockedServer({ name }, { kind: 'transport', detail: type })
  const url = fields.text('url')
  if (url === undefined || fields.bad !== undefined) return blockedServer({ name }, { kind: 'entry', detail: fields.bad ?? 'url' })
  return { name, disabled, transport: 'streamable-http', url }
}

function read(text: string): FoundServer[] {
  const document: unknown = JSON.parse(text)
  if (!isTable(document)) throw /* plain-error: read() fails as its parser does; the caller reports an unparseable file. */ new TypeError('the document is not an object')
  return Object.entries(tableAt(tableAt(document, 'mcp'), 'servers')).map(([name, entry]) => server(name, entry))
}

/** The home directory as the ZCode desktop application finds it: the one `HOME` names, or else `USERPROFILE`. */
function userHome(inherited: (name: string) => string | undefined, home: string): string {
  return inherited('HOME')?.trim() || inherited('USERPROFILE')?.trim() || home
}

/**
 * Reads the `mcp.servers` entries of the ZCode `config.json`, which lies in `.zcode/cli` under the home directory; no
 * variable of ZCode names another directory. ZCode reads an entry by its `type`, and one without a `type` as a command
 * when it has a `command`, or else as a remote server when it has a `url`. Of a command the adapter reads the arguments
 * and the working directory, and of a remote server the URL alone: it reads no environment variable, header, or OAuth
 * setting. Reading throws when the text is not JSON, or the document, `mcp`, or `mcp.servers` is not an object.
 */
export const zcodeAdapter: ImportAdapter<'zcode'> = {
  kind: 'zcode',
  locate: (inherited, home) => resolve(userHome(inherited, home), '.zcode', 'cli', 'config.json'),
  read,
}
