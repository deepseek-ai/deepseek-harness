/**
 * What the two import readers share: the candidate that an entry of a source file becomes, the reader of one entry's
 * fields, and the conversion of a readable entry to the draft and the entry fields an import writes.
 */
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { emptyDraft, validateDraft } from './server-form.ts'
import type { DraftRow, ImportBlock, ImportNote, ServerDraft, Transport } from './types.ts'

/** A parsed TOML table or JSON object whose values are unchecked. */
export type Table = Readonly<Record<string, unknown>>

/** What the preview shows of one found server. */
interface CandidateView {
  readonly name: string
  readonly project?: string | undefined
  readonly transport?: Transport | undefined
  readonly target: string
  readonly keys: readonly string[]
  readonly notes: readonly ImportNote[]
}

/**
 * One server a source file holds: blocked, or the draft an import saves with the entry fields outside the draft
 * (`raw`), and whether the import probes the saved server for an authorization requirement.
 */
export type ImportCandidate = CandidateView & (
  | { readonly blocked: ImportBlock }
  | { readonly draft: ServerDraft; readonly raw: Readonly<Record<string, JsonValue>>; readonly probe: boolean })

/** One header or environment row of a source entry. */
export interface SpecRow {
  readonly key: string
  readonly value: string
  /** Whether `value` is the source's literal text; otherwise it is template text for the MCP manager. */
  readonly literal: boolean
}

interface SpecBase {
  readonly name: string
  readonly project?: string | undefined
  /** Whether the source tool has the server switched off. */
  readonly disabled: boolean
  readonly startupTimeoutMs?: number | undefined
  readonly toolCallTimeoutMs?: number | undefined
}

/**
 * One readable source entry. `command`, each of `args`, `cwd`, and `url` are template text for the MCP manager, which
 * {@link templateText} makes of a source text; `clientId` and `scope` are empty when the source names none.
 */
export type ServerSpec = SpecBase & (
  | {
    readonly transport: 'stdio'
    readonly command: string
    readonly args: readonly string[]
    readonly env: readonly SpecRow[]
    readonly cwd: string
  }
  | {
    readonly transport: 'streamable-http'
    readonly url: string
    readonly headers: readonly SpecRow[]
    readonly clientId: string
    readonly scope: string
  })

/**
 * A copy of `SENSITIVE_ENV_PATTERN` of `@deepseek-ai/dsh-subprocess`: the MCP manager withholds inherited variables with
 * such names from a command, and the import stores their literal values as secrets.
 */
export const SENSITIVE_NAME = /KEY|PASSWORD|SECRET|TOKEN/i
const EXPRESSION = /\$\{[^}]*\}/g
const VARIABLE = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/
const REFERENCE = /^\$\{credential:[A-Za-z_][A-Za-z0-9_]*\}$/
// Stands for an expression the MCP manager cannot hold; the manager reads it as malformed, so no entry is written with it.
const MASK = '${…}'
const BEARER = /^Bearer (.+)$/
// A longer delay overflows a Node.js timer, which then fires at once.
const MAX_TIMER_DELAY_MS = 2_147_483_647

/**
 * Tell whether a parsed value is a table.
 * @param value - the value.
 * @returns whether it is an object other than an array.
 */
export function isTable(value: unknown): value is Table {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isText(value: unknown): value is string {
  return typeof value === 'string'
}

function isList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(isText)
}

