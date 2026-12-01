/** Reads the MCP servers of a Claude Code `.claude.json` as import candidates, by the rules Claude Code applies to an entry. */
import { blockedCandidate, candidateOf, Fields, isTable, type ImportCandidate, type Table } from './import-shared.ts'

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
  if (!isTable(value)) throw new TypeError(`${key} is not an object`)
  return value
}

function candidate(name: string, entry: unknown, { project, disabled }: Scope): ImportCandidate {
  if (!isTable(entry)) return blockedCandidate({ name, project }, { kind: 'entry', detail: `mcpServers.${name}` })
  const fields = new Fields(entry)
  // Claude Code reads an entry without a `type` as a command.
  const type = fields.text('type') ?? 'stdio'
  const command = fields.text('command')
  const url = fields.text('url')
  if (type === 'stdio') {
    const args = fields.list('args')
    if (command === undefined || fields.bad !== undefined) {
      // An entry with a `url` and no `type` is a remote server whose `type` is missing.
      return blockedCandidate({ name, project }, { kind: 'entry', detail: fields.bad ?? (url === undefined ? 'command' : 'type') })
    }
    // A local-scope command runs in its project directory.
    return candidateOf({ name, project, disabled, transport: 'stdio', command, args, cwd: project ?? '' })
  }
  if (!REMOTE_TYPES.has(type)) return blockedCandidate({ name, project }, { kind: 'transport', detail: type })
  if (url === undefined || fields.bad !== undefined) return blockedCandidate({ name, project }, { kind: 'entry', detail: fields.bad ?? 'url' })
  return candidateOf({ name, project, disabled, transport: 'streamable-http', url })
}

/**
 * Read the servers of a Claude Code `.claude.json`: the user-scope servers under `mcpServers`, then each project's
 * local-scope servers under `projects.<directory>.mcpServers`. Of a command the import reads the arguments, and of a
 * remote server the URL alone: it reads no environment variable, header, or OAuth setting. Claude Code expands
 * `${NAME}` from its environment in a command, an argument, and a URL, which no import does, so a `${…}` in one of them
 * blocks the entry.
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
