/** The import adapter of Claude Code: locates its `.claude.json` and reads the MCP servers the file holds. */
import { blockedServer, Fields, fileIn, isTable, type FoundServer, type ImportAdapter, type Table } from './adapter.ts'

// The `type` values Claude Code reads as a streamable HTTP server.
const REMOTE_TYPES = new Set(['http', 'streamable-http'])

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
  if (!isTable(value)) throw /* plain-error: read() fails as its parser does; the caller reports an unparseable file. */ new TypeError(`${key} is not an object`)
  return value
}

function server(name: string, entry: unknown, { project, disabled }: Scope): FoundServer {
  if (!isTable(entry)) return blockedServer({ name, project }, { kind: 'entry', detail: `mcpServers.${name}` })
  const fields = new Fields(entry)
  // Claude Code reads an entry without a `type` as a command.
  const type = fields.text('type') ?? 'stdio'
  const command = fields.text('command')
  const url = fields.text('url')
  if (type === 'stdio') {
    const args = fields.list('args')
    if (command === undefined || fields.bad !== undefined) {
      // An entry with a `url` and no `type` is a remote server whose `type` is missing.
      return blockedServer({ name, project }, { kind: 'entry', detail: fields.bad ?? (url === undefined ? 'command' : 'type') })
    }
    // A local-scope command runs in its project directory.
    return { name, project, disabled, transport: 'stdio', command, args, cwd: project ?? '' }
  }
  if (!REMOTE_TYPES.has(type)) return blockedServer({ name, project }, { kind: 'transport', detail: type })
  if (url === undefined || fields.bad !== undefined) return blockedServer({ name, project }, { kind: 'entry', detail: fields.bad ?? 'url' })
  return { name, project, disabled, transport: 'streamable-http', url }
}

function read(text: string): FoundServer[] {
  const document: unknown = JSON.parse(text)
  if (!isTable(document)) throw /* plain-error: read() fails as its parser does; the caller reports an unparseable file. */ new TypeError('the document is not an object')
  const user = Object.entries(tableAt(document, 'mcpServers')).map(([name, entry]) => server(name, entry, { disabled: false }))
  const projects = tableAt(document, 'projects')
  const local = Object.keys(projects).flatMap((project) => {
    const settings = tableAt(projects, project)
    // The `/mcp` panel records a server the user switched off for the project here.
    const off = settings.disabledMcpServers
    return Object.entries(tableAt(settings, 'mcpServers')).map(([name, entry]) => server(name, entry, {
      project, disabled: Array.isArray(off) && off.includes(name),
    }))
  })
  return [...user, ...local]
}

/**
 * Reads the servers of the Claude Code `.claude.json`, which lies in the directory `CLAUDE_CONFIG_DIR` names, or in the
 * home directory: the user-scope servers under `mcpServers`, then each project's local-scope servers under
 * `projects.<directory>.mcpServers`. Of a command the adapter reads the arguments, and of a remote server the URL alone:
 * it reads no environment variable, header, or OAuth setting. A `${NAME}`, which Claude Code expands from its
 * environment, is returned as the file writes it. Reading throws when the text is not JSON, or the document or one of
 * the tables that hold servers is not an object.
 */
export const claudeCodeAdapter: ImportAdapter<'claude-code'> = {
  kind: 'claude-code',
  locate: (inherited, home) => fileIn(inherited('CLAUDE_CONFIG_DIR'), home, '.claude.json'),
  read,
}