function isPairs(value: unknown): value is Readonly<Record<string, string>> {
  return isTable(value) && Object.values(value).every(isText)
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isFlag(value: unknown): value is boolean {
  return typeof value === 'boolean'
}

/** Reads the fields of one source entry and keeps the first field whose value has another type than the one read. */
export class Fields {
  private readonly table: Table
  private readonly path: string
  private readonly seen: { bad?: string }

  /**
   * @param table - the entry.
   * @param path - the prefix of a nested table's field names.
   * @param seen - where the first field of another type is kept, shared with the entry a nested table belongs to.
   */
  constructor(table: Table, path = '', seen: { bad?: string } = {}) {
    this.table = table
    this.path = path
    this.seen = seen
  }

  /** The first field read so far whose value has another type than the one read, with the path of a nested field. */
  get bad(): string | undefined {
    return this.seen.bad
  }

  /**
   * Tell whether the entry sets a field.
   * @param key - the field.
   * @returns whether the field is present, with a value of any type.
   */
  has(key: string): boolean {
    return this.table[key] !== undefined
  }

  /**
   * Read a field whose value a guard accepts.
   * @param key - the field.
   * @param is - the guard.
   * @returns the value, or undefined when the field is absent or the guard refuses its value.
   */
  read<T>(key: string, is: (value: unknown) => value is T): T | undefined {
    const value = this.table[key]
    if (value === undefined || is(value)) return value
    this.seen.bad ??= `${this.path}${key}`
    return undefined
  }

  /**
   * Read a string field.
   * @param key - the field.
   * @returns the string, or undefined when the field is absent.
   */
  text(key: string): string | undefined {
    return this.read(key, isText)
  }

  /**
   * Read a field that lists strings.
   * @param key - the field.
   * @returns the strings, none when the field is absent.
   */
  list(key: string): readonly string[] {
    return this.read(key, isList) ?? []
  }

  /**
   * Read a field that maps names to strings.
   * @param key - the field.
   * @returns each name with its string, none when the field is absent.
   */
  pairs(key: string): readonly (readonly [string, string])[] {
    return Object.entries(this.read(key, isPairs) ?? {})
  }

  /**
   * Read a number field.
   * @param key - the field.
   * @returns the finite number, or undefined when the field is absent.
   */
  number(key: string): number | undefined {
    return this.read(key, isNumber)
  }

  /**
   * Read a boolean field.
   * @param key - the field.
   * @returns the boolean, or undefined when the field is absent.
   */
  flag(key: string): boolean | undefined {
    return this.read(key, isFlag)
  }

  /**
   * Read a field that holds a table.
   * @param key - the field.
   * @returns the table's fields, none when the field is absent.
   */
  nested(key: string): Fields {
    return new Fields(this.read(key, isTable) ?? {}, `${this.path}${key}.`, this.seen)
  }
}

/**
 * Write the template text that reads one credential reference.
 * @param name - the reference; a name the credentials service refuses yields text the import blocks.
 * @returns the text.
 */
export function reference(name: string): string {
  return `\${credential:${name}}`
}

/**
 * Rewrite a source text as template text for the MCP manager.
 * @param text - the source text.
 * @param variables - whether the source tool expands `${NAME}` from its environment.
 * @returns the text with each `${NAME}` as a credential reference when the tool expands it, and every other `${…}`
 * expression, which the MCP manager cannot hold, masked.
 */
export function templateText(text: string, variables: boolean): string {
  return text.replace(EXPRESSION, (part) => {
    const name = variables ? VARIABLE.exec(part)?.[1] : undefined
    return name === undefined ? MASK : reference(name)
  })
}

/**
 * Name the OAuth grant of an imported server, whose name need not have the form of a credential key segment.
 * @param name - the server name.
 * @returns the name in lower case with `-` for `_`, after `server-` when it does not start with a letter.
 */
export function grantName(name: string): string {
  const lower = name.toLowerCase().replaceAll('_', '-')
  return /^[a-z]/.test(lower) ? lower : `server-${lower}`
}

/**
 * Block an entry for one of its fields.
 * @param field - the field that is missing or that the import cannot read, or undefined when there is none.
 * @returns the block, or undefined without a field.
 */
export function entryBlock(field: string | undefined): ImportBlock | undefined {
  return field === undefined ? undefined : { kind: 'entry', detail: field }
}

/**
 * Describe a source entry no import can write.
 * @param shown - what the preview shows of the entry.
 * @param blocked - why the entry cannot be imported.
 * @returns the candidate.
 */
export function blockedCandidate(
  shown: Pick<CandidateView, 'name' | 'project'> & { readonly transport?: Transport; readonly target?: string }, blocked: ImportBlock,
): ImportCandidate {
  return { target: '', keys: [], notes: [], ...shown, blocked }
}

function isAuthorization(key: string): boolean {
  return key.trim().toLowerCase() === 'authorization'
}

/** The token of a literal `Authorization: Bearer <token>` header row. */
function bearerOf(row: SpecRow): string | undefined {
  return row.literal && isAuthorization(row.key) ? BEARER.exec(row.value)?.[1] : undefined
}

/** A literal value becomes a secret row when `secret` says so and it is not empty; any other literal value is copied. */
function draftRows(rows: readonly SpecRow[], secret: (row: SpecRow) => boolean): DraftRow[] {
  return rows.map(row => row.literal && row.value !== '' && secret(row)
    ? { key: row.key, value: row.value, secret: true }
    : { key: row.key, value: row.literal ? templateText(row.value, false) : row.value, secret: false })
}

function draftOf(spec: ServerSpec): ServerDraft {
  const base = { ...emptyDraft(), name: spec.name }
  if (spec.transport === 'stdio') {
    const env = draftRows(spec.env, row => SENSITIVE_NAME.test(row.key))
    return { ...base, transport: 'stdio', command: spec.command, args: spec.args, cwd: spec.cwd, env }
  }
  const tokens = spec.headers.map(bearerOf)
  const bearer = tokens.findIndex(token => token !== undefined)
  // A header that authorizes the request is the source's whole answer on authentication, so its OAuth fields are left out.
  const oauth = !spec.headers.some(row => isAuthorization(row.key)) && (spec.clientId.trim() !== '' || spec.scope.trim() !== '')
  return {
    ...base,
    url: spec.url,
    headers: draftRows(spec.headers.filter((_, index) => index !== bearer), () => true),
    auth: bearer >= 0 ? 'token' : oauth ? 'oauth' : 'none',
    token: tokens[bearer] ?? '',
    ...oauth ? { clientId: spec.clientId, scope: spec.scope } : {},
  }
}

function blockOf(
  draft: ServerDraft, rows: readonly DraftRow[], raw: Readonly<Record<string, JsonValue>>, timeout: number | undefined,
): ImportBlock | undefined {
  // The server form trims each argument and drops an empty one, so it cannot hold these.
  if (draft.args.some(arg => arg === '' || arg !== arg.trim())) return { kind: 'entry', detail: 'args' }
  const texts = [draft.command, ...draft.args, draft.cwd, draft.url, ...rows.filter(row => !row.secret).map(row => row.value)]
  if (texts.some(text => (text.match(EXPRESSION) ?? []).some(part => !REFERENCE.test(part)))) return { kind: 'template' }
  // The server row's schema, which the import checks before it writes, bounds every other number an import writes.
  if (timeout !== undefined && !(timeout >= 1 && timeout <= MAX_TIMER_DELAY_MS)) return { kind: 'schema' }
  const problems = validateDraft(draft, [], raw)
  return problems.length > 0 ? { kind: 'draft', problems } : undefined
}

/**
 * Convert a readable source entry.
 * @param spec - the entry.
 * @returns the candidate: blocked when the server form or the MCP manager cannot hold the entry, otherwise the draft
 * with literal header values, and the literal values of credential-named environment variables, as secrets to store.
 */
export function candidateOf(spec: ServerSpec): ImportCandidate {
  const draft = draftOf(spec)
  const stdio = spec.transport === 'stdio'
  const rows = stdio ? draft.env : draft.headers
  const oauth = draft.auth === 'oauth'
  // Only a server that names no authentication at all is probed.
  const probe = !stdio && draft.auth === 'none' && !rows.some(row => isAuthorization(row.key))
  const facts: readonly (readonly [ImportNote, boolean])[] = [
    ['disabled', spec.disabled], ['probe', probe], ['oauth', oauth], ['client-id', oauth && draft.clientId.trim() !== ''],
  ]
  const view = {
    name: spec.name,
    project: spec.project,
    transport: draft.transport,
    target: stdio ? [draft.command, ...draft.args].join(' ') : draft.url,
    keys: (stdio ? spec.env : spec.headers).map(row => row.key),
    notes: facts.filter(([, holds]) => holds).map(([note]) => note),
  }
  const raw = {
    ...oauth ? { oauth: { credentialKey: `mcp-client/${grantName(spec.name)}` } } : {},
    ...spec.startupTimeoutMs === undefined ? {} : { startupTimeoutMs: spec.startupTimeoutMs },
    ...spec.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: spec.toolCallTimeoutMs },
  }
  const blocked = blockOf(draft, rows, raw, spec.toolCallTimeoutMs)
  return blocked === undefined ? { ...view, draft, raw, probe } : { ...view, blocked }
}
